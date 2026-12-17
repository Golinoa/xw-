import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../middleware/auth';
import { leadSettingsRepository } from './lead-settings-service';

/**
 * 形状收敛的边界：这两种形状在真实环境里都会出现 ——
 * PostgREST 的 RPC 返回单个 jsonb 时给的是对象，但某些调用路径（例如
 * 把 RPC 当表读、或函数返回 setof jsonb）会给单元素数组；而字段类型
 * 全部由数据库默认值决定，运维直接改库就会把数字改成字符串。
 * 两条都必须收敛成契约里的数字，不能把字符串漏到前端去算。
 */

const ORG = 'org-alpha';

const env = () =>
  ({
    SUPABASE_URL: 'https://demo.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'test-key',
  }) as unknown as ApiEnvironment['Bindings'];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(payload: unknown) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: String(init?.method ?? 'GET'),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return json(payload);
    }),
  );
  return calls;
}

describe('leadSettingsRepository 形状收敛', () => {
  it('RPC 返回单元素数组时取第 0 行，不把数组当成对象字段读', async () => {
    const calls = stubFetch([
      {
        assignLimit: 25,
        autoRecycleDays: 3,
        recycleRule: 'manual',
        allowDuplicatePhone: true,
        updatedAt: '2026-02-01T00:00:00+00:00',
        updatedByName: '李四',
      },
    ]);

    const settings = await leadSettingsRepository(env(), 'token').get(ORG);

    expect(settings).toEqual({
      assignLimit: 25,
      autoRecycleDays: 3,
      recycleRule: 'manual',
      allowDuplicatePhone: true,
      updatedAt: '2026-02-01T00:00:00+00:00',
      updatedByName: '李四',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://demo.supabase.co/rest/v1/rpc/get_lead_settings');
    expect(calls[0]!.method).toBe('POST');
  });

  it('字符串/空值字段逐项回落到默认值，不把 "99" 或 null 漏给前端', async () => {
    stubFetch({
      assignLimit: '99',
      autoRecycleDays: null,
      recycleRule: 'weekly',
      allowDuplicatePhone: 'yes',
      updatedAt: 42,
      updatedByName: { name: '李四' },
    });

    const settings = await leadSettingsRepository(env(), 'token').get(ORG);

    expect(settings).toEqual({
      assignLimit: 20,
      autoRecycleDays: 7,
      recycleRule: 'auto',
      allowDuplicatePhone: false,
      updatedAt: null,
      updatedByName: null,
    });
  });

  it('jsonb 是标量（不是对象）时整体回落默认值', async () => {
    stubFetch('not-an-object');

    const settings = await leadSettingsRepository(env(), 'token').get(ORG);

    expect(settings).toEqual({
      assignLimit: 20,
      autoRecycleDays: 7,
      recycleRule: 'auto',
      allowDuplicatePhone: false,
      updatedAt: null,
      updatedByName: null,
    });
  });

  it('update 的返回同样收敛：数组形状取第 0 行', async () => {
    const calls = stubFetch([
      {
        assignLimit: 6,
        autoRecycleDays: 2,
        recycleRule: 'auto',
        allowDuplicatePhone: false,
        updatedAt: null,
        updatedByName: null,
      },
    ]);

    const settings = await leadSettingsRepository(env(), 'token').update(
      { assignLimit: 6, autoRecycleDays: 2, recycleRule: 'auto', allowDuplicatePhone: false },
      ORG,
    );

    expect(settings.assignLimit).toBe(6);
    expect(settings.autoRecycleDays).toBe(2);
    expect(calls[0]!.url).toBe('https://demo.supabase.co/rest/v1/rpc/update_lead_settings');
    expect(calls[0]!.body).toEqual({
      requested_assign_limit: 6,
      requested_auto_recycle_days: 2,
      requested_recycle_rule: 'auto',
      requested_allow_duplicate_phone: false,
    });
  });
});
