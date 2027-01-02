import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  createShareLinkRequestSchema,
  listShareLinksQuerySchema,
  resolveShareLinkOptions,
  shareLinkParamsSchema,
  type ShareEntityType,
  type ShareLink,
  type ShareLinkOptions,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import { createRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { authVerifier, requireAuth } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';

/**
 * 对外分享链接（M5，鉴权内）：
 *   GET    /api/share-links?entityType=route|order&entityId=...
 *   POST   /api/share-links
 *   DELETE /api/share-links/:linkId
 *
 * 表只 GRANT SELECT，写全部走 SECURITY DEFINER RPC（create_share_link / revoke_share_link）。
 * RLS 与 RPC 都按 entityType 校验 read/write 与数据范围（own 不能读他人订单 token）；
 * 这里额外做一次服务层 own 归属校验，避免只依赖数据库策略。
 */
export const shareLinkRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

interface ShareLinkRow {
  id: string;
  token: string;
  entity_type: ShareEntityType;
  entity_id: string;
  options: ShareLinkOptions | null;
  expires_at: null | string;
  revoked_at: null | string;
  view_count: number | string | null;
  last_viewed_at: null | string;
  created_at: string;
}

interface CreateRpcResult {
  status?: string;
  link_id?: string;
  token?: string;
  entity_type?: ShareEntityType;
  entity_id?: string;
  options?: ShareLinkOptions | null;
  expires_at?: null | string;
  created_at?: string;
  reason?: string;
}

interface RevokeRpcResult {
  status?: string;
  link_id?: string;
}

function rest(context: ApiContext) {
  return createRestClient(context.env, context.get('authToken'));
}

function toShareLink(row: ShareLinkRow): ShareLink {
  return {
    id: String(row.id),
    token: String(row.token),
    entityType: row.entity_type,
    entityId: String(row.entity_id),
    options: resolveShareLinkOptions(row.entity_type, row.options),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
    viewCount: Number(row.view_count ?? 0),
    lastViewedAt: row.last_viewed_at == null ? null : String(row.last_viewed_at),
    createdAt: String(row.created_at),
  };
}

function rpcFirst<T>(payload: T | T[] | null | undefined): T | undefined {
  if (Array.isArray(payload)) return payload[0];
  return payload ?? undefined;
}

function rejected(status: string | undefined): ApiHttpError {
  switch (status) {
    case 'entity_not_found':
    case 'not_found':
      return new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Share target not found');
    case 'permission_denied':
      return new ApiHttpError(
        403,
        ERROR_CODES.FORBIDDEN,
        'You do not have permission to manage this share link',
      );
    case 'organization_required':
      return new ApiHttpError(
        403,
        ERROR_CODES.ORG_CONTEXT_REQUIRED,
        'Organization context is required',
      );
    case 'invalid_entity_type':
    case 'invalid_options':
    case 'invalid_expires_at':
      return new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Share link request is invalid', {
        reason: status,
      });
    default:
      return new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Share link request was rejected',
        {
          reason: status ?? 'unknown',
        },
      );
  }
}

/**
 * H4 服务层收敛：own 范围的销售不能列出/读取他人订单的分享链接。
 *
 * 数据库 share_links 的 SELECT 策略已经按 orders 的 own 归属过滤；这里再经
 * SECURITY DEFINER 判定函数核一次宿主归属，让服务层在 mock/策略漏配时也 fail closed
 * （拿不到订单或不是本人 → 404）。该判定不带 deleted_at 过滤，软删订单上的分享仍可管理（P2-13）。
 */
async function assertOrderReadable(context: ApiContext, entityId: string): Promise<void> {
  const identity = context.get('auth');
  if (!identity) {
    throw new ApiHttpError(401, ERROR_CODES.AUTH_REQUIRED, 'Authentication is required');
  }
  if (identity.dataScope === 'all') return;
  const organizationId = identity.organizationId;
  const payload = await rest(context).rest<boolean | boolean[]>('rpc/share_link_host_exists', {
    method: 'POST',
    organizationId,
    body: {
      p_entity_type: 'order',
      p_entity_id: entityId,
      p_organization_id: organizationId,
    },
  });
  const allowed = Array.isArray(payload) ? payload[0] : payload;
  if (allowed !== true) {
    throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Share target not found');
  }
}

shareLinkRoutes.get(ROUTES.listShareLinks.path, requireAuth(), async (context) => {
  const query = parseQuery(context, listShareLinksQuerySchema);
  const identity = context.get('auth');
  const permission = query.entityType === 'route' ? PERMISSIONS.ROUTE_READ : PERMISSIONS.ORDER_READ;
  if (!(await authVerifier(context.env).hasPermission(identity, permission))) {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'You do not have permission to read share links',
    );
  }
  if (query.entityType === 'order') {
    await assertOrderReadable(context, query.entityId);
  }

  const organizationId = identity.organizationId;
  const rows = await rest(context).rest<ShareLinkRow[]>(
    `share_links?organization_id=eq.${encodeURIComponent(organizationId)}&entity_type=eq.${encodeURIComponent(query.entityType)}&entity_id=eq.${encodeURIComponent(query.entityId)}&select=id,token,entity_type,entity_id,options,expires_at,revoked_at,view_count,last_viewed_at,created_at&order=created_at.desc`,
    { organizationId },
  );
  return respond(context, 'listShareLinks', { items: (rows ?? []).map(toShareLink) });
});

shareLinkRoutes.post(ROUTES.createShareLink.path, requireAuth(), async (context) => {
  const body = await parseJson(context, createShareLinkRequestSchema);
  const organizationId = context.get('auth').organizationId;
  const payload = await rest(context).rest<CreateRpcResult | CreateRpcResult[]>(
    'rpc/create_share_link',
    {
      method: 'POST',
      organizationId,
      body: {
        p_entity_type: body.entityType,
        p_entity_id: body.entityId,
        p_options: body.options ?? {},
        p_expires_at: body.expiresAt ?? null,
      },
    },
  );
  const result = rpcFirst(payload);
  if (!result || result.status !== 'created' || !result.link_id || !result.token) {
    throw rejected(result?.status);
  }
  const link: ShareLink = {
    id: String(result.link_id),
    token: String(result.token),
    entityType: result.entity_type ?? body.entityType,
    entityId: String(result.entity_id ?? body.entityId),
    options: resolveShareLinkOptions(
      result.entity_type ?? body.entityType,
      result.options ?? body.options ?? {},
    ),
    expiresAt: result.expires_at == null ? null : String(result.expires_at),
    revokedAt: null,
    viewCount: 0,
    lastViewedAt: null,
    createdAt: String(result.created_at ?? new Date().toISOString()),
  };
  return respond(context, 'createShareLink', { link }, 201);
});

shareLinkRoutes.delete(ROUTES.revokeShareLink.path, requireAuth(), async (context) => {
  const { linkId } = parseParams(context, shareLinkParamsSchema);
  const organizationId = context.get('auth').organizationId;
  const payload = await rest(context).rest<RevokeRpcResult | RevokeRpcResult[]>(
    'rpc/revoke_share_link',
    {
      method: 'POST',
      organizationId,
      body: { p_link_id: linkId },
    },
  );
  const result = rpcFirst(payload);
  if (!result || result.status !== 'revoked') {
    throw rejected(result?.status);
  }
  return respond(context, 'revokeShareLink', { linkId: String(result.link_id ?? linkId) });
});
