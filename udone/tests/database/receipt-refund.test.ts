import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 客户退款是唯一一条「从已收款里把钱退出去」的路径，改错的后果是不可逆的：
 * 退多了等于凭空多付给客户，退到待审的收款上等于把没到账的钱先退了，
 * 或者终审通过时什么都没扣、订单已收金额永远偏高。这四个事实都必须落在库里，
 * 前端做多少校验都替代不了：
 * 1. kind 允许 refund，且 refund_of 与 kind 同进同退（结构性约束，不靠代码自觉）；
 * 2. 上限在原收款行上锁着算（先 FOR UPDATE 再算已退金额，在途也算）；
 * 3. 只有已确认的收款能退，退款单不占 pending、终审才扣 confirmed；
 * 4. 函数只给 authenticated / service_role，且审计留痕。
 */
const migration = readFileSync(
  new URL('../../supabase/migrations/20261216000004_receipt_refund.sql', import.meta.url),
  'utf8',
);

function bodyOf(name: string): string {
  const start = migration.indexOf(`FUNCTION public.${name}`);
  if (start < 0) return '';
  const end = migration.indexOf('$$;', start);
  return migration.slice(start, end < 0 ? undefined : end);
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('receipt refund migration', () => {
  it('widens the kind check and ties refund_of to kind at the table level', () => {
    expect(migration).toContain("kind IN ('receipt', 'payment', 'refund')");
    expect(migration).toContain('ADD COLUMN refund_of uuid');
    expect(migration).toContain(
      'FOREIGN KEY (refund_of, organization_id) REFERENCES public.finance_applications (id, organization_id) ON DELETE RESTRICT',
    );
    expect(migration).toContain('finance_applications_refund_of_check');
    expect(migration).toContain("(kind = 'refund') = (refund_of IS NOT NULL)");
  });

  it('locks the original receipt before computing the refundable remainder', () => {
    const body = bodyOf('create_finance_refund');
    expect(body).toContain('FOR UPDATE');
    expect(body).toContain("receipt.kind <> 'receipt'");
    expect(body).toContain('receipt.status');
    expect(body).toContain("status IN ('pending', 'approved')");
    expect(body).toContain('coalesce(sum(applications.amount), 0) INTO refunded');
    expect(body).toContain('requested_amount > receipt.amount - refunded');
    // 顺序：先算余量再插入，且插入前已经比较过上限。
    expect(body.indexOf('AMOUNT_EXCEEDS_AVAILABLE')).toBeLessThan(body.indexOf('INSERT INTO'));
  });

  it('returns named error codes so the API can answer 404/409/400 differently', () => {
    const body = bodyOf('create_finance_refund');
    for (const code of [
      'AMOUNT_INVALID',
      'DATE_INVALID',
      'ACTION_INVALID',
      'RECEIPT_NOT_FOUND',
      'REFUND_STATE_CONFLICT',
      'AMOUNT_EXCEEDS_AVAILABLE',
    ]) {
      expect(body).toContain(`'${code}'::text`);
    }
  });

  it('writes the refund row and an audit entry', () => {
    const body = bodyOf('create_finance_refund');
    expect(body).toContain("current_org_id, 'refund'");
    expect(body).toContain('receipt.order_id, receipt.id');
    expect(body).toContain("'finance_application.refund_requested'");
    expect(body).toContain('public.write_audit');
  });

  it('grants the function only to authenticated and service_role', () => {
    expect(migration).toContain(
      'REVOKE ALL ON FUNCTION public.create_finance_refund (uuid, numeric, text, date, text, text) FROM public, anon',
    );
    expect(migration).toContain(
      'EXECUTE ON FUNCTION public.create_finance_refund (uuid, numeric, text, date, text, text) TO authenticated,',
    );
    expect(occurrences(migration, "search_path = ''")).toBeGreaterThanOrEqual(5);
    // 空 search_path 下只能用裸 coalesce，写 pg_catalog.coalesce 会在运行时报错。
    expect(migration).not.toContain('pg_catalog.coalesce');
  });

  it('gives every quota function an explicit refund branch instead of the old else', () => {
    const releaseHold = bodyOf('release_finance_application_hold');
    const confirmHold = bodyOf('confirm_finance_application_hold');
    const releaseConfirm = bodyOf('release_finance_application_confirm');

    // 三个函数都必须显式写出 payment 分支，否则退款单会掉进付款分支改一行 NULL。
    for (const body of [releaseHold, confirmHold, releaseConfirm]) {
      expect(body).toContain("ELSIF application.kind = 'payment' THEN");
    }
    // 退款分支要顺着 refund_of 找回原收款那一行；只释放 pending 的驳回路径不需要。
    expect(confirmHold).toContain('application.refund_of');
    expect(releaseConfirm).toContain('application.refund_of');

    // 驳回/撤回待审退款：账上没变过，不能碰 pending。
    expect(releaseHold).not.toContain('pending_amount = pending_amount');
    // 退款终审通过：扣原收款的已收金额。
    expect(confirmHold).toContain(
      'confirmed_amount = greatest(confirmed_amount - application.amount, 0)',
    );
    // 撤回已通过的退款：加回已收，但用 least 封顶避免撞 capacity 约束。
    expect(releaseConfirm).toContain('least(');
    expect(releaseConfirm).toContain('amount - pending_amount');
  });

  it('labels refund decisions as a refund in the notification body', () => {
    const body = bodyOf('notify_application_decision');
    expect(body).toContain("WHEN NEW.kind = 'refund' THEN '退款申请'");
  });
});
