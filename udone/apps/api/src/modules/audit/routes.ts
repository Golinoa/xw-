import { Hono } from 'hono';
import type { Context } from 'hono';
import { PERMISSIONS, ROUTES, auditListQuerySchema } from '@erp/contracts';
import { parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import type { AuditRepository } from './audit-service';
import { auditRepository } from './audit-service';

/**
 * 租户侧审计查询（R-AUDIT-01）。
 *
 * 只读，且读也要 audit.read —— 与数据库 RLS 策略是同一道门的两层。
 * 审计表没有任何写/删端点：能改的日志不是证据。
 */
export const auditRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

function repository(context: ApiContext): AuditRepository {
  return context.env.AUDIT_REPOSITORY ?? auditRepository(context.env, context.get('authToken'));
}

/**
 * 历史数据里 request_id 曾被写成整段 PostgREST headers JSON（含 authorization Bearer token）。
 * 数据库迁移已修写入侧并清理历史，这里再做一层读取侧兜底：认出 headers JSON 就只取请求 ID，
 * 解析不出就置 NULL，绝不把疑似 token 的内容透给前端。
 */
function sanitizeRequestId(requestId: string | null): string | null {
  if (!requestId) return requestId;
  const trimmed = requestId.trim();
  if (!trimmed.startsWith('{')) return requestId;
  try {
    const headers = JSON.parse(trimmed) as Record<string, unknown>;
    const candidate = headers['sb-request-id'] ?? headers['x-request-id'];
    return typeof candidate === 'string' && candidate.length > 0 ? candidate.slice(0, 128) : null;
  } catch {
    return null;
  }
}

auditRoutes.get(
  ROUTES.listAuditFacets.path,
  requireAuth(),
  requirePermission(PERMISSIONS.AUDIT_READ),
  async (context) => {
    const facets = await repository(context).facets(context.get('auth').organizationId);
    return respond(context, 'listAuditFacets', facets);
  },
);

auditRoutes.get(
  ROUTES.listAuditEvents.path,
  requireAuth(),
  requirePermission(PERMISSIONS.AUDIT_READ),
  async (context) => {
    const query = parseQuery(context, auditListQuerySchema);
    const page = await repository(context).list(query, context.get('auth').organizationId);
    return respond(context, 'listAuditEvents', {
      ...page,
      items: page.items.map((item) => ({ ...item, requestId: sanitizeRequestId(item.requestId) })),
    });
  },
);
