import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import { approvalFlowRepository } from './approval-service';

const ORG = 'a0000000-0000-4000-8000-000000000001';

const environment: ApiEnvironment['Bindings'] = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
};

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('approval flow repository', () => {
  it('takes the single row when the RPC answers with a one-element array', async () => {
    const stored = {
      steps: [{ step: 1, permission: 'finance.approve' }],
      allowSelfApproval: true,
      allowAdminSelfApproval: false,
      allowWithdraw: false,
      streams: {
        receipt: {
          steps: [{ step: 1, permission: 'finance.approve' }],
          executor: { enabled: true, role: 'finance' },
        },
        payment: {
          steps: [{ step: 1, permission: 'finance.approve' }],
          executor: { enabled: false, role: null },
        },
      },
    };
    const fetcher = vi.fn().mockResolvedValueOnce(json([stored]));
    vi.stubGlobal('fetch', fetcher);

    const result = await approvalFlowRepository(environment, 'jwt').get(ORG);

    expect(result).toEqual(stored);
    // streams 已经在库里时必须原样返回：用顶层 steps 重新补齐会把执行人开关重置掉。
    expect(result.streams?.receipt.executor.enabled).toBe(true);

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('https://fixture.supabase.co/rest/v1/rpc/effective_approval_flow');
    expect(init.method).toBe('POST');
    const headers = new Headers(init.headers);
    expect(headers.get('X-Organization-ID')).toBe(ORG);
    expect(JSON.parse(String(init.body))).toEqual({ target_organization_id: ORG });
  });

  it('falls back to the database default flow when the RPC answers null', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(null));
    vi.stubGlobal('fetch', fetcher);

    const result = await approvalFlowRepository(environment, 'jwt').get(ORG);

    // 与 public.default_approval_flow() 一致：财务审批 → 管理员终审，两条流各一套。
    expect(result.steps).toEqual([
      { step: 1, permission: 'finance.approve' },
      { step: 2, permission: 'settings.manage' },
    ]);
    expect(result.allowSelfApproval).toBe(false);
    expect(result.allowAdminSelfApproval).toBe(true);
    expect(result.allowWithdraw).toBe(true);
    expect(result.streams?.receipt.steps).toEqual(result.steps);
    expect(result.streams?.payment.steps).toEqual(result.steps);
    expect(result.streams?.receipt.executor).toEqual({ enabled: false, role: null });
  });

  it('defaults allowAdminSelfApproval to true when the stored RPC payload is older', async () => {
    const legacy = {
      steps: [{ step: 1, permission: 'finance.approve' }],
      allowSelfApproval: false,
      allowWithdraw: true,
    };
    const fetcher = vi.fn().mockResolvedValueOnce(json(legacy));
    vi.stubGlobal('fetch', fetcher);

    const result = await approvalFlowRepository(environment, 'jwt').get(ORG);

    expect(result.allowAdminSelfApproval).toBe(true);
  });

  it('writes through set_approval_flow so the RPC keeps validating the chain', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetcher);

    const flow = {
      steps: [{ step: 1, permission: 'settings.manage' as const }],
      allowSelfApproval: true,
      allowAdminSelfApproval: false,
      allowWithdraw: false,
      streams: {
        receipt: {
          steps: [{ step: 1, permission: 'settings.manage' as const }],
          executor: { enabled: true, role: 'admin' as const },
        },
        payment: {
          steps: [{ step: 1, permission: 'settings.manage' as const }],
          executor: { enabled: false, role: null },
        },
      },
    };

    await approvalFlowRepository(environment, 'jwt').save(ORG, flow);

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('https://fixture.supabase.co/rest/v1/rpc/set_approval_flow');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      requested_steps: flow.steps,
      requested_allow_self_approval: true,
      requested_allow_withdraw: false,
      requested_allow_admin_self_approval: false,
      requested_streams: flow.streams,
    });
  });
});
