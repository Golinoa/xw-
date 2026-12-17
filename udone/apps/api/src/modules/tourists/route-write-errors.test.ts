import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestRequestError } from '../../lib/rest-client';
import type { TouristRecord, TouristRepository } from './tourist-service';
import { TouristDocumentConflictError } from './tourist-service';

/**
 * 名单写入路径的错误出口与「只填必填项」的返回形状。
 *
 * 这几条分支的共性是：它们都在某一步失败之后才走到 —— 证件重复（409）、
 * 游客已删（404）、CSV 有格式错误 / 全是重复 / 没有数据行（400 / 409），
 * 以及导入 RPC 把上游 404、409 传回来的情况。只测顺利路径看不到任何一条。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'customer.sensitive.read'],
  dataScope: 'all',
};

const operatorIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  permissions: ['order.read', 'order.write'],
  dataScope: 'own',
};

/** 只填了必填项：手机、证件、年龄、备注全空。 */
const sparse: TouristRecord = {
  id: 'tourist-sparse',
  name: '李四',
  personType: 'child',
  gender: 'unknown',
  createdAt: '2026-11-16T00:00:00Z',
  updatedAt: '2026-11-16T00:00:00Z',
};

const full: TouristRecord = {
  id: 'tourist-full',
  name: '张一',
  phone: '13800000101',
  documentType: 'id_card',
  documentNumber: '110101199001011234',
  personType: 'adult',
  age: 36,
  gender: 'male',
  remark: '素食',
  createdAt: '2026-11-16T00:00:00Z',
  updatedAt: '2026-11-16T00:00:00Z',
};

function repositoryStub(overrides: Partial<TouristRepository> = {}): TouristRepository {
  return {
    readRoster: vi.fn().mockResolvedValue({
      items: [full, sparse],
      declared: { adultCount: 1, childCount: 1 },
    }),
    create: vi.fn().mockResolvedValue(full),
    update: vi.fn().mockResolvedValue(full),
    remove: vi.fn().mockResolvedValue(true),
    listDocuments: vi.fn().mockResolvedValue([]),
    importRows: vi.fn().mockResolvedValue({ inserted: 1, deleted: 0 }),
    ...overrides,
  };
}

function setup(repository: TouristRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    TOURIST_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };
const HEADER = '姓名,手机,证件类型,证件号,成人/儿童,年龄,性别,备注';
const csv = (...rows: string[]) => [HEADER, ...rows].join('\r\n') + '\r\n';
const VALID_ROW = '张三,13800000101,身份证,110101199001011234,成人,30,男,';

describe('tourist roster response shape', () => {
  it('omits every optional field that was never filled in', async () => {
    const { testApp, env } = setup(repositoryStub(), operatorIdentity);
    const response = await testApp.request(
      '/api/orders/order-1/tourists',
      { headers: authHeaders },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { roster: { items: Array<Record<string, unknown>> } };
    expect(body.roster.items[1]).toEqual({
      id: 'tourist-sparse',
      name: '李四',
      personType: 'child',
      gender: 'unknown',
      createdAt: '2026-11-16T00:00:00Z',
      updatedAt: '2026-11-16T00:00:00Z',
    });
    // 有敏感权限也没用：库里就没填，返回体里不该出现空串或 null。
    expect(body.roster.items[1]).not.toHaveProperty('phone');
    expect(body.roster.items[1]).not.toHaveProperty('documentNumber');
  });

  it('unmasks the phone and the document only for a caller with the sensitive permission', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists',
      { headers: authHeaders },
      env,
    );
    const body = (await response.json()) as { roster: { items: Array<Record<string, unknown>> } };
    expect(body.roster.items[0]).toMatchObject({
      phone: '13800000101',
      phoneMasked: '138****0101',
      documentNumber: '110101199001011234',
      age: 36,
      remark: '素食',
    });
    expect(String(body.roster.items[0].documentNumberMasked)).toContain('*');
  });

  it('answers 404 when the order is not visible', async () => {
    const { testApp, env } = setup(repositoryStub({ readRoster: vi.fn().mockResolvedValue(null) }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists',
      { headers: authHeaders },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Order not found',
    });
  });
});

