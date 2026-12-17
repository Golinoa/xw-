import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type {
  GuideExpenseRecord,
  GuideRecord,
  GuideRepository,
  GuideScheduleRecord,
} from './guides-service';
import { GuideNameConflictError } from './guides-service';

/**
 * 路由层只测四件事：鉴权、入参校验、上游错误到 HTTP 状态码的映射、出站契约。
 *
 * 路径顺序是这里最值得盯的一处：`/api/guides/schedule` 与 `/api/guides/:guideId`
 * 同段数，Hono 按注册顺序匹配——顺序错了，排期请求会被当成 guideId='schedule'
 * 打到导游详情上，返回 404 或一条不存在的导游，而排期页面只会显示「本月没有团」。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['guide.read', 'guide.write', 'order.read', 'order.write'],
  dataScope: 'all',
};

/** 计调只读导游主数据，不能改，也不能审报账。 */
const operatorIdentity: AuthContext = {
  ...adminIdentity,
  role: 'operator',
  permissions: ['guide.read'],
  dataScope: 'own',
};

/** 财务读得到导游主数据、写不了，但能审报账（finance.approve）。 */
const financeIdentity: AuthContext = {
  ...adminIdentity,
  role: 'finance',
  permissions: ['guide.read', 'finance.approve'],
};

/** 销售没有任何 guide 权限：导游排期与报账对他完全不可见。 */
const outsiderIdentity: AuthContext = {
  ...adminIdentity,
  role: 'sales',
  permissions: ['order.read'],
};

function guide(overrides: Partial<GuideRecord> = {}): GuideRecord {
  return {
    id: 'guide-1',
    name: '李导',
    phone: '13800000101',
    languages: ['zh', 'en'],
    status: 'active',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function expense(overrides: Partial<GuideExpenseRecord> = {}): GuideExpenseRecord {
  return {
    id: 'exp-1',
    guideId: 'guide-1',
    guideName: '李导',
    kind: 'advance',
    amount: 1500,
    occurredOn: '2026-12-10',
    status: 'pending',
    createdAt: '2026-12-10T00:00:00Z',
    ...overrides,
  };
}

function scheduleItem(overrides: Partial<GuideScheduleRecord> = {}): GuideScheduleRecord {
  return {
    guideId: 'guide-1',
    guideName: '李导',
    orderId: 'order-1',
    orderNumber: 'SO-20261210-000001',
    customerName: '张三',
    personCount: 3,
    routeName: '三亚五日',
    departureDate: '2026-12-10',
    returnDate: '2026-12-14',
    status: 'active',
    ...overrides,
  };
}

function repositoryStub(overrides: Partial<GuideRepository> = {}): GuideRepository {
  return {
    list: vi.fn().mockResolvedValue({ items: [guide()], total: 1 }),
    create: vi.fn().mockResolvedValue(guide()),
    update: vi.fn().mockResolvedValue(guide()),
    softDelete: vi.fn().mockResolvedValue(true),
    findById: vi.fn().mockResolvedValue(guide()),
    listExpenses: vi.fn().mockResolvedValue({ items: [expense()], total: 1 }),
    createExpense: vi.fn().mockResolvedValue(expense()),
    decideExpense: vi
      .fn()
      .mockResolvedValue({ ok: true, expense: expense({ status: 'approved' }) }),
    schedule: vi.fn().mockResolvedValue([scheduleItem()]),
    ...overrides,
  };
}

function setup(repository: GuideRepository, identity: AuthContext = adminIdentity) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    GUIDE_REPOSITORY: repository,
  };

  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': 'org-alpha' };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

describe('GET /api/guides', () => {
  it('forwards the keyword, status and paging to the repository', async () => {
    const list = vi.fn().mockResolvedValue({ items: [guide()], total: 1 });
    const { testApp, env } = setup(repositoryStub({ list }));

    const response = await testApp.request(
      '/api/guides?keyword=%E6%9D%8E&status=active&page=2&pageSize=20&sort=name&order=asc',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith({
      organizationId: 'org-alpha',
      keyword: '李',
      status: 'active',
      page: 2,
      pageSize: 20,
      sort: 'name',
      order: 'asc',
    });
    const body = (await response.json()) as { items: unknown[]; total: number; page: number };
    expect(body).toMatchObject({ total: 1, page: 2, pageSize: 20 });
    expect(body.items).toHaveLength(1);
  });

  it('defaults to the first page and 15 rows', async () => {
    const list = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup(repositoryStub({ list }));

    const response = await testApp.request('/api/guides', { headers: authHeaders }, env);

    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 15, sort: 'createdAt', order: 'desc' }),
    );
  });

  it('rejects a status outside the enum and a pageSize outside the whitelist', async () => {
    const { testApp, env } = setup(repositoryStub());

    const badStatus = await testApp.request(
      '/api/guides?status=blocked',
      { headers: authHeaders },
      env,
    );
    const badSize = await testApp.request('/api/guides?pageSize=17', { headers: authHeaders }, env);

    expect(badStatus.status).toBe(400);
    expect(badSize.status).toBe(400);
    const body = (await badStatus.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('refuses a caller without guide.read', async () => {
    const { testApp, env } = setup(repositoryStub(), outsiderIdentity);

    const response = await testApp.request('/api/guides', { headers: authHeaders }, env);

    expect(response.status).toBe(403);
  });
});

describe('POST /api/guides', () => {
  it('creates a guide and returns 201', async () => {
    const create = vi.fn().mockResolvedValue(guide());
    const { testApp, env } = setup(repositoryStub({ create }));

    const response = await testApp.request(
      '/api/guides',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ name: '李导', phone: '13800000101', languages: ['zh'] }),
      },
      env,
    );

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledWith(
      'org-alpha',
      expect.objectContaining({ name: '李导', phone: '13800000101', languages: ['zh'] }),
    );
    const body = (await response.json()) as { guide: { id: string } };
    expect(body.guide.id).toBe('guide-1');
  });

  it('maps a name conflict to 409 GUIDE_NAME_CONFLICT', async () => {
    const create = vi.fn().mockRejectedValue(new GuideNameConflictError('李导'));
    const { testApp, env } = setup(repositoryStub({ create }));

    const response = await testApp.request(
      '/api/guides',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '李导' }) },
      env,
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('GUIDE_NAME_CONFLICT');
  });

  it('rejects an empty name and a writer without guide.write', async () => {
    const { testApp, env } = setup(repositoryStub());
    const reader = setup(repositoryStub(), operatorIdentity);

    const empty = await testApp.request(
      '/api/guides',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '   ' }) },
      env,
    );
    const forbidden = await reader.testApp.request(
      '/api/guides',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '李导' }) },
      reader.env,
    );

    expect(empty.status).toBe(400);
    expect(forbidden.status).toBe(403);
  });
});

