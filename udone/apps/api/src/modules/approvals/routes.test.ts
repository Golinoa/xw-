import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalFlow, AuthContext } from '@erp/contracts';
import { app } from '../../index';
import type { ApiEnvironment } from '../../middleware/auth';
import type { ApprovalFlowRepository } from './approval-service';
import { approvalFlowRepository } from './approval-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const USER = 'a1000000-0000-4000-8000-000000000001';

const admin: AuthContext = {
  userId: USER,
  organizationId: ORG,
  role: 'admin',
  sessionId: 'session-1',
  permissions: ['settings.manage'],
  dataScope: 'all',
};

const operator: AuthContext = {
  ...admin,
  userId: 'a1000000-0000-4000-8000-000000000002',
  role: 'operator',
  permissions: ['order.read'],
};

function flow(overrides: Partial<ApprovalFlow> = {}): ApprovalFlow {
  return {
    steps: [
      { step: 1, permission: 'finance.approve' },
      { step: 2, permission: 'settings.manage' },
    ],
    allowSelfApproval: false,
    allowAdminSelfApproval: true,
    allowWithdraw: true,
    ...overrides,
  };
}

function repositoryStub(overrides: Partial<ApprovalFlowRepository> = {}): ApprovalFlowRepository {
  return {
    get: vi.fn().mockResolvedValue(flow()),
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function setup(repository: ApprovalFlowRepository, identity: AuthContext = admin) {
  const testApp = new Hono<ApiEnvironment>();
  testApp.route('/', app);
  const env: ApiEnvironment['Bindings'] = {
    AUTH_VERIFIER: {
      verify: vi.fn().mockResolvedValue(identity),
      hasPermission: vi.fn(async (context, permission) => context.permissions.includes(permission)),
    },
    APPROVAL_FLOW_REPOSITORY: repository,
  };
  return { testApp, env };
}

const authHeaders = { Authorization: 'Bearer valid-token', 'X-Organization-ID': ORG };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('approval flow routes', () => {
  it('returns the effective flow to any member', async () => {
    const { testApp, env } = setup(repositoryStub(), operator);
    const response = await testApp.request('/api/approvals/flow', { headers: authHeaders }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      steps: [
        { step: 1, permission: 'finance.approve' },
        { step: 2, permission: 'settings.manage' },
      ],
      allowSelfApproval: false,
    });
  });

  it('saves then re-reads, so the response is the stored flow', async () => {
    const repository = repositoryStub({
      get: vi.fn().mockResolvedValue(flow({ allowWithdraw: false })),
    });
    const { testApp, env } = setup(repository);
    const response = await testApp.request(
      '/api/approvals/flow',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify(flow({ allowWithdraw: false })),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ allowWithdraw: false });
    expect(repository.save).toHaveBeenCalledOnce();
    expect(repository.get).toHaveBeenCalled();
  });

  it('rejects a member without settings.manage', async () => {
    const { testApp, env } = setup(repositoryStub(), operator);
    const response = await testApp.request(
      '/api/approvals/flow',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(flow()) },
      env,
    );
    expect(response.status).toBe(403);
  });

  it('rejects steps that are not numbered from 1', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/approvals/flow',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify(
          flow({
            steps: [
              { step: 1, permission: 'finance.approve' },
              { step: 3, permission: 'settings.manage' },
            ],
          }),
        ),
      },
      env,
    );
    // 级次断号会让 decide_finance_application 在第 2 级找不到人，必须当场拒。
    expect(response.status).toBe(400);
  });

  it('rejects an unknown step permission', async () => {
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/approvals/flow',
      {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify(flow({ steps: [{ step: 1, permission: 'order.write' as never }] })),
      },
      env,
    );
    expect(response.status).toBe(400);
  });

  function dualFlow(
    receiptSteps: ApprovalFlow['steps'] = [
      { step: 1, permission: 'finance.approve', role: 'finance', userId: null },
    ],
    paymentSteps: ApprovalFlow['steps'] = [
      { step: 1, permission: 'finance.approve', role: 'finance', userId: null },
      { step: 2, permission: 'settings.manage', role: 'admin', userId: USER },
    ],
  ): ApprovalFlow {
    return {
      steps: receiptSteps.map(({ step, permission }) => ({ step, permission })),
      allowSelfApproval: false,
      allowAdminSelfApproval: true,
      allowWithdraw: true,
      streams: {
        receipt: { steps: receiptSteps, executor: { enabled: false, role: null } },
        payment: { steps: paymentSteps, executor: { enabled: false, role: null } },
      },
    };
  }

  function restStub(options: { flow?: unknown; saveStatus?: number } = {}) {
    const calls: Array<{ path: string; body: unknown }> = [];
    const store = { current: options.flow };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (url.includes('/rest/v1/rpc/effective_approval_flow')) {
        calls.push({ path: 'get', body });
        return jsonResponse(store.current ?? dualFlow());
      }
      if (url.includes('/rest/v1/rpc/set_approval_flow')) {
        calls.push({ path: 'save', body });
        if (options.saveStatus && options.saveStatus !== 200) {
          return jsonResponse({ message: 'failed' }, options.saveStatus);
        }
        store.current = {
          steps: body.requested_steps,
          allowSelfApproval: body.requested_allow_self_approval,
          allowAdminSelfApproval: body.requested_allow_admin_self_approval,
          allowWithdraw: body.requested_allow_withdraw,
          streams: body.requested_streams,
        };
        return jsonResponse(true);
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);
    return { fetcher, calls, store };
  }

  it('fills both streams when the RPC returns a legacy flow without streams', async () => {
    const legacy = {
      steps: [
        { step: 1, permission: 'finance.approve' },
        { step: 2, permission: 'settings.manage' },
      ],
      allowSelfApproval: false,
      allowWithdraw: true,
    };
    const { fetcher } = restStub({ flow: legacy });
    const repository = approvalFlowRepository(
      { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'fixture-key' },
      'caller-token',
    );
    const result = await repository.get(ORG);
    expect(result.streams?.receipt.steps).toEqual(legacy.steps);
    expect(result.streams?.payment.steps).toEqual(legacy.steps);
    expect(result.streams?.receipt.executor).toEqual({ enabled: false, role: null });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('keeps receipt and payment steps independent through a dual-stream save and re-read', async () => {
    const dual = dualFlow();
    const repository = repositoryStub({ get: vi.fn().mockResolvedValue(dual) });
    const { testApp, env } = setup(repository);
    const response = await testApp.request(
      '/api/approvals/flow',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(dual) },
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ApprovalFlow;
    expect(body.streams?.receipt.steps).toHaveLength(1);
    expect(body.streams?.payment.steps).toHaveLength(2);
    expect(body.streams?.payment.steps[1]).toMatchObject({ step: 2, role: 'admin', userId: USER });
    expect(repository.save).toHaveBeenCalledWith(ORG, dual);
  });

  it('persists executor switch and role for each stream', async () => {
    const dual = dualFlow();
    dual.streams!.receipt.executor = { enabled: true, role: 'finance' };
    dual.streams!.payment.executor = { enabled: false, role: 'admin' };
    const { calls } = restStub();
    const repository = approvalFlowRepository(
      { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'fixture-key' },
      'caller-token',
    );
    await repository.save(ORG, dual);
    expect(calls[0]?.body).toMatchObject({
      requested_streams: {
        receipt: { executor: { enabled: true, role: 'finance' } },
        payment: { executor: { enabled: false, role: 'admin' } },
      },
    });
  });

  it('persists allowAdminSelfApproval through set_approval_flow and re-reads it', async () => {
    const { calls, store } = restStub();
    const repository = approvalFlowRepository(
      { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'fixture-key' },
      'caller-token',
    );
    const dual = dualFlow();
    dual.allowAdminSelfApproval = false;
    await repository.save(ORG, dual);
    expect(calls[0]?.body).toMatchObject({ requested_allow_admin_self_approval: false });
    expect(store.current).toMatchObject({ allowAdminSelfApproval: false });
  });

  it('parses the RPC result through approvalFlowSchema on get', async () => {
    restStub({
      flow: {
        steps: [{ step: 1, permission: 'not-a-permission' }],
        allowSelfApproval: false,
        allowWithdraw: true,
      },
    });
    const repository = approvalFlowRepository(
      { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'fixture-key' },
      'caller-token',
    );
    await expect(repository.get(ORG)).rejects.toThrow();
  });

  it('accepts a valid dual-stream PATCH with roles and named approvers', async () => {
    const dual = dualFlow();
    const repository = repositoryStub({ get: vi.fn().mockResolvedValue(dual) });
    const { testApp, env } = setup(repository);
    const response = await testApp.request(
      '/api/approvals/flow',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(dual) },
      env,
    );
    expect(response.status).toBe(200);
    expect(repository.save).toHaveBeenCalledOnce();
  });

  it('rejects top-level steps that diverge from receipt steps', async () => {
    const dual = dualFlow();
    dual.steps = [{ step: 1, permission: 'settings.manage' }];
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/approvals/flow',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(dual) },
      env,
    );
    expect(response.status).toBe(400);
  });

  it('rejects a step whose role does not match its permission', async () => {
    const dual = dualFlow();
    dual.streams!.receipt.steps = [{ step: 1, permission: 'settings.manage', role: 'finance' }];
    const { testApp, env } = setup(repositoryStub());
    const response = await testApp.request(
      '/api/approvals/flow',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(dual) },
      env,
    );
    expect(response.status).toBe(400);
  });

  it('returns a legacy flow without streams through the registered GET route', async () => {
    const legacy = flow();
    const { testApp, env } = setup(
      repositoryStub({ get: vi.fn().mockResolvedValue(legacy) }),
      operator,
    );
    const response = await testApp.request('/api/approvals/flow', { headers: authHeaders }, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(legacy);
  });

  it('strips fields outside the registered response schema for dual-stream PATCH', async () => {
    const stored = { ...dualFlow(), unexpected: true };
    const { testApp, env } = setup(repositoryStub({ get: vi.fn().mockResolvedValue(stored) }));
    const response = await testApp.request(
      '/api/approvals/flow',
      { method: 'PATCH', headers: jsonHeaders, body: JSON.stringify(dualFlow()) },
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty('unexpected');
  });
});