describe('tourist write error mapping', () => {
  it('answers 409 when the document already exists in the order', async () => {
    const create = vi.fn().mockRejectedValue(new TouristDocumentConflictError());
    const { testApp, env } = setup(repositoryStub({ create }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '张一', personType: 'adult' }),
      },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'TOURIST_DOCUMENT_CONFLICT',
      message: 'The document number already exists in this order',
    });
    expect(create).toHaveBeenCalledWith('org-alpha', 'order-1', {
      name: '张一',
      personType: 'adult',
    });
  });

  it('rethrows any other create failure as 500', async () => {
    const create = vi.fn().mockRejectedValue(new Error('database on fire'));
    const { testApp, env } = setup(repositoryStub({ create }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '张一', personType: 'adult' }),
      },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('updates a tourist and returns the new shape', async () => {
    const update = vi.fn().mockResolvedValue(full);
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/tourist-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ age: 37 }) },
      env,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      tourist: { id: 'tourist-full', age: 36 },
    });
    expect(update).toHaveBeenCalledWith('org-alpha', 'order-1', 'tourist-1', { age: 37 });
  });

  it('answers 404 when the tourist to patch is gone', async () => {
    const update = vi.fn().mockResolvedValue(null);
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/tourist-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ age: 37 }) },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Tourist not found',
    });
  });

  it('answers 409 when the patch would duplicate a document', async () => {
    const update = vi.fn().mockRejectedValue(new TouristDocumentConflictError());
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/tourist-1',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify({ documentType: 'id_card', documentNumber: '110101199001011234' }),
      },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'TOURIST_DOCUMENT_CONFLICT' });
  });

  it('rethrows any other update failure as 500', async () => {
    const update = vi.fn().mockRejectedValue(new Error('database on fire'));
    const { testApp, env } = setup(repositoryStub({ update }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/tourist-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ age: 37 }) },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('deletes a tourist and echoes the id', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists/tourist-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ deletedTouristId: 'tourist-1' });
  });

  it('answers 404 when the tourist to delete is gone', async () => {
    const remove = vi.fn().mockResolvedValue(false);
    const { testApp, env } = setup(repositoryStub({ remove }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/tourist-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ message: 'Tourist not found' });
  });
});

describe('tourist import preview', () => {
  it('masks the preview rows and keeps only the filled columns', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import-preview',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          csv: csv(VALID_ROW, '李四,,,,儿童,,,'),
          mode: 'replace',
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      totalRows: number;
      validRows: number;
      rows: Array<Record<string, unknown>>;
    };
    expect(body.totalRows).toBe(2);
    expect(body.validRows).toBe(2);
    expect(body.rows[0]).toMatchObject({ line: 2, phoneMasked: '138****0101' });
    expect(body.rows[0]).not.toHaveProperty('phone');
    expect(body.rows[1]).toEqual({ line: 3, name: '李四', personType: 'child', gender: 'unknown' });
  });

  it('answers 404 when the order is not visible', async () => {
    const { testApp, env } = setup(repositoryStub({ readRoster: vi.fn().mockResolvedValue(null) }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import-preview',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'append' }),
      },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ message: 'Order not found' });
  });
});

describe('tourist import error mapping', () => {
  it('answers 400 with the per-line errors when the CSV has invalid rows', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv('张三,138,身份证,,少年,30,男,'), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      code: string;
      message: string;
      details?: { maxRows?: number; errors?: unknown[] };
    };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.message).toBe('The CSV file contains invalid rows');
    expect(body.details?.errors).toHaveLength(1);
    expect(typeof body.details?.maxRows).toBe('number');
  });

  it('answers 409 when the CSV repeats a document inside the order', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW, VALID_ROW), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'TOURIST_DOCUMENT_CONFLICT',
      message: 'The CSV file contains tourists already in the roster',
    });
  });

  it('answers 409 when an appended row clashes with an existing document', async () => {
    const listDocuments = vi.fn().mockResolvedValue([
      {
        name: '张一',
        documentType: 'id_card',
        normalizedDocumentNumber: '110101199001011234',
      },
    ]);
    const { testApp, env } = setup(repositoryStub({ listDocuments }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'append' }),
      },
      env,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { details?: { errors?: Array<{ message: string }> } };
    expect(body.details?.errors?.[0]?.message).toContain('张一');
  });

  it('surfaces the parser message when the CSV has only a header', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      code: string;
      message: string;
      details?: { errors?: Array<{ line: number; message: string }> };
    };
    expect(body.message).toBe('The CSV file contains invalid rows');
    expect(body.details?.errors).toEqual([{ line: 1, message: '文件里没有数据行，只有列头' }]);
  });

  it('maps an upstream 404 from the import RPC to 404', async () => {
    const importRows = vi.fn().mockRejectedValue(new RestRequestError(404, 'not found'));
    const { testApp, env } = setup(repositoryStub({ importRows }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ message: 'Order not found' });
  });

  it('maps an upstream 409 from the import RPC to a document conflict', async () => {
    const importRows = vi.fn().mockRejectedValue(new RestRequestError(409, 'conflict'));
    const { testApp, env } = setup(repositoryStub({ importRows }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'TOURIST_DOCUMENT_CONFLICT',
      message: 'The document number already exists in this order',
    });
  });

  it('rethrows any other import failure as 500', async () => {
    const importRows = vi.fn().mockRejectedValue(new RestRequestError(500, 'boom'));
    const { testApp, env } = setup(repositoryStub({ importRows }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('writes the roster and reports the counts', async () => {
    const importRows = vi.fn().mockResolvedValue({ inserted: 1, deleted: 4 });
    const { testApp, env } = setup(repositoryStub({ importRows }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ inserted: 1, deleted: 4 });
    expect(importRows).toHaveBeenCalledWith('org-alpha', 'order-1', 'replace', [
      {
        line: 2,
        name: '张三',
        phone: '13800000101',
        documentType: 'id_card',
        documentNumber: '110101199001011234',
        personType: 'adult',
        age: 30,
        gender: 'male',
      },
    ]);
  });
});