describe('PATCH / DELETE /api/guides/:guideId', () => {
  it('updates the guide and returns the fresh row', async () => {
    const update = vi.fn().mockResolvedValue(guide({ status: 'inactive' }));
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/guides/guide-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ status: 'inactive' }) },
      env,
    );

    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith('org-alpha', 'guide-1', { status: 'inactive' });
    const body = (await response.json()) as { guide: { status: string } };
    expect(body.guide.status).toBe('inactive');
  });

  it('returns 404 when the guide is gone', async () => {
    const { testApp, env } = setup(repositoryStub({ update: vi.fn().mockResolvedValue(null) }));

    const response = await testApp.request(
      '/api/guides/guide-9',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '王导' }) },
      env,
    );

    expect(response.status).toBe(404);
  });

  it('rejects an empty patch body', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/guides/guide-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({}) },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('soft-deletes and echoes the deleted id', async () => {
    const softDelete = vi.fn().mockResolvedValue(true);
    const { testApp, env } = setup(repositoryStub({ softDelete }));

    const response = await testApp.request(
      '/api/guides/guide-1',
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(softDelete).toHaveBeenCalledWith('org-alpha', 'guide-1');
    const body = (await response.json()) as { deletedGuideId: string };
    expect(body.deletedGuideId).toBe('guide-1');
  });

  it('returns 404 when nothing was soft-deleted', async () => {
    const { testApp, env } = setup(
      repositoryStub({ softDelete: vi.fn().mockResolvedValue(false) }),
    );

    const response = await testApp.request(
      '/api/guides/guide-9',
      { method: 'DELETE', headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
  });
});

describe('GET /api/guides/schedule', () => {
  it('is matched before /api/guides/:guideId and returns the window', async () => {
    const findById = vi.fn().mockResolvedValue(guide());
    const schedule = vi
      .fn()
      .mockResolvedValue([
        scheduleItem(),
        scheduleItem({ guideId: undefined, guideName: undefined, orderId: 'order-2' }),
      ]);
    const { testApp, env } = setup(repositoryStub({ findById, schedule }));

    const response = await testApp.request(
      '/api/guides/schedule?from=2026-12-01&to=2026-12-31',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    // 排期被当成 guideId 的回归会在这里炸：findById 一次都不该被调用。
    expect(findById).not.toHaveBeenCalled();
    expect(schedule).toHaveBeenCalledWith('org-alpha', '2026-12-01', '2026-12-31');
    const body = (await response.json()) as {
      from: string;
      to: string;
      items: Array<{ orderId: string; guideId?: string }>;
    };
    expect(body).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
    expect(body.items).toHaveLength(2);
    expect(body.items[0]?.guideId).toBe('guide-1');
    expect(body.items[1]?.guideId).toBeUndefined();
  });

  it('requires both ends of the window', async () => {
    const { testApp, env } = setup(repositoryStub());

    const missing = await testApp.request(
      '/api/guides/schedule?from=2026-12-01',
      { headers: authHeaders },
      env,
    );
    // isoDateSchema 只校验 YYYY-MM-DD 的形状（月份越界由 Postgres 的 date 列兜住），
    // 所以这里用形状不合法的值，而不是 2026-13-01。
    const malformed = await testApp.request(
      '/api/guides/schedule?from=12%2F01%2F2026&to=2026-12-31',
      { headers: authHeaders },
      env,
    );

    expect(missing.status).toBe(400);
    expect(malformed.status).toBe(400);
  });
});

describe('guide expenses', () => {
  it('lists expenses for an existing guide with the range filters', async () => {
    const listExpenses = vi.fn().mockResolvedValue({ items: [expense()], total: 1 });
    const { testApp, env } = setup(repositoryStub({ listExpenses }));

    const response = await testApp.request(
      '/api/guides/guide-1/expenses?from=2026-12-01&to=2026-12-31&status=pending&kind=advance',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(listExpenses).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-alpha',
        guideId: 'guide-1',
        from: '2026-12-01',
        to: '2026-12-31',
        status: 'pending',
        kind: 'advance',
      }),
    );
  });

  it('returns 404 for a guide outside the organization instead of an empty page', async () => {
    const listExpenses = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup(
      repositoryStub({ findById: vi.fn().mockResolvedValue(null), listExpenses }),
    );

    const response = await testApp.request(
      '/api/guides/guide-9/expenses',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(404);
    expect(listExpenses).not.toHaveBeenCalled();
  });

  it('creates an expense with 201 and rejects a non-positive amount', async () => {
    const createExpense = vi.fn().mockResolvedValue(expense());
    const { testApp, env } = setup(repositoryStub({ createExpense }));

    const created = await testApp.request(
      '/api/guides/guide-1/expenses',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ kind: 'advance', amount: 1500, occurredOn: '2026-12-10' }),
      },
      env,
    );
    const rejected = await testApp.request(
      '/api/guides/guide-1/expenses',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ kind: 'advance', amount: 0, occurredOn: '2026-12-10' }),
      },
      env,
    );

    expect(created.status).toBe(201);
    expect(createExpense).toHaveBeenCalledWith(
      'org-alpha',
      'guide-1',
      expect.objectContaining({ kind: 'advance', amount: 1500, occurredOn: '2026-12-10' }),
    );
    expect(rejected.status).toBe(400);
  });

  it('lets finance decide with finance.approve even without guide.write', async () => {
    const decideExpense = vi
      .fn()
      .mockResolvedValue({ ok: true, expense: expense({ status: 'approved' }) });
    const { testApp, env } = setup(repositoryStub({ decideExpense }), financeIdentity);

    const response = await testApp.request(
      '/api/guides/expenses/exp-1/decide',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ decision: 'approve', reason: '凭证齐全' }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(decideExpense).toHaveBeenCalledWith('org-alpha', 'exp-1', 'approve', '凭证齐全');
    const body = (await response.json()) as { expense: { status: string } };
    expect(body.expense.status).toBe('approved');
  });

  it('refuses a reader who can neither write nor approve', async () => {
    const decideExpense = vi.fn();
    const { testApp, env } = setup(repositoryStub({ decideExpense }), operatorIdentity);

    const response = await testApp.request(
      '/api/guides/expenses/exp-1/decide',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'approve' }) },
      env,
    );

    expect(response.status).toBe(403);
    expect(decideExpense).not.toHaveBeenCalled();
  });

  it('maps upstream NOT_FOUND and STATE_CONFLICT to 404 and 409', async () => {
    const missing = setup(
      repositoryStub({
        decideExpense: vi.fn().mockResolvedValue({ ok: false, errorCode: 'NOT_FOUND' }),
      }),
    );
    const decided = setup(
      repositoryStub({
        decideExpense: vi.fn().mockResolvedValue({ ok: false, errorCode: 'STATE_CONFLICT' }),
      }),
    );

    const notFound = await missing.testApp.request(
      '/api/guides/expenses/exp-9/decide',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'reject' }) },
      missing.env,
    );
    const conflict = await decided.testApp.request(
      '/api/guides/expenses/exp-1/decide',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'reject' }) },
      decided.env,
    );

    expect(notFound.status).toBe(404);
    expect(conflict.status).toBe(409);
    const body = (await conflict.json()) as { code: string };
    expect(body.code).toBe('GUIDE_EXPENSE_STATE_CONFLICT');
  });

  it('rejects a decision value outside approve/reject', async () => {
    const { testApp, env } = setup(repositoryStub());

    const response = await testApp.request(
      '/api/guides/expenses/exp-1/decide',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'cancel' }) },
      env,
    );

    expect(response.status).toBe(400);
  });

  it('maps any other upstream refusal to 400 VALIDATION_ERROR', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        decideExpense: vi.fn().mockResolvedValue({ ok: false, errorCode: 'INSUFFICIENT_BALANCE' }),
      }),
    );

    const response = await testApp.request(
      '/api/guides/expenses/exp-1/decide',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ decision: 'approve' }) },
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The decision was rejected',
    });
  });

  it('returns 404 when the expense insert finds no guide row', async () => {
    const { testApp, env } = setup(
      repositoryStub({ createExpense: vi.fn().mockResolvedValue(null) }),
    );

    const response = await testApp.request(
      '/api/guides/guide-9/expenses',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ kind: 'advance', amount: 100, occurredOn: '2026-12-10' }),
      },
      env,
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND', message: 'Guide not found' });
  });
});

