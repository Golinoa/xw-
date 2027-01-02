import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { StorageSignError } from '../ops/storage/sign';
import { setTenantAttachmentDeps } from './routes';
import type { TenantAttachmentsRepository } from './tenant-attachments-service';

const ORG = 'c0000000-0000-4000-8000-000000000001';
const USER = 'c1000000-0000-4000-8000-000000000001';
const ORDER = 'c2000000-0000-4000-8000-000000000001';
const ATTACHMENT = 'c3000000-0000-4000-8000-000000000001';
const OTHER_ATTACHMENT = 'c3000000-0000-4000-8000-000000000002';

const identity: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function repositoryStub(
  overrides: Partial<TenantAttachmentsRepository> = {},
): TenantAttachmentsRepository {
  return {
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockResolvedValue({
      status: 'created',
      attachment_id: ATTACHMENT,
      storage_path: `org/${ORG}/order_itinerary/${ORDER}/x-file.png`,
    }),
    complete: vi.fn().mockResolvedValue({ status: 'stored', attachment_id: ATTACHMENT }),
    get: vi.fn().mockResolvedValue({
      entity_type: 'order_itinerary',
      attachment_id: ATTACHMENT,
      storage_path: `org/${ORG}/order_itinerary/${ORDER}/x-file.png`,
      file_name: 'file.png',
      content_type: 'image/png',
      byte_size: 5,
      status: 'stored',
    }),
    delete: vi.fn().mockResolvedValue({ status: 'deleted' }),
    reorder: vi.fn().mockResolvedValue({ status: 'reordered', count: 0 }),
    ...overrides,
  };
}

function adapterStub() {
  return {
    signUpload: vi.fn().mockResolvedValue({
      uploadUrl: 'http://storage/sign/upload',
      uploadExpiresAt: '2026-12-02T00:00:00.000Z',
    }),
    signDownload: vi.fn().mockResolvedValue({
      url: 'http://storage/sign/download',
      expiresAt: '2026-12-02T00:00:00.000Z',
    }),
    headObject: vi.fn().mockResolvedValue({ byteSize: 5, contentType: 'image/png' }),
    deleteObject: vi.fn().mockResolvedValue(undefined),
  };
}

interface SetupOptions {
  repository?: TenantAttachmentsRepository;
  adapter?: ReturnType<typeof adapterStub>;
  actor?: AuthContext;
  settingsData?: Record<string, unknown>;
  envExtra?: Record<string, unknown>;
  deps?: { repository?: TenantAttachmentsRepository; adapter?: ReturnType<typeof adapterStub> };
}

function setup(options: SetupOptions = {}) {
  const repository = options.repository ?? repositoryStub();
  const adapter = options.adapter ?? adapterStub();
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  setTenantAttachmentDeps(options.deps ?? { repository, adapter });
  const env = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(options.actor ?? identity),
      hasPermission: vi.fn(async (context: AuthContext, permission: string) =>
        // 权限位集合是字面量联合，这里的桩只关心「集合里有就放行」，运行时按原字符串比较
        context.permissions.includes(permission as never),
      ),
    },
    COMPANY_SETTINGS_REPOSITORY: {
      get: vi.fn().mockResolvedValue({
        organizationId: ORG,
        data: options.settingsData ?? {},
        version: 1,
        updatedAt: null,
        updatedBy: null,
      }),
      update: vi.fn(),
      autoLock: vi.fn().mockResolvedValue([]),
    },
    ...(options.envExtra ?? {}),
  } as unknown as ApiEnvironment['Bindings'];
  return { testApp, env, repository, adapter };
}

const uploadBody = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    entityType: 'order_itinerary',
    entityId: ORDER,
    fileName: 'file.png',
    contentType: 'image/png',
    byteSize: 5,
    ...overrides,
  });

beforeEach(() => setTenantAttachmentDeps({}));
afterEach(() => vi.unstubAllGlobals());

