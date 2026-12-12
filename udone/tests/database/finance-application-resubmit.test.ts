import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 重新提交是唯一一条「驳回后把同一笔款重新挂回在途」的路径，
 * 所以这里守的是四件会真的造成资金/审计缺口的事实：
 * 1. 只有被驳回的申请能重提；
 * 2. 重提要把额度重新占用（驳回时释放过）；
 * 3. 重提要按当前审批配置重新取快照，不能沿用旧配置；
 * 4. 轨迹表与审计都要留痕。
 */
const migration = readFileSync(
  new URL(
    '../../supabase/migrations/20261213000001_finance_application_resubmit.sql',
    import.meta.url,
  ),
  'utf8',
);

function bodyOf(name: string): string {
  const start = migration.indexOf(`FUNCTION public.${name}`);
  if (start < 0) return '';
  return migration.slice(start);
}

describe('finance application resubmit migration', () => {
  it('only accepts rejected applications and re-holds the amount', () => {
    const body = bodyOf('resubmit_finance_application');
    expect(body).toContain("status <> 'rejected'");
    expect(body).toContain('pending_amount = pending_amount + application.amount');
    expect(body).toContain('available_amount');
  });

  it('re-snapshots the approval flow instead of reusing the old one', () => {
    const body = bodyOf('resubmit_finance_application');
    expect(body).toContain('flow_snapshot = public.effective_approval_flow');
  });

  it('records the action in the trail and the audit log', () => {
    const body = bodyOf('resubmit_finance_application');
    expect(body).toContain("'resubmit'");
    expect(body).toContain('public.write_audit');
    expect(migration).toContain("'resubmit'");
    expect(migration).toMatch(/finance_application_actions_action_check/);
  });

  it('requires the creator or finance.write', () => {
    const body = bodyOf('resubmit_finance_application');
    expect(body).toContain('created_by IS DISTINCT FROM current_user_id');
    expect(body).toContain("public.has_permission ('finance.write')");
  });
});
