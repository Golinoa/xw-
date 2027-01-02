import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from '@erp/contracts';
import {
  ERROR_CODES,
  ROUTES,
  attachmentPolicyOf,
  completeTenantAttachmentRequestSchema,
  createTenantAttachmentRequestSchema,
  deleteTenantAttachmentRequestSchema,
  listTenantAttachmentsQuerySchema,
  reorderTenantAttachmentsRequestSchema,
  CUSTOMER_ATTACHMENT_POLICY,
  FINANCE_VOUCHER_ATTACHMENT_POLICY,
  ORDER_CONTRACT_ATTACHMENT_POLICY,
  ROUTE_COVER_ATTACHMENT_POLICY,
  ROUTE_ITINERARY_DAY_ATTACHMENT_POLICY,
  ROUTE_ITINERARY_ITEM_ATTACHMENT_POLICY,
  SETTLEMENT_VOUCHER_ATTACHMENT_POLICY,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { PERMISSIONS } from '@erp/contracts';
import { authVerifier, requireAuth } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { StorageSignError } from '../ops/storage/sign';
import { createStorageAdapter } from '../storage/adapter';
import { companySettingsRepository } from '../company-settings/company-settings-service';
import { createTenantAttachmentsRepository } from './tenant-attachments-service';

export const tenantAttachmentRoutes = new Hono<ApiEnvironment>();

// 按实体类型分级：行程归属订单，凭证/发票归属资金模块。
// 财务只读凭证与发票、不改行程；销售传凭证、不改供应商类资源。
const permissionByEntityType = {
  finance_voucher: {
    read: PERMISSIONS.FINANCE_WRITE,
    write: PERMISSIONS.FINANCE_WRITE,
  },
  order_invoice: { read: PERMISSIONS.FINANCE_WRITE, write: PERMISSIONS.FINANCE_WRITE },
  order_contract: { read: PERMISSIONS.ORDER_READ, write: PERMISSIONS.ORDER_WRITE },
  order_itinerary: { read: PERMISSIONS.ORDER_READ, write: PERMISSIONS.ORDER_WRITE },
  // 结算凭证就是资金凭证：谁能在结算页结账，谁就能传/看这批的凭证。
  settlement: { read: PERMISSIONS.FINANCE_WRITE, write: PERMISSIONS.FINANCE_WRITE },
  // 车辆实拍由计调上传，销售只看：计调有 order.write，销售有 order.read。
  supplier_image: { read: PERMISSIONS.ORDER_READ, write: PERMISSIONS.ORDER_WRITE },
  // 客户附件：能看客户的人能看附件，能改客户的人才能传/删。
  customer: { read: PERMISSIONS.CUSTOMER_READ, write: PERMISSIONS.CUSTOMER_WRITE },
  // 线路图片：读 route.read、写 route.write；销售无 route.write 不能上传/删除线路模板图。
  route_cover: { read: PERMISSIONS.ROUTE_READ, write: PERMISSIONS.ROUTE_WRITE },
  route_itinerary_day: { read: PERMISSIONS.ROUTE_READ, write: PERMISSIONS.ROUTE_WRITE },
  route_itinerary_item: { read: PERMISSIONS.ROUTE_READ, write: PERMISSIONS.ROUTE_WRITE },
} as const;

type ApiContext = Context<ApiEnvironment>;

/** 测试注入点：集成测试走真仓储，模块单测只验路由的错误翻译。 */
export interface TenantAttachmentRouteDeps {
  repository?: ReturnType<typeof createTenantAttachmentsRepository>;
  adapter?: ReturnType<typeof createStorageAdapter>;
}

let deps: TenantAttachmentRouteDeps = {};

export function setTenantAttachmentDeps(next: TenantAttachmentRouteDeps): void {
  deps = next;
}

function repository(context: ApiContext) {
  return (
    deps.repository ??
    createTenantAttachmentsRepository(
      context.env,
      context.get('authToken'),
      context.get('auth').organizationId,
    )
  );
}

function adapter(context: ApiContext) {
  return deps.adapter ?? createStorageAdapter(context.env);
}

function storageUnavailable(cause: unknown): ApiHttpError {
  const detail = cause instanceof StorageSignError ? cause.detail : {};
  return new ApiHttpError(503, ERROR_CODES.INTERNAL_ERROR, 'Object storage is unavailable', {
    ...detail,
    reason: 'STORAGE_UNAVAILABLE',
  });
}

function rejected(status: string): ApiHttpError {
  switch (status) {
    case 'entity_not_found':
      return new ApiHttpError(
        404,
        ERROR_CODES.NOT_FOUND,
        'The order for this attachment was not found',
      );
    case 'attachment_not_found':
      return new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found');
    case 'permission_denied':
      return new ApiHttpError(
        403,
        ERROR_CODES.FORBIDDEN,
        'No permission to change this attachment',
      );
    case 'organization_required':
      return new ApiHttpError(
        403,
        ERROR_CODES.ORG_CONTEXT_REQUIRED,
        'Organization context is required',
      );
    case 'attachment_too_large':
      return new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Attachment exceeds the configured size limit',
      );
    case 'attachment_type_rejected':
    case 'invalid_file_name':
      return new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Attachment file is invalid');
    case 'attachment_limit_reached':
      // DB 兜底计数与 API 预检同时存在：直调 PostgREST 也只能得到这个结果。
      return new ApiHttpError(
        409,
        ERROR_CODES.CONFLICT,
        'Attachment count limit reached for this entity',
        { reason: 'ATTACHMENT_LIMIT_REACHED' },
      );
    default:
      return new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Attachment request was rejected',
        {
          reason: status,
        },
      );
  }
}

