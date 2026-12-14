import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../middleware/auth';
import { leadSettingsRepository } from './lead-settings-service';

/**
 * 线索设置仓储：数据库 RPC 返回单个 jsonb 对象（不是数组），
 * 这里盯住「形状收敛」与「请求体键名」，因为键名一旦写错，
 * 迁移里的参数校验会以 400 回来，前端只会看到「保存失败」。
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
  const bodies: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return json(payload);
    }),
  );
  return bodies;
}

describe('leadSettingsRepository', () => {
  it('把 get_lead_settings 的 jsonb 收敛成契约字段', async () => {
    stubFetch({
      assignLimit: 30,
      autoRecycleDays: 14,
      recycleRule: 'manual',
      allowDuplicatePhone: true,
      updatedAt: '2026-12-16T03:00:00+00:00',
      updatedByName: '马总',
    });

    const settings = await leadSettingsRepository(env(), 'token').get(ORG);

    expect(settings).toEqual({
      assignLimit: 30,
      autoRecycleDays: 14,
      recycleRule: 'manual',
      allowDuplicatePhone: true,
      updatedAt: '2026-12-16T03:00:00+00:00',
      updatedByName: '马总',
    });
  });

  it('数据库没给行时回落到默认值，不编造更新人', async () => {
    stubFetch(null);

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

  it('update 用 requested_* 键名调用写函数（与迁移形参逐一对齐）', async () => {
    const bodies = stubFetch({
      assignLimit: 5,
      autoRecycleDays: 3,
      recycleRule: 'auto',
      allowDuplicatePhone: false,
      updatedAt: null,
      updatedByName: null,
    });

    await leadSettingsRepository(env(), 'token').update(
      { assignLimit: 5, autoRecycleDays: 3, recycleRule: 'auto', allowDuplicatePhone: false },
      ORG,
    );

    expect(bodies[0]).toEqual({
      requested_assign_limit: 5,
      requested_auto_recycle_days: 3,
      requested_recycle_rule: 'auto',
      requested_allow_duplicate_phone: false,
    });
  });
});
