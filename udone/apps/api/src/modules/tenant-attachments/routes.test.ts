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

  // 结算凭证（R-SETTLE-02）：批次建完后要挂银行回单，走 settlement 实体类型。
  const SETTLEMENT_BATCH = 'c4000000-0000-4000-8000-000000000001';
  const financeIdentity: AuthContext = {
    ...identity,
    role: 'finance',
    permissions: ['order.read', 'finance.write'],
  };

  function settlementUpload(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
      entityType: 'settlement',
      entityId: SETTLEMENT_BATCH,
      fileName: '回单.pdf',
      contentType: 'application/pdf',
      byteSize: 5,
      ...overrides,
    });
  }

  it('creates a settlement voucher under the voucher policy, not the tenant attachment policy', async () => {
    const repository = repositoryStub();
    // 公司策略设成只收 png 且 2 字节：若结算凭证误用了它，这个用例会 400。
    const { testApp, env } = setup(repository, adapterStub(), financeIdentity, {
      attachmentPolicy: { maxBytes: 2, allowedTypes: ['image/png'], maxPerEntity: 10 },
    });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: settlementUpload() },
      env,
    );

    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'settlement', entityId: SETTLEMENT_BATCH }),
    );
  });

  it('rejects a settlement voucher type outside the voucher whitelist', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), financeIdentity);

    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: settlementUpload({
          fileName: '回单.docx',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('rejects a settlement voucher larger than 20MB', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), financeIdentity);

    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: settlementUpload({ byteSize: 20 * 1024 * 1024 + 1 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('refuses a settlement voucher without finance.write', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), identity);

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: settlementUpload() },
      env,
    );

    expect(response.status).toBe(403);
    expect(repository.create).not.toHaveBeenCalled();
  });

  // 收付款凭证（迁移 20261203000005 D1）：挂 finance_applications.id，与结算凭证同口径。
  const FINANCE_APPLICATION = 'c4100000-0000-4000-8000-000000000001';

  function financeVoucherUpload(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
      entityType: 'finance_voucher',
      entityId: FINANCE_APPLICATION,
      fileName: '回单.pdf',
      contentType: 'application/pdf',
      byteSize: 20 * 1024 * 1024,
      ...overrides,
    });
  }

  it('creates a finance voucher under the voucher policy, not the tenant attachment policy', async () => {
    const repository = repositoryStub();
    // 公司策略只收 png 且 2 字节：收款凭证若误用它，20MB 的 PDF 回单会被 400 拒掉。
    const { testApp, env } = setup(repository, adapterStub(), financeIdentity, {
      attachmentPolicy: { maxBytes: 2, allowedTypes: ['image/png'], maxPerEntity: 10 },
    });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: financeVoucherUpload() },
      env,
    );

    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'finance_voucher', entityId: FINANCE_APPLICATION }),
    );
  });

  it('rejects a finance voucher larger than 20MB', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), financeIdentity);

    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: financeVoucherUpload({ byteSize: 20 * 1024 * 1024 + 1 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('refuses a finance voucher without finance.write', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), identity);

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: financeVoucherUpload() },
      env,
    );

    expect(response.status).toBe(403);
    expect(repository.create).not.toHaveBeenCalled();
  });

  // 客户附件（迁移 20261216100004）：证件扫描件走 customer 实体类型 + 20MB 客户策略。
  const CUSTOMER_ATTACHMENT_HOST = 'c5000000-0000-4000-8000-000000000001';
  const customerIdentity: AuthContext = {
    ...identity,
    permissions: ['customer.read', 'customer.write'],
  };

  function customerUpload(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
      entityType: 'customer',
      entityId: CUSTOMER_ATTACHMENT_HOST,
      fileName: '身份证.jpg',
      contentType: 'image/jpeg',
      byteSize: 5,
      ...overrides,
    });
  }

  it('creates a customer attachment under customer.write', async () => {
    const repository = repositoryStub();
    // 公司策略设成只收 png 且 2 字节：若客户附件误用了它，这里会 400。
    const { testApp, env } = setup(repository, adapterStub(), customerIdentity, {
      attachmentPolicy: { maxBytes: 2, allowedTypes: ['image/png'], maxPerEntity: 10 },
    });

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: customerUpload() },
      env,
    );

    expect(response.status).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'customer',
        entityId: CUSTOMER_ATTACHMENT_HOST,
      }),
    );
  });

  it('refuses a customer attachment larger than 20MB', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), customerIdentity);

    const response = await testApp.request(
      '/api/attachments',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: customerUpload({ byteSize: 20 * 1024 * 1024 + 1 }),
      },
      env,
    );

    expect(response.status).toBe(400);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('refuses a customer attachment without customer.write', async () => {
    const repository = repositoryStub();
    const { testApp, env } = setup(repository, adapterStub(), identity);

    const response = await testApp.request(
      '/api/attachments',
      { method: 'POST', headers: jsonHeaders, body: customerUpload() },
      env,
    );

    expect(response.status).toBe(403);
    expect(repository.create).not.toHaveBeenCalled();
  });
});