describe('attachment list', () => {
  it('returns the rows of one entity', async () => {
    const row = {
      attachmentId: ATTACHMENT,
      fileName: 'file.png',
      contentType: 'image/png',
      byteSize: 5,
      status: 'stored' as const,
      createdAt: '2026-12-02T00:00:00.000Z',
    };
    const repository = repositoryStub({ list: vi.fn().mockResolvedValue([row]) });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments?entityType=order_itinerary&entityId=${ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ items: [row] });
    expect(repository.list).toHaveBeenCalledWith('order_itinerary', ORDER);
  });

  // 实体类型由契约枚举兜住：不在枚举里的一律 400，不会走到查库。
  it('refuses an entity type outside the contract enum', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments?entityType=supplier_quote&entityId=${ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The query parameters are invalid',
    });
    expect(repository.list).not.toHaveBeenCalled();
  });

  // 注入仓储被清空时走真仓储：这里用 fetch 桩验证它真的拼出了 PostgREST 查询。
  it('falls back to the REST repository when no stub is injected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal('fetch', fetchMock);
    const { testApp, env } = setup({
      deps: {},
      envExtra: {
        SUPABASE_URL: 'https://supabase.test',
        SUPABASE_PUBLISHABLE_KEY: 'anon-key',
      },
    });

    const response = await testApp.request(
      `/api/attachments?entityType=order_itinerary&entityId=${ORDER}`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ items: [] });
    const url = String((fetchMock.mock.calls[0]?.[0] as Request | string) ?? '');
    expect(url).toContain('/rest/v1/tenant_attachments');
    expect(url).toContain('entity_type=eq.order_itinerary');
    expect(url).toContain(`entity_id=eq.${ORDER}`);
  });
});

describe('attachment create rejections', () => {
  it('refuses more attachments than the tenant policy allows', async () => {
    const repository = repositoryStub({
      list: vi.fn().mockResolvedValue([
        {
          attachmentId: ATTACHMENT,
          fileName: 'file.png',
          contentType: 'image/png',
          byteSize: 5,
          status: 'stored',
          createdAt: '2026-12-02T00:00:00.000Z',
        },
      ]),
    });
    const { testApp, env } = setup({
      repository,
      settingsData: {
        attachmentPolicy: { maxBytes: 1024, allowedTypes: ['image/png'], maxPerEntity: 1 },
      },
    });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'CONFLICT',
      message: 'At most 1 attachments are allowed',
    });
    expect(repository.create).not.toHaveBeenCalled();
  });

  // 没有注入公司配置仓储时走 RPC 读策略：这里用 fetch 桩确认它读的是 get_company_settings。
  it('reads the tenant policy over RPC when no settings repository is injected', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        organizationId: ORG,
        data: {
          attachmentPolicy: { maxBytes: 2048, allowedTypes: ['image/png'], maxPerEntity: 3 },
        },
        version: 2,
        updatedAt: null,
        updatedBy: null,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { testApp, env } = setup({
      envExtra: {
        SUPABASE_URL: 'https://supabase.test',
        SUPABASE_PUBLISHABLE_KEY: 'anon-key',
      },
    });
    delete (env as unknown as Record<string, unknown>).COMPANY_SETTINGS_REPOSITORY;

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      attachmentId: ATTACHMENT,
      uploadUrl: 'http://storage/sign/upload',
    });
    const [request] = fetchMock.mock.calls[0] ?? [];
    expect(String((request as Request).url ?? request)).toContain(
      '/rest/v1/rpc/get_company_settings',
    );
  });

  it.each([
    ['permission_denied', 403, 'FORBIDDEN', 'No permission to change this attachment'],
    ['organization_required', 403, 'ORG_CONTEXT_REQUIRED', 'Organization context is required'],
    [
      'attachment_too_large',
      400,
      'VALIDATION_ERROR',
      'Attachment exceeds the configured size limit',
    ],
    ['attachment_type_rejected', 400, 'VALIDATION_ERROR', 'Attachment file is invalid'],
    ['invalid_file_name', 400, 'VALIDATION_ERROR', 'Attachment file is invalid'],
  ])('maps the %s rejection to %i', async (status, code, errorCode, message) => {
    const repository = repositoryStub({
      create: vi.fn().mockResolvedValue({ status }),
    });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(code);
    await expect(response.json()).resolves.toMatchObject({ code: errorCode, message });
  });

  it('keeps an unknown upstream status in the details', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockResolvedValue({ status: 'quota_exceeded' }),
    });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Attachment request was rejected',
      details: { reason: 'quota_exceeded' },
    });
  });

  it('reports an empty RPC answer as an unknown rejection', async () => {
    const repository = repositoryStub({ create: vi.fn().mockResolvedValue(undefined) });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Attachment request was rejected',
      details: { reason: 'unknown' },
    });
  });

  it('turns a storage signing failure into 503 with the storage detail', async () => {
    const adapter = adapterStub();
    adapter.signUpload.mockRejectedValue(
      new StorageSignError('sign failed', { status: 500, bucket: 'attachments', key: 'k.png' }),
    );
    const { testApp, env } = setup({ adapter });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Object storage is unavailable',
      details: { status: 500, bucket: 'attachments', key: 'k.png', reason: 'STORAGE_UNAVAILABLE' },
    });
  });

  it('turns an unexpected signing error into 503 without storage detail', async () => {
    const adapter = adapterStub();
    adapter.signUpload.mockRejectedValue(new Error('boom'));
    const { testApp, env } = setup({ adapter });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(503);
    const body = (await response.json()) as { details: Record<string, unknown> };
    expect(body.details).toEqual({ reason: 'STORAGE_UNAVAILABLE' } as never);
  });

  // 没有注入 adapter 时用环境变量里的厂商配置现建一个：未知厂商必须报 503，不能静默回落。
  it('falls back to the environment storage backend', async () => {
    const { testApp, env } = setup({
      deps: { repository: repositoryStub() },
      envExtra: { STORAGE_BACKEND: 'minio' },
    });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: uploadBody() },
      env,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Object storage is unavailable',
      details: { reason: 'STORAGE_UNAVAILABLE' },
    });
  });
});

