import { describe, expect, it } from 'vitest';

import { buildPlan } from './sync-history.mjs';

const local = [
  { version: '20261003000004', name: 'permissions', file: '20261003000004_permissions.sql' },
  { version: '20261119000005', name: 'crm_leads', file: '20261119000005_crm_leads.sql' },
];

describe('buildPlan', () => {
  it('版本号已一致的行走「已应用」，不产生改写', () => {
    const plan = buildPlan(
      [{ version: '20261003000004', name: 'permissions', idempotencyKey: '' }],
      local,
    );
    expect(plan.renames).toEqual([]);
    expect(plan.unmatched).toEqual([]);
  });

  it('按 idempotency_key 对上本地版本', () => {
    const plan = buildPlan(
      [{ version: '20261130152333', name: '', idempotencyKey: '20261003000004' }],
      local,
    );
    expect(plan.renames).toEqual([
      { from: '20261130152333', to: '20261003000004', name: 'permissions' },
    ]);
  });

  it('idempotency_key 为空时退回到按 name 匹配', () => {
    const plan = buildPlan(
      [{ version: '20261130152340', name: 'crm_leads', idempotencyKey: '' }],
      local,
    );
    expect(plan.renames[0].to).toBe('20261119000005');
  });

  it('两条线上行指向同一个本地版本时报冲突，而不是随便挑一个', () => {
    const plan = buildPlan(
      [
        { version: '20261130152333', name: 'permissions', idempotencyKey: '' },
        { version: '20261130152340', name: 'permissions', idempotencyKey: '' },
      ],
      local,
    );
    expect(plan.conflicts).toEqual([
      { to: '20261003000004', from: '20261130152333', also: '20261130152340' },
    ]);
  });

  it('对不上任何本地迁移的行进 unmatched（会被上层拦住不写）', () => {
    const plan = buildPlan(
      [{ version: '20261130159999', name: 'ghost', idempotencyKey: '' }],
      local,
    );
    expect(plan.unmatched).toEqual([
      { version: '20261130159999', name: 'ghost', idempotencyKey: '' },
    ]);
    expect(plan.renames).toEqual([]);
  });
});
