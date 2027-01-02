import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  routeCoverParamsSchema,
  setRouteCoverRequestSchema,
} from '@erp/contracts';
import { parseJson, parseParams, respond } from '../../lib/contract';
import { createRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { createStorageAdapter } from '../storage/adapter';

/**
 * 线路封面（M4）：GET/PUT /api/routes/:routeId/cover。
 *
 * 封面本体就是 `tenant_attachments` 里 entity_type='route_cover' 的一行，`routes.cover_attachment_id`
 * 只是指针。所以「换封面」= 改指针 + 删旧行 + 删旧对象；旧对象不删就会在私有桶里长期留垃圾。
 * 四步上传链路（create/直传/complete）仍走 tenant-attachments，这里只管指针与回收。
 */
export const routeImageRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

interface RouteCoverRow {
  id: string;
  cover_attachment_id: null | string;
  deleted_at: null | string;
}

interface AttachmentDetail {
  attachment_id: string;
  byte_size: number;
  content_type: string;
  entity_id: string;
  entity_type: string;
  file_name: string;
  status: 'pending' | 'stored';
  storage_path: string;
}

function rest(context: ApiContext) {
  return createRestClient(context.env, context.get('authToken'));
}

async function loadAttachment(
  context: ApiContext,
  attachmentId: string,
): Promise<AttachmentDetail | null> {
  const payload = await rest(context).rest<AttachmentDetail | AttachmentDetail[]>(
    'rpc/get_tenant_attachment',
    {
      method: 'POST',
      organizationId: context.get('auth').organizationId,
      body: { p_attachment_id: attachmentId },
    },
  );
  return Array.isArray(payload) ? (payload[0] ?? null) : payload;
}

async function loadRouteRow(context: ApiContext, routeId: string) {
  const organizationId = context.get('auth').organizationId;
  const rows = await rest(context).rest<RouteCoverRow[]>(
    `routes?id=eq.${encodeURIComponent(routeId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=id,cover_attachment_id,deleted_at`,
    { organizationId },
  );
  const route = rows[0];
  if (!route || route.deleted_at) {
    throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Route not found');
  }
  return route;
}

function toPayload(
  routeId: string,
  coverAttachmentId: null | string,
  detail: AttachmentDetail | null,
) {
  return {
    routeId,
    coverAttachmentId: detail ? coverAttachmentId : null,
    attachment: detail
      ? {
          attachmentId: String(detail.attachment_id),
          fileName: String(detail.file_name),
          contentType: String(detail.content_type),
          byteSize: Number(detail.byte_size),
          status: detail.status,
        }
      : null,
  };
}

async function readCover(context: ApiContext, routeId: string) {
  const route = await loadRouteRow(context, routeId);
  if (!route.cover_attachment_id) return toPayload(routeId, null, null);
  // 指针存在但附件已被别处删掉时（FK ON DELETE SET NULL 理论上会置空），按「无封面」返回。
  const detail = await loadAttachment(context, route.cover_attachment_id);
  return toPayload(routeId, route.cover_attachment_id, detail);
}

/** 旧封面回收：先删行再删对象；对象删失败只记日志，全是孤儿而不是死链。 */
async function discardPreviousCover(context: ApiContext, attachmentId: string): Promise<void> {
  const detail = await loadAttachment(context, attachmentId).catch(() => null);
  const organizationId = context.get('auth').organizationId;
  try {
    const result = await rest(context).rest<{ status?: string; storage_path?: string } | undefined>(
      'rpc/delete_tenant_attachment',
      {
        method: 'POST',
        organizationId,
        body: { p_attachment_id: attachmentId },
      },
    );
    const storagePath = result?.storage_path ?? detail?.storage_path;
    if (detail?.status === 'stored' && storagePath) {
      await createStorageAdapter(context.env).deleteObject(storagePath);
    }
  } catch (cause) {
    console.warn(
      JSON.stringify({
        event: 'route_cover_orphan_cleanup_failed',
        attachmentId,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  }
}

routeImageRoutes.get(
  ROUTES.getRouteCover.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_READ),
  async (context) => {
    const { routeId } = parseParams(context, routeCoverParamsSchema);
    return respond(context, 'getRouteCover', await readCover(context, routeId));
  },
);

routeImageRoutes.put(
  ROUTES.setRouteCover.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const { routeId } = parseParams(context, routeCoverParamsSchema);
    const body = await parseJson(context, setRouteCoverRequestSchema);
    const route = await loadRouteRow(context, routeId);
    const previousId = route.cover_attachment_id ?? null;

    if (body.attachmentId) {
      const detail = await loadAttachment(context, body.attachmentId);
      // 只接受本线路自己的 route_cover 附件：拿别人的订单图或别的线路的图当封面一律拒。
      if (!detail || detail.entity_type !== 'route_cover' || detail.entity_id !== routeId) {
        throw new ApiHttpError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          'Attachment is not a cover of this route',
          { reason: 'ROUTE_COVER_ATTACHMENT_MISMATCH' },
        );
      }
      if (detail.status !== 'stored') {
        throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'Attachment was not uploaded', {
          reason: 'ATTACHMENT_NOT_UPLOADED',
        });
      }
    }

    if (previousId !== body.attachmentId) {
      await rest(context).rest(`routes?id=eq.${encodeURIComponent(routeId)}`, {
        method: 'PATCH',
        organizationId: context.get('auth').organizationId,
        body: { cover_attachment_id: body.attachmentId },
      });
      if (previousId) await discardPreviousCover(context, previousId);
    }

    return respond(context, 'setRouteCover', await readCover(context, routeId));
  },
);
