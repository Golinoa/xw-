import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { TouristRepository } from './tourist-service';

/**
 * 导入的两份错误清单都要按行号排好：格式错误与重复可能交错出现，
 * 用户从上往下改的时候不能被顺序穿过（路由里两处 sort 的比较器）。
 */

const identity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write'],
  dataScope: 'all',
};

const HEADER = '姓名,手机,证件类型,证件号,成人/儿童,年龄,性别,备注';
const csv = (...rows: string[]) => [HEADER, ...rows].join('\r\n') + '\r\n';
const VALID_ROW = '张三,13800000101,身份证,110101199001011234,成人,30,男,';

function repositoryStub(overrides: Partial<TouristRepository> = {}): TouristRepository {
  return {
    readRoster: vi.fn().mockResolvedValue({
      items: [
        {
          id: 'tourist-1',
          name: '张一',
          personType: 'adult',
          gender: 'male',
          createdAt: '2026-11-16T00:00:00Z',
          updatedAt: '2026-11-16T00:00:00Z',
        },
      ],
      declared: { adultCount: 1, childCount: 0 },
    }),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    listDocuments: vi.fn().mockResolvedValue([]),
    importRows: vi.fn().mockResolvedValue({ inserted: 0, deleted: 0 }),
    ...overrides,
  };
}

function setup(repository: TouristRepository) {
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

const headers = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
  'Content-Type': 'application/json',
};

describe('tourist import guards', () => {
  it('answers 404 when the order disappears before the import runs', async () => {
    const { testApp, env } = setup(repositoryStub({ readRoster: vi.fn().mockResolvedValue(null) }));
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ csv: csv(VALID_ROW), mode: 'replace' }),
      },
      env,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Order not found',
    });
  });

  it('keeps the remark of a preview row', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import-preview',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          csv: csv('张三,13800000101,身份证,110101199001011234,成人,30,男,素食'),
          mode: 'replace',
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { rows: Array<Record<string, unknown>> };
    expect(body.rows[0]).toMatchObject({
      line: 2,
      name: '张三',
      phoneMasked: '138****0101',
      documentType: 'id_card',
      personType: 'adult',
      age: 30,
      gender: 'male',
      remark: '素食',
    });
  });
});

describe('tourist import error ordering', () => {
  it('lists batch duplicates by line even when they arrive out of order', async () => {
    const { testApp, env } = setup(repositoryStub());
    const first = '甲,13800000101,身份证,110101199001011111,成人,30,男,';
    const second = '乙,13800000102,身份证,110101199001012222,成人,31,男,';
    const response = await testApp.request(
      '/api/orders/order-1/tourists/import',
      {
        method: 'POST',
        headers,
        // 第 2 行与第 4 行是同一证件 A，第 3 行与第 5 行是同一证件 B：
        // 两份重复交替出现，排序必须把 2、3、4、5 顺序排出来。
        body: JSON.stringify({
          csv: csv(first, second, first, second),
          mode: 'replace',
        }),
      },
      env,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { details?: { errors?: Array<{ line: number }> } };
    expect(body.details?.errors?.map((error) => error.line)).toEqual([4, 5]);
  });

  it('sorts format errors together with duplicates of existing tourists', async () => {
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
        headers,
        // 第 2 行格式错（成人/儿童写成「少年」），第 3 行与名单已有的张一重号。
        body: JSON.stringify({
          csv: csv('李四,13800000103,身份证,,少年,30,男,', VALID_ROW),
          mode: 'append',
        }),
      },
      env,
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      details?: { errors?: Array<{ line: number; message: string }> };
    };
    expect(body.details?.errors?.map((error) => error.line)).toEqual([2, 3]);
    expect(body.details?.errors?.[1]?.message).toContain('张一');
  });
});
