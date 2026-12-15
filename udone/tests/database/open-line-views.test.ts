import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 软删订单的明细行不能在「申请收款 / 申请付款 / 结算候选」里出现。
 *
 * 线上事故背景：订单进回收站后，order_receivables / order_payables 里的行仍在，
 * 明细表 RLS 只按组织与权限判定，不看父订单的 deleted_at，
 * 于是候选弹窗里会列出已删订单的团费行，选中提交 → POST /api/finance-applications 404。
 * 收口方式是 security_invoker 视图 open_receivables / open_payables：
 * RLS 照旧生效，同时按父订单过滤。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');
const migration = readFileSync(join(migrationsDir, '20261216100008_open_line_views.sql'), 'utf8');
const financeService = readFileSync(
  join(__dirname, '../../apps/api/src/modules/finance/finance-service.ts'),
  'utf8',
);
const settlementService = readFileSync(
  join(__dirname, '../../apps/api/src/modules/settlements/settlement-service.ts'),
  'utf8',
);

describe('open line views', () => {
  it('两个视图都是 security_invoker，并 join 父订单过滤 deleted_at', () => {
    for (const view of ['open_receivables', 'open_payables']) {
      const body = migration.slice(migration.indexOf('create view public.' + view));
      expect(body).toMatch(/with \(security_invoker = true\) as/);
      expect(body).toMatch(/join public\.orders as parent on parent\.id = line\.order_id/);
      expect(body).toMatch(/parent\.deleted_at is null/);
    }
  });

  it('视图只给 authenticated 与 service_role 读，不放开 anon', () => {
    expect(migration).toContain(
      'grant select on public.open_receivables to authenticated, service_role;',
    );
    expect(migration).toContain(
      'grant select on public.open_payables to authenticated, service_role;',
    );
    expect(migration).toMatch(/from\s+public, anon, authenticated;/);
  });

  it('列表与结算候选查的是视图，不是原始明细表', () => {
    expect(financeService).toContain('open_receivables?');
    expect(financeService).toContain('open_payables?');
    expect(financeService).not.toContain('order_receivables?');
    expect(settlementService).toContain('open_payables?');
  });
});