describe('guide route error passthrough', () => {
  it('lets an unexpected create failure reach the 500 handler instead of mapping it to 409', async () => {
    const create = vi.fn().mockRejectedValue(new Error('connection reset'));
    const { testApp, env } = setup(repositoryStub({ create }));

    const response = await testApp.request(
      '/api/guides',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name: '李导' }) },
      env,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('lets an unexpected update failure reach the 500 handler instead of mapping it to 409', async () => {
    const update = vi.fn().mockRejectedValue(new Error('connection reset'));
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/guides/guide-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '李导' }) },
      env,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('maps a name conflict raised by the update to 409', async () => {
    const update = vi.fn().mockRejectedValue(new GuideNameConflictError('李导'));
    const { testApp, env } = setup(repositoryStub({ update }));

    const response = await testApp.request(
      '/api/guides/guide-1',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify({ name: '李导' }) },
      env,
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'GUIDE_NAME_CONFLICT',
      message: 'A guide with the same name already exists',
    });
  });
});

describe('guide list shapes that omit optional filters and fields', () => {
  it('does not pass empty filters down to the expense query', async () => {
    const listExpenses = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const { testApp, env } = setup(repositoryStub({ listExpenses }));

    const response = await testApp.request(
      '/api/guides/guide-1/expenses',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [], page: 1, pageSize: 15, total: 0 });
    expect(listExpenses).toHaveBeenCalledWith({
      guideId: 'guide-1',
      order: 'desc',
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'occurredOn',
    });
  });

  it('omits the guide name and return date when the schedule row has neither', async () => {
    const { testApp, env } = setup(
      repositoryStub({
        schedule: vi
          .fn()
          .mockResolvedValue([
            scheduleItem({ guideName: undefined, returnDate: undefined, routeName: undefined }),
          ]),
      }),
    );

    const response = await testApp.request(
      '/api/guides/schedule?from=2026-12-01&to=2026-12-31',
      { headers: authHeaders },
      env,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).not.toHaveProperty('guideName');
    expect(body.items[0]).not.toHaveProperty('returnDate');
    expect(body.items[0]).not.toHaveProperty('routeName');
    expect(body.items[0]).toMatchObject({ orderNumber: 'SO-20261210-000001' });
  });
});
