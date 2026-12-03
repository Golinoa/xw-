import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from '@erp/contracts';
import {
  ERROR_CODES,
  ROUTES,
  TENANT_ATTACHMENT_MAX_BYTES,
  completeTenantAttachmentRequestSchema,
  createTenantAttachmentRequestSchema,
  deleteTenantAttachmentRequestSchema,
  listTenantAttachmentsQuerySchema,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { PERMISSIONS } from '@erp/contracts';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { StorageSignError } from '../ops/storage/sign';
import { createStorageAdapter } from '../storage/adapter';
import { createTenantAttachmentsRepository } from './tenant-attachments-service';

export const tenantAttachmentRoutes = new Hono<ApiEnvironment>();

// 当前只有 order_itinerary 一种实体，按订单权限分级：读附件要 order.read，传/删要 order.write。
// 将来加收款凭证 / 发票实体时，必须按 entityType 细化这张映射，不能图省事继续沿用订单权限。
const attachmentReadPermission = PERMISSIONS.ORDER_READ;
const attachmentWritePermission = PERMISSIONS.ORDER_WRITE;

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
        `Attachment exceeds ${TENANT_ATTACHMENT_MAX_BYTES} bytes`,
      );
    case 'attachment_type_rejected':
    case 'invalid_file_name':
      return new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Attachment file is invalid');
    default:
      return new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        `Attachment request was rejected: ${status}`,
        {
          reason: status,
        },
      );
  }
}

const attachmentIdSchema = z.object({ attachmentId: z.uuid() });

tenantAttachmentRoutes.get(
  ROUTES.listTenantAttachments.path,
  requireAuth(),
  requirePermission(attachmentReadPermission),
  async (context) => {
    const query = parseQuery(context, listTenantAttachmentsQuerySchema);
    const items = await repository(context).list(query.entityType, query.entityId);
    return respond(context, 'listTenantAttachments', { items });
  },
);

tenantAttachmentRoutes.post(
  ROUTES.createTenantAttachment.path,
  requireAuth(),
  requirePermission(attachmentWritePermission),
  async (context) => {
    const body = await parseJson(context, createTenantAttachmentRequestSchema);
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
  },
);

tenantAttachmentRoutes.post(
  ROUTES.completeTenantAttachment.path,
  requireAuth(),
  requirePermission(attachmentWritePermission),
  async (context) => {
    const params = parseParams(context, attachmentIdSchema);
    const body = await parseJson(context, completeTenantAttachmentRequestSchema);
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

    const result = await repository(context).complete(body.attachmentId);
    if (!result || (result.status !== 'stored' && result.status !== 'deleted')) {
      throw rejected(result?.status ?? 'unknown');
    }
    return respond(context, 'completeTenantAttachment', {
      attachmentId: body.attachmentId,
      status: 'stored' as const,
    });
  },
);

tenantAttachmentRoutes.get(
  ROUTES.accessTenantAttachment.path,
  requireAuth(),
  requirePermission(attachmentReadPermission),
  async (context) => {
    const params = parseParams(context, attachmentIdSchema);
    const detail = await repository(context).get(params.attachmentId);
    if (!detail) throw rejected('attachment_not_found');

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
  },
);

tenantAttachmentRoutes.delete(
  ROUTES.deleteTenantAttachment.path,
  requireAuth(),
  requirePermission(attachmentWritePermission),
  async (context) => {
    const params = parseParams(
      context,
      deleteTenantAttachmentRequestSchema.pick({ attachmentId: true }),
    );
    // 先删数据库行再删对象：反过来会在 RPC 失败时留下「行还在、文件已没」的死链。
    // 顺序颠倒的代价只是多留一个孤儿对象，比用户点开附件 404 好排查。
    const result = await repository(context).delete(params.attachmentId);
    if (!result || result.status !== 'deleted') throw rejected(result?.status ?? 'unknown');
    if (result.storage_path) {
      await adapter(context)
        .deleteObject(result.storage_path)
        .catch((cause: unknown) => {
          throw storageUnavailable(cause);
        });
    }
    return respond(context, 'deleteTenantAttachment', { attachmentId: params.attachmentId });
  },
);