const attachmentIdSchema = z.object({ attachmentId: z.uuid() });

/**
 * 与 DB create_tenant_attachment 的 pending_ttl 一致（interval '30 minutes'）：
 * 预检只统计 stored 或仍在有效期内的 pending，过期 pending 不再永久占位。
 */
const ATTACHMENT_PENDING_TTL_MS = 30 * 60 * 1000;

/** 线路图片实体类型：存储侧必须是 image/*，不认客户端声明的 content-type。 */
const IMAGE_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'route_cover',
  'route_itinerary_day',
  'route_itinerary_item',
]);

/** `image/jpeg; charset=binary` → `image/jpeg`。存储侧带参数不罕见。 */
function normalizedContentType(value: null | string | undefined): string {
  const [base] = (value ?? '').split(';');
  return (base ?? '').trim().toLowerCase();
}

/**
 * M9：用存储侧事实核对客户端自报值。
 *
 * `createTenantAttachment` 时的 byteSize/contentType 是客户端填的，直传时完全可以
 * 传一个 1KB 的 PDF 却声明 15MB 的 JPEG。complete 拿到 HEAD 后才第一次有真实元数据，
 * 所以大小与类型对账只能放在这里；对不上就拒，不让它变成 stored。
 */
function assertUploadedObjectMatches(
  head: { byteSize: number; contentType: null | string },
  detail: { byte_size: number; content_type: string; entity_type: string },
): void {
  const declaredType = normalizedContentType(detail.content_type);
  const storedType = normalizedContentType(head.contentType);
  const storedBytes = Number(head.byteSize);
  const declaredBytes = Number(detail.byte_size);

  if (!Number.isFinite(storedBytes) || storedBytes !== declaredBytes) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Uploaded file size does not match the declared size',
      {
        reason: 'ATTACHMENT_SIZE_MISMATCH',
        declaredBytes,
        storedBytes: Number.isFinite(storedBytes) ? storedBytes : null,
      },
    );
  }

  // 存储侧不提供类型（Supabase HEAD 无 Content-Type 头 / 七牛 mimeType 为空 / 本地栈
  // 只回 Content-Length）时不能按「未知」拒绝：此时回退信任 create 已按策略校验过的
  // declaredType。只要存储侧给出类型，就必须与声明一致；route_* 实体仍强制 image/*
  // （对生效类型判定，含 declaredType 回退的情况）。
  const effectiveType = storedType === '' ? declaredType : storedType;

  if (storedType !== '' && storedType !== declaredType) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Uploaded file type does not match the declared type',
      {
        reason: 'ATTACHMENT_TYPE_MISMATCH',
        declaredType,
        storedType,
      },
    );
  }

  if (IMAGE_ENTITY_TYPES.has(detail.entity_type) && !effectiveType.startsWith('image/')) {
    throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Route attachments must be images', {
      reason: 'ATTACHMENT_TYPE_REJECTED',
      storedType: effectiveType,
    });
  }
}

type AttachmentEntityType = keyof typeof permissionByEntityType;

/** 按实体类型检查权限。静态中间件拿不到 body/query 里的 entityType，只能在 handler 内查。 */
async function checkAttachmentPermission(
  context: Context<ApiEnvironment>,
  entityType: string,
  operation: 'read' | 'write',
) {
  const identity = context.get('auth');
  // 五个 handler 都挂在 requireAuth() 之后：中间件拿到 null 身份就自己抛 401，
  // 并且只在 verify 成功时 context.set('auth', ...)。这里的判空是 Defense in depth，
  // 在这条路由链上不可达（另见 middleware/auth.ts:169-173）。
  /* v8 ignore next 2 */
  if (!identity) {
    throw new ApiHttpError(401, ERROR_CODES.AUTH_REQUIRED, 'Authentication is required');
  }
  const rule = permissionByEntityType[entityType as AttachmentEntityType];
  const permission = rule?.[operation];
  if (!permission || !(await authVerifier(context.env).hasPermission(identity, permission))) {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'You do not have permission to access this attachment',
    );
  }
}

