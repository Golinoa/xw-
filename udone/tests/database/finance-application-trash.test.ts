import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 收付款申请的删除能力以目标站为准：/customer-payments 与 /supplier-payments 顶栏
 * 都有「回收站」，行上只有 查看/编辑，删除走「勾选 + 批量删除」，回收站里再「恢复 /
 * 彻底删除」。这些断言守的是库层不能省的三件事：
 *   1. 删除是软删（deleted_at），不是 DELETE——回收站要能恢复；
 *   2. 已确认收付款的单据不参与删除，否则订单金额与已收/已付对不上账；
 *   3. 彻底删除比软删更高一级权限，不能和普通删除同权。
 */

const sql = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261212000001_finance_application_trash.sql'),
  'utf8',
);

function bodyOf(name: string): string {
  const start = sql.indexOf('FUNCTION public.' + name);
  expect(start).toBeGreaterThan(-1);
  const end = sql.indexOf('$$;', start);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

describe('finance application trash migration', () => {
  it('adds the soft delete columns the recycle bin reads', () => {
    expect(sql).toMatch(/ALTER TABLE public\.finance_applications[\s\S]*deleted_at timestamptz/);
    expect(sql).toMatch(/deleted_by uuid/);
  });

  it('hides trashed rows from readers without the write permission', () => {
    // 回收站是「有财务写权限的人能看见已删除的行」，不是「已删除的行谁都能看见」。
    expect(sql).toContain('finance_applications_select_reader');
    expect(sql).toMatch(
      /deleted_at IS NULL\s+OR\s*\(\s*SELECT\s+public\.has_permission \('finance\.write'\)\s*\)/,
    );
  });

  it('refuses to delete or purge an application that already moved money', () => {
    const body = bodyOf('batch_finance_applications');
    expect(body).toContain("status IN ('pending', 'rejected', 'withdrawn')");
    expect(body).not.toMatch(/status IN \('pending', 'rejected', 'withdrawn', 'approved'\)/);
  });

  it('gates purge behind settings.manage while delete only needs finance.write', () => {
    const body = bodyOf('batch_finance_applications');
    expect(body).toContain("has_permission ('finance.write')");
    expect(body).toContain("has_permission ('settings.manage')");
  });

  it('records an audit row for every batch action that changed something', () => {
    const body = bodyOf('batch_finance_applications');
    expect(body).toContain('write_audit');
    expect(body).toContain("finance_application.' || requested_action");
  });

  it('is executable by authenticated only', () => {
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.batch_finance_applications[\s\S]*TO[\s\S]*authenticated/,
    );
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.batch_finance_applications[\s\S]*FROM[\s\S]*PUBLIC/,
    );
  });
});
