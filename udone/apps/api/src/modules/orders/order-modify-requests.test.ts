import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext, Permission } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { OrderModifyRequestRecord, OrderModifyRepository } from './order-modify-service';

/**
 * 封团后修改申请的路由（客户确认稿 订单管理 第 101 行）。
 *
 * 三个端点：提交（order.write）、列表（order.read）、审批（settings.manage）。
 * 契约测试覆盖门禁要求每条契约端点都有断言，这里点出三条路径。
 */

const adminIdentity: AuthContext = {
  userId: 'user-owner',
  organizationId: 'org-alpha',
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['order.read', 'order.write', 'settings.manage'],
  dataScope: 'all',
};

const salesIdentity: AuthContext = {
  ...adminIdentity,
  role: 'sales',
  permissions: ['order.read', 'order.write'],
};

const authHeaders = {
  Authorization: 'Bearer valid-token',
  'X-Organization-ID': 'org-alpha',
};

const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

function record(overrides: Partial<OrderModifyRequestRecord> = {}): OrderModifyRequestRecord {
  return {
    id: 'req-1',
    orderId: 'order-1',
    reason: '客户换酒店',
    status: 'pending',
    requestedBy: 'user-owner',
    requestedAt: '2026-12-18T00:00:00Z',
    ...overrides,
  };
}

function repositoryStub(overrides: Partial<OrderModifyRepository> = {}): OrderModifyRepository {
  return {
    request: vi.fn().mockResolvedValue(record()),
    list: vi.fn().mockResolvedValue([record()]),
    decide: vi.fn().mockResolvedValue(record({ status: 'approved' })),
    ...overrides,
  };
}

function environment(identity: AuthContext, repository: OrderModifyRepository) {
  return {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context: AuthContext, permission: Permission) =>
        context.permissions.includes(permission),
      ),
    },
    ORDER_MODIFY_REPOSITORY: repository,
  } as unknown as ApiEnvironment['Bindings'];
}

const testApp = new Hono<ApiEnvironment>();
testApp.route('/', app);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/orders/:orderId/modify-requests', () => {
  it('销售提交封团后修改申请', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/orders/order-1/modify-requests',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ orderId: 'order-1', reason: '客户换酒店' }),
      },
      environment(salesIdentity, repository),
    );

    expect(response.status).toBe(201);
    expect(repository.request).toHaveBeenCalledWith('org-alpha', 'order-1', '客户换酒店');
  });

  it('没有 order.write 时返回 403', async () => {
    const repository = repositoryStub();
    const readOnly: AuthContext = { ...salesIdentity, permissions: ['order.read'] };
    const response = await testApp.request(
      '/api/orders/order-1/modify-requests',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ orderId: 'order-1', reason: 'x' }),
      },
      environment(readOnly, repository),
    );

    expect(response.status).toBe(403);
    expect(repository.request).not.toHaveBeenCalled();
  });
});

describe('GET /api/orders/:orderId/modify-requests', () => {
  it('列出该订单的修改申请', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/orders/order-1/modify-requests',
      { headers: authHeaders },
      environment(salesIdentity, repository),
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: OrderModifyRequestRecord[] };
    expect(body.items).toHaveLength(1);
    expect(repository.list).toHaveBeenCalledWith('org-alpha', 'order-1');
  });
});

describe('POST /api/orders/:orderId/modify-requests/:requestId/decide', () => {
  it('老板（settings.manage）批准申请', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/orders/order-1/modify-requests/req-1/decide',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ decision: 'approve' }),
      },
      environment(adminIdentity, repository),
    );

    expect(response.status).toBe(200);
    expect(repository.decide).toHaveBeenCalledWith('org-alpha', 'req-1', 'approve');
  });

  it('销售（没有 settings.manage）不能审批 → 403', async () => {
    const repository = repositoryStub();
    const response = await testApp.request(
      '/api/orders/order-1/modify-requests/req-1/decide',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ decision: 'approve' }),
      },
      environment(salesIdentity, repository),
    );

    expect(response.status).toBe(403);
    expect(repository.decide).not.toHaveBeenCalled();
  });
});
