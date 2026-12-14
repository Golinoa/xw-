import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { setTenantAttachmentDeps } from './routes';
import type { TenantAttachmentsRepository } from './tenant-attachments-service';

const ORG = 'c0000000-0000-4000-8000-000000000001';
const USER = 'c1000000-0000-4000-8000-000000000001';
const ORDER = 'c2000000-0000-4000-8000-000000000001';
const ATTACHMENT = 'c3000000-0000-4000-8000-000000000001';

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
    headObject: vi.fn().mockResolvedValue({ byteSize: 5 }),
    deleteObject: vi.fn().mockResolvedValue(undefined),
  };
}

function setup(
  repository: TenantAttachmentsRepository,
  adapter = adapterStub(),
  actor: AuthContext = identity,
  settingsData: Record<string, unknown> = {},
) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  setTenantAttachmentDeps({ repository, adapter });
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(actor),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    COMPANY_SETTINGS_REPOSITORY: {
      get: vi.fn().mockResolvedValue({
        organizationId: ORG,
        data: settingsData,
        version: 1,
        updatedAt: null,
        updatedBy: null,
      }),
      update: vi.fn(),
      autoLock: vi.fn().mockResolvedValue([]),
    },
  };
  return { testApp, env, adapter };
}

beforeEach(() => setTenantAttachmentDeps({}));

describe('tenant attachment routes', () => {
  it('creates a pending attachment and signs the upload URL', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          entityType: 'order_itinerary',
          entityId: ORDER,
          fileName: 'file.png',
          contentType: 'image/png',
          byteSize: 5,
        }),
      },
      env,
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      attachmentId: ATTACHMENT,
      uploadUrl: 'http://storage/sign/upload',
    });
  });

  // 合同附件是新建订单页的下单后上传入口：实体类型必须被契约接受，Word 也要过白名单。
  it('accepts an order contract Word upload under order.write', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockResolvedValue({
        status: 'created',
        attachment_id: ATTACHMENT,
        storage_path: `org/${ORG}/order_contract/${ORDER}/x-contract.docx`,
      }),
    });
    const { testApp, env } = setup(repository);
    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          entityType: 'order_contract',
          entityId: ORDER,
          fileName: '合同.docx',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          byteSize: 5,
        }),
      },
      env,
    );
    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'order_contract' }),
    );
  });

  it('refuses complete before the object exists', async () => {
    const adapter = adapterStub();
    adapter.headObject.mockResolvedValue(null);
    const { testApp, env } = setup(repositoryStub(), adapter);
    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/complete`,
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ attachmentId: ATTACHMENT }),
      },
      env,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toBe('CONFLICT');
  });

  it('translates a cross-tenant entity rejection into 404', async () => {
    const repository = repositoryStub({
      create: vi.fn().mockResolvedValue({ status: 'entity_not_found' }),
    });
    const { testApp, env } = setup(repository);
    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          entityType: 'order_itinerary',
          entityId: ORDER,
          fileName: 'file.png',
          contentType: 'image/png',
          byteSize: 5,
        }),
      },
      env,
    );
    expect(response.status).toBe(404);
  });

  it('signs a download URL for an existing attachment', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      `/api/attachments/${ATTACHMENT}/access`,
      { headers: authHeaders },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ url: 'http://storage/sign/download', status: 'stored' });
  });

  it('refuses upload to a member without order.write', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), {
      ...identity,
      permissions: ['order.read'],
    });

    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          entityType: 'order_itinerary',
          entityId: ORDER,
          fileName: 'file.png',
          contentType: 'image/png',
          byteSize: 5,
        }),
      },
      env,
    );

    expect(response.status).toBe(403);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('honours an edited attachment policy from company settings', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), identity, {
      attachmentPolicy: { maxBytes: 2, allowedTypes: ['image/png'], maxPerEntity: 10 },
    });

    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          entityType: 'order_itinerary',
          entityId: ORDER,
          fileName: 'file.png',
          contentType: 'image/png',
          byteSize: 5,
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });
});