describe('attachment complete', () => {
  const completeRequest = (body: string) => ({
    method: 'POST' as const,
    headers: jsonHeaders,
    body,
  });

  it('reports a missing attachment row as 404', async () => {
    const repository = repositoryStub({ get: vi.fn().mockResolvedValue(null) });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Attachment not found',
    });
  });

  it('refuses a body attachment id that differs from the path', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: OTHER_ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Attachment id does not match the path',
    });
    expect(repository.complete).not.toHaveBeenCalled();
  });

  // 第一次 get 拿到行、第二次 get（按 body 的 id 再确认）返回 null：竞态下被删了。
  it('reports a vanished row on the second lookup', async () => {
    const repository = repositoryStub({
      get: vi
        .fn()
        .mockResolvedValueOnce({
          entity_type: 'order_itinerary',
          attachment_id: ATTACHMENT,
          storage_path: 'k.png',
          file_name: 'file.png',
          content_type: 'image/png',
          byte_size: 5,
          status: 'pending',
        })
        .mockResolvedValueOnce(null),
    });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(404);
    expect(repository.complete).not.toHaveBeenCalled();
  });

  it('turns a head request failure into 503', async () => {
    const adapter = adapterStub();
    adapter.headObject.mockRejectedValue(
      new StorageSignError('head failed', { bucket: 'attachments', key: 'k.png' }),
    );
    const { testApp, env } = setup({ adapter });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Object storage is unavailable',
      details: { bucket: 'attachments', key: 'k.png', reason: 'STORAGE_UNAVAILABLE' },
    });
  });

  it('accepts an already stored row and answers stored', async () => {
    const repository = repositoryStub({
      complete: vi.fn().mockResolvedValue({ status: 'deleted', attachment_id: ATTACHMENT }),
    });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      attachmentId: ATTACHMENT,
      status: 'stored',
    });
    expect(repository.complete).toHaveBeenCalledWith(
      expect.objectContaining({ attachmentId: ATTACHMENT }),
    );
  });

  it('maps a rejected completion to 404', async () => {
    const repository = repositoryStub({
      complete: vi.fn().mockResolvedValue({ status: 'attachment_not_found' }),
    });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ message: 'Attachment not found' });
  });

  it('maps an empty completion answer to an unknown rejection', async () => {
    const repository = repositoryStub({ complete: vi.fn().mockResolvedValue(undefined) });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      completeRequest(JSON.stringify({ attachmentId: ATTACHMENT })),
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Attachment request was rejected',
      details: { reason: 'unknown' },
    });
  });
});