tenantAttachmentRoutes.get(ROUTES.listTenantAttachments.path, requireAuth(), async (context) => {
  const query = parseQuery(context, listTenantAttachmentsQuerySchema);
  await checkAttachmentPermission(context, query.entityType, 'read');
  const items = await repository(context).list(query.entityType, query.entityId);
  return respond(context, 'listTenantAttachments', { items });
});

tenantAttachmentRoutes.post(ROUTES.createTenantAttachment.path, requireAuth(), async (context) => {
  const body = await parseJson(context, createTenantAttachmentRequestSchema);
  await checkAttachmentPermission(context, body.entityType, 'write');

  // 容量/格式/张数按租户配置判定；缺省值由契约层的 attachmentPolicyOf 给出。
  const organizationId = context.get('auth').organizationId;
  const settings = await (
    context.env.COMPANY_SETTINGS_REPOSITORY ??
    companySettingsRepository(context.env, context.get('authToken'))
  ).get(organizationId);
  // 合同、结算凭证、收付款凭证与客户附件各有自己的口径（20MB、明确白名单），
  // 不吃租户附件策略——那套策略是给行程图片用的，租户随手改成「只收图片」就会挡掉 PDF 回单。
  const policy: { allowedTypes: readonly string[]; maxBytes: number; maxPerEntity: number } =
    body.entityType === 'finance_voucher'
      ? FINANCE_VOUCHER_ATTACHMENT_POLICY
      : body.entityType === 'order_contract'
        ? ORDER_CONTRACT_ATTACHMENT_POLICY
        : body.entityType === 'settlement'
          ? SETTLEMENT_VOUCHER_ATTACHMENT_POLICY
          : body.entityType === 'customer'
            ? CUSTOMER_ATTACHMENT_POLICY
            : body.entityType === 'route_cover'
              ? ROUTE_COVER_ATTACHMENT_POLICY
              : body.entityType === 'route_itinerary_day'
                ? ROUTE_ITINERARY_DAY_ATTACHMENT_POLICY
                : body.entityType === 'route_itinerary_item'
                  ? ROUTE_ITINERARY_ITEM_ATTACHMENT_POLICY
                  : attachmentPolicyOf(settings.data);
  if (body.byteSize > policy.maxBytes) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      `Attachment exceeds ${policy.maxBytes} bytes`,
    );
  }
  if (!policy.allowedTypes.includes(body.contentType)) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Attachment file type is not allowed',
    );
  }
  const existing = await repository(context).list(body.entityType, body.entityId);
  // 与 DB 兜底同口径：只计 stored 或 30 分钟内 pending；过期 pending 不再占位（忽略即可，
  // 不必为预检专门清理这些行）。统计仍用 existing.length 比较，便于与 DB 阈值对齐。
  const pendingCutoff = Date.now() - ATTACHMENT_PENDING_TTL_MS;
  const activeExisting = existing.filter((attachment) => {
    if (attachment.status === 'stored') return true;
    const createdAt = Date.parse(attachment.createdAt);
    return Number.isFinite(createdAt) && createdAt > pendingCutoff;
  });
  existing.splice(0, existing.length, ...activeExisting);
  // 封面允许多一个「在途」槽（L2）：换封面是先传新、再原子替换指针，
  // 否则先摘旧再传新时新图一失败就永久丢封面。DB 兜底同口径（max_per_entity + 1）。
  const inFlightSlots = body.entityType === 'route_cover' ? 1 : 0;
  if (existing.length >= policy.maxPerEntity + inFlightSlots) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.CONFLICT,
      `At most ${policy.maxPerEntity} attachments are allowed`,
      { reason: 'ATTACHMENT_LIMIT_REACHED' },
    );
  }

  const result = await repository(context).create(body);
  if (!result || result.status !== 'created') throw rejected(result?.status ?? 'unknown');

  const signed = await adapter(context)
    .signUpload(result.storage_path)
    .catch((cause: unknown) => {
      throw storageUnavailable(cause);
    });

  return respond(
    context,
    'createTenantAttachment',
    {
      attachmentId: result.attachment_id,
      storagePath: result.storage_path,
      ...signed,
    },
    201,
  );
});

