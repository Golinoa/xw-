import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import {
  ERROR_CODES,
  ROUTES,
  publicSharedImageParamsSchema,
  publicSharedParamsSchema,
  resolveShareLinkOptions,
  type PublicSharedCompany,
  type PublicSharedDay,
  type PublicSharedImage,
  type PublicSharedItem,
  type PublicSharedPayload,
  type ShareEntityType,
  type ShareLinkOptions,
} from '@erp/contracts';
import { parseParams, respond } from '../../lib/contract';
import { createServiceRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { clientKey } from '../../middleware/rate-limit';
import { createFixedWindowRateLimiter, type RateLimiter } from '../../lib/rate-limit-store';
import { createStorageAdapter, type StorageAdapter } from '../storage/adapter';
import { StorageSignError } from '../ops/storage/sign';

/**
 * 公开只读分享 API（M5，无鉴权、独立限流桶）：
 *   GET /api/public/shared/:token
 *   GET /api/public/shared/:token/images/:attachmentId
 *
 * 安全边界：
 * - 只通过 service_role 调 resolve_share_link（计数，DB 60 秒节流）/ verify_share_link（不计数）；
 * - payload 由服务端逐字段裁剪，绝不输出成本/应付/利润、供应商、is_internal 项、note 内部备注、
 *   订单号、客户姓名/电话/证件、销售姓名或销售个人手机号；
 * - 「联系我们」只取 company_settings 的公开字段；
 * - 图片代理按 B7 白名单：订单分享只允许 order_itinerary，线路分享只允许 route_cover /
 *   route_itinerary_day（且 client_key 必须属于该线路），并校验 stored、image/*、同组织；
 *   任一不满足 404，成功则 302 到短时签名 URL，绝不返回 storage_path。
 * - 公开模块响应头 X-Robots-Tag: noindex, nofollow 与 Cache-Control: private, no-store 只在本模块添加。
 */
export const publicShareRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

interface ResolvedLink {
  status?: string;
  link_id?: string;
  organization_id?: string;
  entity_type?: ShareEntityType;
  entity_id?: string;
  options?: ShareLinkOptions | null;
  expires_at?: null | string;
  view_count?: number | string | null;
}

interface RouteRow {
  id: string;
  name: string | null;
  region: null | string;
  departure_city: null | string;
  days: number | null;
  is_active: boolean | null;
  deleted_at: null | string;
  cover_attachment_id: null | string;
}

interface OrderRow {
  id: string;
  status: string;
  route_name: null | string;
  departure_date: null | string;
  return_date: null | string;
  receivable_total: number | string | null;
  deleted_at: null | string;
}

interface DayRow {
  id: string;
  client_key?: string;
  day_index: number;
  travel_date?: null | string;
  title: null | string;
  summary: null | string;
  description: null | string;
  accommodation: null | string;
  meals: null | string;
  transport: null | string;
}

interface ItemRow {
  id: string;
  day_id: string;
  period: 'afternoon' | 'all' | 'evening' | 'morning' | 'noon';
  kind: 'activity' | 'free' | 'hotel' | 'meal' | 'shopping' | 'ticket' | 'transport';
  sort_order: number;
  title: string;
  description: null | string;
  start_time: null | string;
  duration_minutes: number | null;
  is_internal: boolean | null;
}

interface AttachmentRow {
  id: string;
  organization_id: string;
  entity_type: string;
  entity_id: string;
  status: string;
  content_type: string;
  storage_path: string;
  sort_order?: number | null;
}

interface SettingsRow {
  data: Record<string, unknown> | null;
}

export interface PublicShareRouteDeps {
  adapter?: StorageAdapter;
}

let deps: PublicShareRouteDeps = {};

/** 测试注入签名适配器；生产走 createStorageAdapter(env)。 */
export function setPublicShareDeps(next: PublicShareRouteDeps): void {
  deps = next;
}

const PERIOD_ORDER: Record<ItemRow['period'], number> = {
  morning: 0,
  noon: 1,
  afternoon: 2,
  evening: 3,
  all: 4,
};

const IMAGE_CONTENT_TYPE = /^image\//i;

function normalizedContentType(value: null | string | undefined): string {
  const [base] = (value ?? '').split(';');
  return (base ?? '').trim().toLowerCase();
}

function notFound(): ApiHttpError {
  return new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Shared itinerary not found');
}

function first<T>(payload: T | T[] | null | undefined): T | undefined {
  if (Array.isArray(payload)) return payload[0];
  return payload ?? undefined;
}

function textOrNull(value: unknown): null | string {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numberOrNull(value: unknown): null | number {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 只取公司 settings 的公开字段；其它配置（审批规则、支付方式、操作密码摘要等）永不进入公开 payload。 */
export function publicCompanyFromSettings(data: unknown): PublicSharedCompany {
  const source = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    companyName: textOrNull(source.companyName),
    shortName: textOrNull(source.shortName),
    phone: textOrNull(source.contactPhone),
    address: textOrNull(source.address),
    logoUrl: textOrNull(source.logoUrl),
  };
}

function imageFromRow(token: string, row: AttachmentRow): PublicSharedImage {
  return {
    attachmentId: String(row.id),
    url: `/api/public/shared/${encodeURIComponent(token)}/images/${String(row.id)}`,
  };
}

function isValidImageAttachment(row: AttachmentRow, organizationId: string): boolean {
  return (
    row.organization_id === organizationId &&
    row.status === 'stored' &&
    IMAGE_CONTENT_TYPE.test(normalizedContentType(row.content_type))
  );
}

async function callResolve(
  context: ApiContext,
  rpc: 'resolve_share_link' | 'verify_share_link',
  token: string,
): Promise<ResolvedLink> {
  const service = createServiceRestClient(context.env);
  const payload = await service.rest<ResolvedLink | ResolvedLink[]>(`rpc/${rpc}`, {
    method: 'POST',
    body: { p_token: token },
  });
  const link = first(payload);
  if (!link || link.status !== 'ok' || !link.organization_id || !link.entity_id) {
    throw notFound();
  }
  return link;
}

function sortItems(rows: ItemRow[]): PublicSharedItem[] {
  return rows
    .filter((row) => row.is_internal !== true)
    .slice()
    .sort(
      (left, right) =>
        (PERIOD_ORDER[left.period] ?? 99) - (PERIOD_ORDER[right.period] ?? 99) ||
        Number(left.sort_order) - Number(right.sort_order),
    )
    .map((item) => ({
      period: item.period,
      kind: item.kind,
      title: String(item.title ?? ''),
      description: item.description == null ? null : String(item.description),
      startTime: item.start_time == null ? null : String(item.start_time),
      durationMinutes: item.duration_minutes == null ? null : Number(item.duration_minutes),
    }));
}

async function fetchSettings(
  service: ReturnType<typeof createServiceRestClient>,
  organizationId: string,
): Promise<Record<string, unknown>> {
  const rows = await service.rest<SettingsRow[]>(
    `company_settings?organization_id=eq.${encodeURIComponent(organizationId)}&select=data&limit=1`,
  );
  const data = rows[0]?.data;
  return data && typeof data === 'object' ? data : {};
}

async function loadRouteAttachments(
  service: ReturnType<typeof createServiceRestClient>,
  organizationId: string,
  routeId: string,
  route: RouteRow,
  days: DayRow[],
): Promise<{ cover: AttachmentRow | null; byClientKey: Map<string, AttachmentRow[]> }> {
  const coverRows = await service.rest<AttachmentRow[]>(
    `tenant_attachments?organization_id=eq.${encodeURIComponent(organizationId)}&entity_type=eq.route_cover&entity_id=eq.${encodeURIComponent(routeId)}&select=id,organization_id,entity_type,entity_id,status,content_type,storage_path,sort_order&order=sort_order.asc,created_at.asc`,
  );
  const cover = route.cover_attachment_id
    ? ((coverRows ?? []).find(
        (row) =>
          String(row.id) === String(route.cover_attachment_id) &&
          row.entity_type === 'route_cover' &&
          row.entity_id === routeId &&
          isValidImageAttachment(row, organizationId),
      ) ?? null)
    : null;

  const clientKeys = days
    .map((day) => day.client_key)
    .filter((key): key is string => typeof key === 'string' && key.length > 0);
  const byClientKey = new Map<string, AttachmentRow[]>();
  if (clientKeys.length > 0) {
    const dayRows = await service.rest<AttachmentRow[]>(
      `tenant_attachments?organization_id=eq.${encodeURIComponent(organizationId)}&entity_type=eq.route_itinerary_day&entity_id=in.(${clientKeys
        .map((key) => encodeURIComponent(key))
        .join(
          ',',
        )})&select=id,organization_id,entity_type,entity_id,status,content_type,storage_path,sort_order&order=sort_order.asc,created_at.asc`,
    );
    for (const row of dayRows ?? []) {
      if (row.entity_type !== 'route_itinerary_day') continue;
      if (!isValidImageAttachment(row, organizationId)) continue;
      if (!clientKeys.includes(row.entity_id)) continue;
      const bucket = byClientKey.get(row.entity_id) ?? [];
      bucket.push(row);
      byClientKey.set(row.entity_id, bucket);
    }
  }
  return { cover, byClientKey };
}

function buildDays(
  rows: DayRow[],
  items: ItemRow[],
  imagesByDay: Map<string, PublicSharedImage[]>,
  showDescriptions: boolean,
): PublicSharedDay[] {
  const byDay = new Map<string, ItemRow[]>();
  for (const item of items) {
    const bucket = byDay.get(String(item.day_id)) ?? [];
    bucket.push(item);
    byDay.set(String(item.day_id), bucket);
  }
  return rows
    .slice()
    .sort((left, right) => Number(left.day_index) - Number(right.day_index))
    .map((day) => ({
      dayIndex: Number(day.day_index),
      title: String(day.title ?? ''),
      date: day.travel_date == null ? null : String(day.travel_date),
      summary: showDescriptions && day.summary != null ? String(day.summary) : null,
      description: showDescriptions && day.description != null ? String(day.description) : null,
      accommodation: day.accommodation == null ? null : String(day.accommodation),
      meals: day.meals == null ? null : String(day.meals),
      transport: day.transport == null ? null : String(day.transport),
      images: imagesByDay.get(String(day.id)) ?? [],
      items: sortItems(byDay.get(String(day.id)) ?? []).map((item) => ({
        period: item.period,
        kind: item.kind,
        title: item.title,
        description: showDescriptions ? item.description : null,
        startTime: item.startTime,
        durationMinutes: item.durationMinutes,
      })),
    }));
}

async function buildRoutePayload(
  context: ApiContext,
  token: string,
  link: ResolvedLink,
): Promise<PublicSharedPayload> {
  const service = createServiceRestClient(context.env);
  const organizationId = String(link.organization_id);
  const entityId = String(link.entity_id);
  const options = resolveShareLinkOptions('route', link.options);

  const [routes, days, items, settings] = await Promise.all([
    service.rest<RouteRow[]>(
      `routes?id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,name,region,departure_city,days,is_active,deleted_at,cover_attachment_id&limit=1`,
    ),
    service.rest<DayRow[]>(
      `route_itinerary_days?route_id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,client_key,day_index,title,summary,description,accommodation,meals,transport&order=day_index.asc`,
    ),
    service.rest<ItemRow[]>(
      `route_itinerary_items?route_id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal&order=sort_order.asc`,
    ),
    fetchSettings(service, organizationId),
  ]);
  const route = routes[0];
  // resolve 已校验；这里再次 fail closed，防止宿主在两次查询之间被软删/停用。
  if (!route || route.deleted_at || route.is_active === false) throw notFound();

  const dayRows = days ?? [];
  let coverImage: PublicSharedImage | null = null;
  const images: PublicSharedImage[] = [];
  const imagesByDay = new Map<string, PublicSharedImage[]>();
  if (options.showImages) {
    const attachments = await loadRouteAttachments(
      service,
      organizationId,
      entityId,
      route,
      dayRows,
    );
    coverImage = attachments.cover ? imageFromRow(token, attachments.cover) : null;
    for (const day of dayRows) {
      const key = day.client_key;
      if (!key) continue;
      const rows = attachments.byClientKey.get(key) ?? [];
      if (rows.length > 0) {
        imagesByDay.set(
          String(day.id),
          rows.map((row) => imageFromRow(token, row)),
        );
      }
    }
  }
  const itinerary = buildDays(dayRows, items ?? [], imagesByDay, options.showDescriptions);
  const company = publicCompanyFromSettings(settings);
  return {
    entityType: 'route',
    title: String(route.name ?? ''),
    daysCount: numberOrNull(route.days) ?? itinerary.length,
    departureCity: route.departure_city == null ? null : String(route.departure_city),
    region: route.region == null ? null : String(route.region),
    departureDate: null,
    returnDate: null,
    coverImage,
    images,
    itinerary,
    // 线路分享 M5 不展示价格（不复用 routes.remark，M6 再议）。
    price: null,
    company,
    contact: options.showContact ? company : null,
    expiresAt: link.expires_at == null ? null : String(link.expires_at),
    options,
  };
}

async function buildOrderPayload(
  context: ApiContext,
  token: string,
  link: ResolvedLink,
): Promise<PublicSharedPayload> {
  const service = createServiceRestClient(context.env);
  const organizationId = String(link.organization_id);
  const entityId = String(link.entity_id);
  const options = resolveShareLinkOptions('order', link.options);

  const [orders, days, items, settings] = await Promise.all([
    service.rest<OrderRow[]>(
      `orders?id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,status,route_name,departure_date,return_date,receivable_total,deleted_at&limit=1`,
    ),
    service.rest<DayRow[]>(
      `order_itinerary_days?order_id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,day_index,travel_date,title,summary,description,accommodation,meals,transport&order=day_index.asc`,
    ),
    service.rest<ItemRow[]>(
      `order_itinerary_items?order_id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,day_id,period,kind,sort_order,title,description,start_time,duration_minutes,is_internal&order=sort_order.asc`,
    ),
    fetchSettings(service, organizationId),
  ]);
  const order = orders[0];
  if (!order || order.deleted_at || order.status === 'cancelled') throw notFound();

  const dayRows = days ?? [];
  let images: PublicSharedImage[] = [];
  let coverImage: PublicSharedImage | null = null;
  if (options.showImages) {
    const rows = await service.rest<AttachmentRow[]>(
      `tenant_attachments?organization_id=eq.${encodeURIComponent(organizationId)}&entity_type=eq.order_itinerary&entity_id=eq.${encodeURIComponent(entityId)}&select=id,organization_id,entity_type,entity_id,status,content_type,storage_path,sort_order&order=sort_order.asc,created_at.asc`,
    );
    const valid = (rows ?? []).filter(
      (row) =>
        row.entity_type === 'order_itinerary' &&
        row.entity_id === entityId &&
        isValidImageAttachment(row, organizationId),
    );
    images = valid.map((row) => imageFromRow(token, row));
    coverImage = images[0] ?? null;
  }
  // 订单图片是订单级的（entity_type='order_itinerary'，entity_id=order id），没有逐日挂载；
  // 统一放在顶部相册 images 中，逐日配图为空数组，不伪造逐日归属。
  const itinerary = buildDays(dayRows, items ?? [], new Map(), options.showDescriptions);
  const company = publicCompanyFromSettings(settings);
  const amount = numberOrNull(order.receivable_total);
  return {
    entityType: 'order',
    title: String(order.route_name ?? '行程'),
    daysCount: itinerary.length,
    departureCity: null,
    region: null,
    departureDate: order.departure_date == null ? null : String(order.departure_date),
    returnDate: order.return_date == null ? null : String(order.return_date),
    coverImage,
    images,
    itinerary,
    price: options.showPrice && amount !== null ? { label: '订单金额', amount } : null,
    company,
    contact: options.showContact ? company : null,
    expiresAt: link.expires_at == null ? null : String(link.expires_at),
    options,
  };
}

const publicShareHeaders: MiddlewareHandler<ApiEnvironment> = async (context, next) => {
  context.header('X-Robots-Tag', 'noindex, nofollow');
  context.header('Cache-Control', 'private, no-store');
  await next();
  context.header('X-Robots-Tag', 'noindex, nofollow');
  context.header('Cache-Control', 'private, no-store');
};

const PUBLIC_SHARE_RATE_LIMIT_DEFAULT = 120;
const SHARE_WINDOW_MS = 60_000;
const shareLimiters = new Map<number, RateLimiter>();

function shareLimiterFor(rawLimit: string | undefined): RateLimiter {
  const parsed = Number.parseInt(rawLimit ?? '', 10);
  const limit = Number.isFinite(parsed) && parsed > 0 ? parsed : PUBLIC_SHARE_RATE_LIMIT_DEFAULT;
  const cached = shareLimiters.get(limit);
  if (cached) return cached;
  const created = createFixedWindowRateLimiter({ limit, windowMs: SHARE_WINDOW_MS });
  shareLimiters.set(limit, created);
  return created;
}

/** 公开分享独立限流桶：与全局 rateLimit 分开计数（不共用 limiter 实例）。 */
const publicShareRateLimit: MiddlewareHandler<ApiEnvironment> = async (context, next) => {
  const limiter = shareLimiterFor(context.env.SHARE_RATE_LIMIT_PER_MINUTE);
  const decision = limiter.check(clientKey(context));
  if (!decision.allowed) {
    context.header('Retry-After', String(decision.retryAfterSeconds));
    throw new ApiHttpError(429, ERROR_CODES.RATE_LIMITED, 'Too many requests');
  }
  await next();
};

function storageUnavailable(cause: unknown): ApiHttpError {
  const detail = cause instanceof StorageSignError ? cause.detail : {};
  return new ApiHttpError(503, ERROR_CODES.INTERNAL_ERROR, 'Object storage is unavailable', {
    ...detail,
    reason: 'STORAGE_UNAVAILABLE',
  });
}

publicShareRoutes.get(
  ROUTES.getPublicShared.path,
  publicShareHeaders,
  publicShareRateLimit,
  async (context) => {
    const { token } = parseParams(context, publicSharedParamsSchema);
    const link = await callResolve(context, 'resolve_share_link', token);
    const payload =
      link.entity_type === 'route'
        ? await buildRoutePayload(context, token, link)
        : await buildOrderPayload(context, token, link);
    return respond(context, 'getPublicShared', payload);
  },
);

publicShareRoutes.get(
  ROUTES.getPublicSharedImage.path,
  publicShareHeaders,
  publicShareRateLimit,
  async (context) => {
    const { attachmentId, token } = parseParams(context, publicSharedImageParamsSchema);
    // 不计数校验：图片加载不是一次页面访问。
    const link = await callResolve(context, 'verify_share_link', token);
    // 宿主分享链接关闭「显示图片」时，图片代理同样 404（不签发任何下载地址）。
    if (link.entity_type !== 'order' && link.entity_type !== 'route') throw notFound();
    if (!resolveShareLinkOptions(link.entity_type, link.options).showImages) {
      throw notFound();
    }
    const service = createServiceRestClient(context.env);
    const organizationId = String(link.organization_id);
    const entityId = String(link.entity_id);

    const rows = await service.rest<AttachmentRow[]>(
      `tenant_attachments?id=eq.${encodeURIComponent(attachmentId)}&select=id,organization_id,entity_type,entity_id,status,content_type,storage_path&limit=1`,
    );
    const attachment = rows[0];
    if (!attachment) throw notFound();
    if (
      attachment.organization_id !== organizationId ||
      attachment.status !== 'stored' ||
      !IMAGE_CONTENT_TYPE.test(normalizedContentType(attachment.content_type))
    ) {
      throw notFound();
    }

    if (link.entity_type === 'order') {
      // B7：订单分享只允许 order_itinerary，且必须属于本订单。
      if (attachment.entity_type !== 'order_itinerary' || attachment.entity_id !== entityId) {
        throw notFound();
      }
    } else if (link.entity_type === 'route') {
      // B7：线路分享只允许 route_cover / route_itinerary_day。
      if (attachment.entity_type === 'route_cover') {
        if (attachment.entity_id !== entityId) throw notFound();
      } else if (attachment.entity_type === 'route_itinerary_day') {
        const days = await service.rest<Array<{ id: string }>>(
          `route_itinerary_days?route_id=eq.${encodeURIComponent(entityId)}&organization_id=eq.${encodeURIComponent(organizationId)}&client_key=eq.${encodeURIComponent(attachment.entity_id)}&select=id&limit=1`,
        );
        if (!days[0]) throw notFound();
      } else {
        throw notFound();
      }
    } else {
      throw notFound();
    }

    const adapter = deps.adapter ?? createStorageAdapter(context.env);
    const signed = await adapter.signDownload(attachment.storage_path).catch((cause: unknown) => {
      throw storageUnavailable(cause);
    });
    const headers = new Headers({
      Location: signed.url,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    return new Response(null, { status: 302, headers });
  },
);
