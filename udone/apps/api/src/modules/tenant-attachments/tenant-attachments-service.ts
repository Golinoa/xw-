import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient, createServiceRestClient } from '../../lib/rest-client';

export interface TenantAttachmentRow {
  attachmentId: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  status: 'pending' | 'stored';
  createdAt: string;
  storagePath?: string;
}

type CreateResult =
  | { status: 'created'; attachment_id: string; storage_path: string }
  | {
      status:
        | 'organization_required'
        | 'permission_denied'
        | 'entity_not_found'
        | 'invalid_file_name'
        | 'attachment_too_large'
        | 'attachment_type_rejected'
        | 'attachment_limit_reached';
    }
  | undefined;

type SimpleResult =
  | {
      status:
        | 'stored'
        | 'deleted'
        | 'attachment_not_found'
        | 'organization_required'
        | 'permission_denied';
      attachment_id?: string;
      storage_path?: string;
    }
  | undefined;

type DetailResult = {
  entity_type: string;
  attachment_id: string;
  storage_path: string;
  file_name: string;
  content_type: string;
  byte_size: number;
  status: 'pending' | 'stored';
} | null;

type ReorderResult =
  | { count: number; status: 'reordered' }
  | {
      status:
        | 'attachment_not_found'
        | 'entity_not_found'
        | 'organization_required'
        | 'permission_denied';
    }
  | undefined;

export interface TenantAttachmentsRepository {
  list(entityType: string, entityId: string): Promise<TenantAttachmentRow[]>;
  create(input: {
    entityType: string;
    entityId: string;
    fileName: string;
    contentType: string;
    byteSize: number;
  }): Promise<CreateResult>;
  complete(input: {
    actorId: string;
    attachmentId: string;
    organizationId: string;
    verifiedByteSize: number;
    verifiedContentType: string;
  }): Promise<SimpleResult>;
  get(attachmentId: string): Promise<DetailResult>;
  delete(attachmentId: string): Promise<SimpleResult>;
  reorder(input: {
    attachmentIds: string[];
    entityId: string;
    entityType: string;
  }): Promise<ReorderResult>;
}

export function createTenantAttachmentsRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
): TenantAttachmentsRepository {
  const client = createRestClient(environment, token);

  return {
    async list(entityType, entityId) {
      const rows = await client.rest<Array<Record<string, unknown>>>(
        `tenant_attachments?entity_type=eq.${encodeURIComponent(entityType)}&entity_id=eq.${encodeURIComponent(entityId)}&select=id,file_name,content_type,byte_size,status,created_at&order=sort_order.asc,created_at.asc`,
        { organizationId },
      );
      return rows.map((row) => ({
        attachmentId: String(row.id),
        fileName: String(row.file_name),
        contentType: String(row.content_type),
        byteSize: Number(row.byte_size),
        status: row.status === 'stored' ? 'stored' : 'pending',
        createdAt: String(row.created_at),
      }));
    },

    async create(input) {
      const rows = await client.rest<CreateResult[]>('rpc/create_tenant_attachment', {
        method: 'POST',
        organizationId,
        body: {
          p_entity_type: input.entityType,
          p_entity_id: input.entityId,
          p_file_name: input.fileName,
          p_content_type: input.contentType,
          p_byte_size: input.byteSize,
        },
      });
      // 返回 jsonb 的 RPC 经 PostgREST 给的是对象，不是 SETOF 那样的数组。
      return Array.isArray(rows) ? rows[0] : rows;
    },

    async complete(input) {
      // complete 只授予 service_role（B2）：持用户 JWT 直调 PostgREST 绕不过 HEAD 对账。
      // 权限判定仍留在库里，身份由本次调用显式传入（service_role 没有 auth.uid()）。
      const rows = await createServiceRestClient(environment).rest<SimpleResult[]>(
        'rpc/complete_tenant_attachment',
        {
          method: 'POST',
          organizationId: input.organizationId,
          body: {
            p_attachment_id: input.attachmentId,
            p_organization_id: input.organizationId,
            p_actor_id: input.actorId,
            p_verified_byte_size: input.verifiedByteSize,
            p_verified_content_type: input.verifiedContentType,
          },
        },
      );
      return Array.isArray(rows) ? rows[0] : rows;
    },

    async get(attachmentId) {
      const payload = await client.rest<DetailResult | DetailResult[]>(
        'rpc/get_tenant_attachment',
        {
          method: 'POST',
          organizationId,
          body: { p_attachment_id: attachmentId },
        },
      );
      return Array.isArray(payload) ? (payload[0] ?? null) : payload;
    },

    async delete(attachmentId) {
      const rows = await client.rest<SimpleResult[]>('rpc/delete_tenant_attachment', {
        method: 'POST',
        organizationId,
        body: { p_attachment_id: attachmentId },
      });
      return Array.isArray(rows) ? rows[0] : rows;
    },

    async reorder(input) {
      const payload = await client.rest<ReorderResult | ReorderResult[]>(
        'rpc/reorder_tenant_attachments',
        {
          method: 'POST',
          organizationId,
          body: {
            requested_entity_type: input.entityType,
            requested_entity_id: input.entityId,
            requested_attachment_ids: input.attachmentIds,
          },
        },
      );
      return Array.isArray(payload) ? payload[0] : payload;
    },
  };
}