describe('attachment access', () => {
  it('answers the full download envelope', async () => {
    const { testApp, env } = setup();

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/access`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      url: 'http://storage/sign/download',
      expiresAt: '2026-12-02T00:00:00.000Z',
      fileName: 'file.png',
      contentType: 'image/png',
      byteSize: 5,
      status: 'stored',
    });
  });

  it('reports a missing attachment as 404', async () => {
    const { testApp, env } = setup({
      repository: repositoryStub({ get: vi.fn().mockResolvedValue(null) }),
    });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/access`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ message: 'Attachment not found' });
  });

  it('turns a download signing failure into 503', async () => {
    const adapter = adapterStub();
    adapter.signDownload.mockRejectedValue(
      new StorageSignError('sign failed', { status: 503, bucket: 'attachments', key: 'k.png' }),
    );
    const { testApp, env } = setup({ adapter });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/access`,
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      details: { status: 503, bucket: 'attachments', key: 'k.png', reason: 'STORAGE_UNAVAILABLE' },
    });
  });
});

describe('attachment delete', () => {
  it('deletes the row and the object behind it', async () => {
    const repository = repositoryStub({
      delete: vi
        .fn()
        .mockResolvedValue({ status: 'deleted', storage_path: 'org/x/order_itinerary/o/x.png' }),
    });
    const adapter = adapterStub();
    const { testApp, env } = setup({ repository, adapter });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ attachmentId: ATTACHMENT });
    expect(repository.delete).toHaveBeenCalledWith(ATTACHMENT);
    expect(adapter.deleteObject).toHaveBeenCalledWith('org/x/order_itinerary/o/x.png');
  });

  it('skips the object removal when the row has no storage path', async () => {
    const adapter = adapterStub();
    const { testApp, env } = setup({ adapter });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(adapter.deleteObject).not.toHaveBeenCalled();
  });

  it('reports a missing attachment as 404', async () => {
    const { testApp, env } = setup({
      repository: repositoryStub({ get: vi.fn().mockResolvedValue(null) }),
    });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ message: 'Attachment not found' });
  });

  it('translates an entity rejection into 404', async () => {
    const repository = repositoryStub({
      delete: vi.fn().mockResolvedValue({ status: 'entity_not_found' }),
    });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      message: 'The order for this attachment was not found',
    });
  });

  it('maps an empty delete answer to an unknown rejection', async () => {
    const repository = repositoryStub({ delete: vi.fn().mockResolvedValue(undefined) });
    const { testApp, env } = setup({ repository });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Attachment request was rejected',
      details: { reason: 'unknown' },
    });
  });

  it('still reports success when the object removal fails after the row is gone', async () => {
    const repository = repositoryStub({
      delete: vi
        .fn()
        .mockResolvedValue({ status: 'deleted', storage_path: 'org/x/order_itinerary/o/x.png' }),
    });
    const adapter = adapterStub();
    adapter.deleteObject.mockRejectedValue(
      new StorageSignError('delete failed', { bucket: 'attachments', key: 'x.png' }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { testApp, env } = setup({ repository, adapter });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ attachmentId: ATTACHMENT });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('tenant_attachment_object_delete_failed'),
    );
    warn.mockRestore();
  });

  it('does not touch the object store for a pending attachment that was never uploaded', async () => {
    const repository = repositoryStub({
      get: vi.fn().mockResolvedValue({
        entity_type: 'order_itinerary',
        attachment_id: ATTACHMENT,
        storage_path: 'org/x/order_itinerary/o/x.png',
        file_name: 'file.png',
        content_type: 'image/png',
        byte_size: 5,
        status: 'pending',
      }),
      delete: vi
        .fn()
        .mockResolvedValue({ status: 'deleted', storage_path: 'org/x/order_itinerary/o/x.png' }),
    });
    const adapter = adapterStub();
    const { testApp, env } = setup({ repository, adapter });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(repository.delete).toHaveBeenCalledWith(ATTACHMENT);
    expect(adapter.deleteObject).not.toHaveBeenCalled();
  });

  it('refuses a member without order.write', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup({
      repository,
      actor: { ...identity, permissions: ['order.read'] },
    });

    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}`,
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      message: 'You do not have permission to access this attachment',
    });
    expect(repository.delete).not.toHaveBeenCalled();
  });
});
