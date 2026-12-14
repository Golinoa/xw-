import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../middleware/auth';
import { auditRepository } from '../audit/audit-service';
import { leadRepository } from './lead-service';

/**
 * 回归：负责人/操作人姓名此前恒显示 userId 前 8 位。
 * 原因是查 `profiles?organization_id=...`，而 profiles 没有 organization_id 列，
 * 42703 被 .catch(() => []) 吞掉。现在两处都必须走只读 RPC。
 */

const ORG = 'org-alpha';
const OWNER = '11111111-1111-4111-8111-111111111111';

const env = () =>
  ({
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'test-key',
  }) as unknown as ApiEnvironment['Bindings'];

const leadRow = {
  id: '22222222-2222-4222-8222-222222222222',
  name: '测试线索',
  phone: '13800000000',
  wechat: null,
  email: null,
  source: 'website',
  destination: '云南',
  departure_city: '深圳',
  trip_type: 'leisure',
  intent_level: 'warm',
  expected_date: null,
  budget_min: 0,
  budget_max: 0,
  adult_count: 1,
  child_count: 0,
  remark: null,
  stage: 'new',
  owner_id: OWNER,
  next_follow_up_at: null,
  last_follow_up_at: null,
  converted_customer_id: null,
  converted_order_id: null,
  version: 1,
  created_at: '2026-12-03T00:00:00.000Z',
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('lead owner names', () => {
  it('reads names from the member RPC instead of the non-existent profiles column', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('/rest/v1/leads?')) return json([leadRow]);
        if (url.includes('/rest/v1/rpc/list_member_display_names')) {
          return json([{ user_id: OWNER, display_name: '张三' }]);
        }
        throw new Error(`unexpected request: ${url}`);
      }),
    );

    const result = await leadRepository(env(), 'token').list(
      { inPool: false, page: 1, pageSize: 20, sort: 'createdAt', order: 'desc' } as never,
      ORG,
    );

    expect(result.items[0]?.ownerName).toBe('张三');
    expect(calls.some((url) => url.includes('rpc/list_member_display_names'))).toBe(true);
    expect(calls.some((url) => url.includes('profiles?organization_id'))).toBe(false);
  });

  it('公海线索的原负责人也换成名字（否则这一列只能显示 uuid 或「—」）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/rest/v1/leads?')) {
          return json([{ ...leadRow, owner_id: null, previous_owner_id: OWNER }]);
        }
        if (url.includes('/rest/v1/rpc/list_member_display_names')) {
          return json([{ user_id: OWNER, display_name: '张三' }]);
        }
        throw new Error(`unexpected request: ${url}`);
      }),
    );

    const result = await leadRepository(env(), 'token').list(
      { inPool: true, page: 1, pageSize: 20, sort: 'createdAt', order: 'desc' } as never,
      ORG,
    );

    expect(result.items[0]?.previousOwnerId).toBe(OWNER);
    expect(result.items[0]?.previousOwnerName).toBe('张三');
    expect(result.items[0]?.ownerName).toBeNull();
  });
});

describe('audit actor names', () => {
  it('reads names from the member RPC instead of the non-existent profiles column', async () => {
    const calls: string[] = [];
    const actorId = '33333333-3333-4333-8333-333333333333';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('/rest/v1/audit_events?')) {
          return json([
            {
              id: '44444444-4444-4444-8444-444444444444',
              actor_id: actorId,
              action: 'order.create',
              entity_type: 'orders',
              entity_id: null,
              request_id: null,
              metadata: {},
              ip_summary: null,
              device_summary: null,
              created_at: '2026-12-03T00:00:00.000Z',
            },
          ]);
        }
        if (url.includes('/rest/v1/rpc/list_member_display_names')) {
          return json([{ user_id: actorId, display_name: '李四' }]);
        }
        throw new Error(`unexpected request: ${url}`);
      }),
    );

    const result = await auditRepository(env(), 'token').list(
      { page: 1, pageSize: 20, sort: 'createdAt', order: 'desc' } as never,
      ORG,
    );

    expect(result.items[0]?.actorName).toBe('李四');
    expect(calls.some((url) => url.includes('rpc/list_member_display_names'))).toBe(true);
    expect(calls.some((url) => url.includes('profiles?organization_id'))).toBe(false);
  });
});
