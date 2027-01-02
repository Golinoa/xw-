import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { createTenantAttachmentsRepository } from './tenant-attachments-service';

const ORG = 'c0000000-0000-4000-8000-000000000001';
const ORDER = 'c0000000-0000-4000-8000-0000000000aa';
const ATTACHMENT = 'c0000000-0000-4000-8000-0000000000bb';

const env = {
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  // complete 只授予 service_role（B2），所以仓储必须持有 service 密钥。
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_URL: 'https://example.supabase.co',
} as ApiEnvironment['Bindings'];

const COMPLETE_INPUT = {
  actorId: 'c0000000-0000-4000-8000-0000000000cc',
  attachmentId: 'c0000000-0000-4000-8000-0000000000bb',
  organizationId: ORG,
  verifiedByteSize: 1024,
  verifiedContentType: 'image/webp',
};

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  });
}

function stubFetch(payloads: unknown[]): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawBody = init?.body;
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) : undefined,
    });
    return jsonResponse(payloads.shift());
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

function repository() {
  return createTenantAttachmentsRepository(env, 'token-abc', ORG);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tenant attachments repository list', () => {
  it('scopes the read to the entity and maps every column', async () => {
    const { calls } = stubFetch([
      [
        {
          id: 'att-1',
          file_name: 'passport.pdf',
          content_type: 'application/pdf',
          byte_size: '2048',
          status: 'stored',
          created_at: '2026-01-02T03:04:05Z',
        },
        {
          id: 'att-2',
          file_name: 'scan.png',
          content_type: 'image/png',
          byte_size: 512,
          status: 'pending',
          created_at: '2026-01-02T03:05:06Z',
        },
      ],
    ]);
    const rows = await repository().list('order', ORDER);
    expect(calls[0].url).toBe(
      'https://example.supabase.co/rest/v1/tenant_attachments?entity_type=eq.order&entity_id=eq.' +
        ORDER +
        '&select=id,file_name,content_type,byte_size,status,created_at&order=sort_order.asc,created_at.asc',
    );
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers).toEqual({
      apikey: 'publishable-key',
      Authorization: 'Bearer token-abc',
      'Content-Type': 'application/json',
      'X-Organization-ID': ORG,
    });
    expect(rows).toEqual([
      {
        attachmentId: 'att-1',
        fileName: 'passport.pdf',
        contentType: 'application/pdf',
        byteSize: 2048,
        status: 'stored',
        createdAt: '2026-01-02T03:04:05Z',
      },
      {
        attachmentId: 'att-2',
        fileName: 'scan.png',
        contentType: 'image/png',
        byteSize: 512,
        status: 'pending',
        createdAt: '2026-01-02T03:05:06Z',
      },
    ]);
  });

  it('treats any status other than stored as pending', async () => {
    stubFetch([
      [
        {
          id: 'att-3',
          file_name: 'a.pdf',
          content_type: 'application/pdf',
          byte_size: 1,
          status: 'quarantined',
          created_at: 'x',
        },
      ],
    ]);
    const rows = await repository().list('tourist', ORDER);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('pending');
  });
});

describe('tenant attachments repository create', () => {
  it('posts the five p_ arguments and unwraps a one-element array result', async () => {
    const { calls } = stubFetch([
      [{ status: 'created', attachment_id: ATTACHMENT, storage_path: ORG + '/' + ATTACHMENT }],
    ]);
    const result = await repository().create({
      entityType: 'order',
      entityId: ORDER,
      fileName: 'itinerary.pdf',
      contentType: 'application/pdf',
      byteSize: 4096,
    });
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/create_tenant_attachment');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['X-Organization-ID']).toBe(ORG);
    expect(calls[0].body).toEqual({
      p_entity_type: 'order',
      p_entity_id: ORDER,
      p_file_name: 'itinerary.pdf',
      p_content_type: 'application/pdf',
      p_byte_size: 4096,
    });
    expect(result).toEqual({
      status: 'created',
      attachment_id: ATTACHMENT,
      storage_path: ORG + '/' + ATTACHMENT,
    });
  });

  it('returns the jsonb object form the RPC sends for rejection statuses', async () => {
    stubFetch([{ status: 'attachment_too_large' }]);
    const result = await repository().create({
      entityType: 'order',
      entityId: ORDER,
      fileName: 'huge.zip',
      contentType: 'application/zip',
      byteSize: 999,
    });
    expect(result).toEqual({ status: 'attachment_too_large' });
  });
});

describe('tenant attachments repository complete', () => {
  it('posts the HEAD-verified facts with the service role key', async () => {
    const { calls } = stubFetch([[{ status: 'stored', attachment_id: ATTACHMENT }]]);
    const result = await repository().complete(COMPLETE_INPUT);
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/complete_tenant_attachment');
    expect(calls[0].method).toBe('POST');
    // service_role：apikey 与 Authorization 必须是同一个令牌，否则 PostgREST 以 anon 执行。
    expect(calls[0].headers.apikey).toBe('service-role-key');
    expect(calls[0].headers.Authorization).toBe('Bearer service-role-key');
    expect(calls[0].body).toEqual({
      p_attachment_id: ATTACHMENT,
      p_organization_id: ORG,
      p_actor_id: COMPLETE_INPUT.actorId,
      p_verified_byte_size: 1024,
      p_verified_content_type: 'image/webp',
    });
    expect(result).toEqual({ status: 'stored', attachment_id: ATTACHMENT });
  });

  it('returns the object form as-is', async () => {
    stubFetch([{ status: 'attachment_not_found' }]);
    expect(await repository().complete(COMPLETE_INPUT)).toEqual({
      status: 'attachment_not_found',
    });
  });
});

describe('tenant attachments repository get', () => {
  const detail = {
    entity_type: 'order',
    attachment_id: ATTACHMENT,
    storage_path: 'org/att',
    file_name: 'a.pdf',
    content_type: 'application/pdf',
    byte_size: 12,
    status: 'stored',
  };

  it('reads the RPC detail row and returns the first element', async () => {
    const { calls } = stubFetch([[detail]]);
    expect(await repository().get(ATTACHMENT)).toEqual(detail);
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/get_tenant_attachment');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({ p_attachment_id: ATTACHMENT });
  });

  it('returns null when the RPC array is empty', async () => {
    stubFetch([[]]);
    expect(await repository().get(ATTACHMENT)).toBeNull();
  });

  it('returns the object form without unwrapping', async () => {
    stubFetch([detail]);
    expect(await repository().get(ATTACHMENT)).toEqual(detail);
  });
});

describe('tenant attachments repository delete', () => {
  it('calls the delete RPC and unwraps the array form', async () => {
    const { calls } = stubFetch([[{ status: 'deleted', attachment_id: ATTACHMENT }]]);
    const result = await repository().delete(ATTACHMENT);
    expect(calls[0].url).toBe('https://example.supabase.co/rest/v1/rpc/delete_tenant_attachment');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toEqual({ p_attachment_id: ATTACHMENT });
    expect(result).toEqual({ status: 'deleted', attachment_id: ATTACHMENT });
  });

  it('returns the object form as-is', async () => {
    stubFetch([{ status: 'permission_denied' }]);
    expect(await repository().delete(ATTACHMENT)).toEqual({ status: 'permission_denied' });
  });
});