tenantAttachmentRoutes.post(
  ROUTES.completeTenantAttachment.path,
  requireAuth(),
  async (context) => {
    const params = parseParams(context, attachmentIdSchema);
    const body = await parseJson(context, completeTenantAttachmentRequestSchema);
    const current = await repository(context).get(params.attachmentId);
    if (!current) throw rejected('attachment_not_found');
    await checkAttachmentPermission(context, current.entity_type, 'write');
    if (params.attachmentId !== body.attachmentId) {
      throw new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Attachment id does not match the path',
      );
    }

    // 先问存储对象在不在。数据库不知道 Storage，这个判断只能放在 Worker。
    const detail = await repository(context).get(body.attachmentId);
    if (!detail) throw rejected('attachment_not_found');
    const head = await adapter(context)
      .headObject(detail.storage_path)
      .catch((cause: unknown) => {
        throw storageUnavailable(cause);
      });
    if (head === null) {
      throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'Attachment was not uploaded', {
        reason: 'ATTACHMENT_NOT_UPLOADED',
      });
    }
    assertUploadedObjectMatches(head, detail);

    // B2：complete 只授予 service_role，且必须带入 HEAD 对账结果——
    // 「对象真的传上去了、大小与类型与声明一致」只能在这里成立。
    const result = await repository(context).complete({
      actorId: context.get('auth').userId,
      attachmentId: body.attachmentId,
      organizationId: context.get('auth').organizationId,
      verifiedByteSize: Number(head.byteSize),
      verifiedContentType: head.contentType ?? detail.content_type,
    });
    if (!result || (result.status !== 'stored' && result.status !== 'deleted')) {
      throw rejected(result?.status ?? 'unknown');
    }
    return respond(context, 'completeTenantAttachment', {
      attachmentId: body.attachmentId,
      status: 'stored' as const,
    });
  },
);

tenantAttachmentRoutes.get(ROUTES.accessTenantAttachment.path, requireAuth(), async (context) => {
  const params = parseParams(context, attachmentIdSchema);
  const detail = await repository(context).get(params.attachmentId);
  if (!detail) throw rejected('attachment_not_found');
  await checkAttachmentPermission(context, detail.entity_type, 'read');

  const signed = await adapter(context)
    .signDownload(detail.storage_path)
    .catch((cause: unknown) => {
      throw storageUnavailable(cause);
    });
  return respond(context, 'accessTenantAttachment', {
    ...signed,
    fileName: detail.file_name,
    contentType: detail.content_type,
    byteSize: detail.byte_size,
    status: detail.status,
  });
});

tenantAttachmentRoutes.put(ROUTES.reorderTenantAttachments.path, requireAuth(), async (context) => {
  const body = await parseJson(context, reorderTenantAttachmentsRequestSchema);
  await checkAttachmentPermission(context, body.entityType, 'write');
  const result = await repository(context).reorder(body);
  if (!result || result.status !== 'reordered') throw rejected(result?.status ?? 'unknown');
  // 回传实际排好的 id 顺序：前端不必再拉一遗列表就能就地刷新。
  return respond(context, 'reorderTenantAttachments', { attachmentIds: body.attachmentIds });
});

tenantAttachmentRoutes.delete(
  ROUTES.deleteTenantAttachment.path,
  requireAuth(),
  async (context) => {
    const params = parseParams(
      context,
      deleteTenantAttachmentRequestSchema.pick({ attachmentId: true }),
    );
    const current = await repository(context).get(params.attachmentId);
    if (!current) throw rejected('attachment_not_found');
    await checkAttachmentPermission(context, current.entity_type, 'write');
    // 先删数据库行再删对象：反过来会在 RPC 失败时留下「行还在、文件已没」的死链。
    // 顺序颠倒的代价只是多留一个孤儿对象，比用户点开附件 404 好排查。
    const result = await repository(context).delete(params.attachmentId);
    if (!result || result.status !== 'deleted') throw rejected(result?.status ?? 'unknown');
    // 只有已上传（stored）的附件才有真实对象；pending 行从没上传过，去删对象只会换来
    // Storage 的 400（对象不存在），把一次成功的删除报成 503。行已删，对象清理失败
    // 也只记日志：留孤儿对象比让用户对着已消失的附件反复重试 404 好排查。
    const storagePath = result.storage_path;
    if (current.status === 'stored' && storagePath) {
      try {
        await adapter(context).deleteObject(storagePath);
      } catch (cause: unknown) {
        console.warn(
          JSON.stringify({
            event: 'tenant_attachment_object_delete_failed',
            attachmentId: params.attachmentId,
            storagePath,
            message: cause instanceof Error ? cause.message : String(cause),
          }),
        );
      }
    }
    return respond(context, 'deleteTenantAttachment', { attachmentId: params.attachmentId });
  },
);
