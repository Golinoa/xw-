// 订单明细行的「已收 / 在途」对账：把列上的值与财务申请实际状态比一遍。
//
// 为什么需要它：pending_amount 是「待审占用」的物化列，由申请创建 / 审批 / 撤回
// 三条路径自己加减。历史上这几条路径改过好几轮，一旦某次加减漏了，界面上的
// 「可结余额」就会永久偏掉——而库里没有任何约束能发现这件事（列自身只校验非负）。
// 这里按申请表重算一遍期望值，dry-run 只打印差异，--apply 才写回。
//
// 用法：node scripts/db/reconcile-line-holds.mjs [--apply]
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF、ORDER_ID（默认验收演示单）
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

export function driftSql({ orderId }) {
  return `
with lines as (
  select
    line.id,
    line.name,
    line.amount,
    line.confirmed_amount,
    line.pending_amount,
    line.available_amount,
    coalesce(
      (
        select pg_catalog.sum(application.amount)
        from public.finance_applications as application
        where application.receivable_id = line.id
          and application.status = 'pending'
      ),
      0
    ) as expected_pending,
    coalesce(
      (
        select pg_catalog.sum(receipt.amount)
        from public.finance_applications as receipt
        where receipt.receivable_id = line.id
          and receipt.status = 'approved'
          and receipt.kind = 'receipt'
      ),
      0
    ) - coalesce(
      (
        select pg_catalog.sum(refund.amount)
        from public.finance_applications as refund
        join public.finance_applications as parent on parent.id = refund.refund_of
        where parent.receivable_id = line.id
          and refund.status = 'approved'
          and refund.kind = 'refund'
      ),
      0
    ) as expected_confirmed
  from public.order_receivables as line
  where line.order_id = '${orderId}'::uuid
)
select
  id,
  name,
  amount,
  confirmed_amount,
  pending_amount,
  available_amount,
  expected_confirmed,
  expected_pending
from lines
order by name
`;
}

export function fixSql({ orderId }) {
  return `
with lines as (
  select
    line.id,
    coalesce(
      (
        select pg_catalog.sum(application.amount)
        from public.finance_applications as application
        where application.receivable_id = line.id
          and application.status = 'pending'
      ),
      0
    ) as expected_pending,
    coalesce(
      (
        select pg_catalog.sum(receipt.amount)
        from public.finance_applications as receipt
        where receipt.receivable_id = line.id
          and receipt.status = 'approved'
          and receipt.kind = 'receipt'
      ),
      0
    ) - coalesce(
      (
        select pg_catalog.sum(refund.amount)
        from public.finance_applications as refund
        join public.finance_applications as parent on parent.id = refund.refund_of
        where parent.receivable_id = line.id
          and refund.status = 'approved'
          and refund.kind = 'refund'
      ),
      0
    ) as expected_confirmed
  from public.order_receivables as line
  where line.order_id = '${orderId}'::uuid
)
update public.order_receivables as line
set
  pending_amount = greatest(lines.expected_pending, 0),
  confirmed_amount = greatest(lines.expected_confirmed, 0)
from lines
where line.id = lines.id
  and (
    line.pending_amount <> greatest(lines.expected_pending, 0)
    or line.confirmed_amount <> greatest(lines.expected_confirmed, 0)
  )
returning line.id, line.name, line.confirmed_amount, line.pending_amount, line.available_amount
`;
}

async function runQuery({ token, projectRef, query, fetchImpl = globalThis.fetch }) {
  const response = await fetchImpl(API_BASE + '/projects/' + projectRef + '/database/query', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { ok: response.ok, status: response.status, body };
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const projectRef = process.env.PROJECT_REF;
  const orderId = process.env.ORDER_ID ?? '1da5bafc-aba1-4856-9dc6-682ef0e190ff';
  const apply = process.argv.includes('--apply');
  try {
    const drift = await runQuery({ token, projectRef, query: driftSql({ orderId }) });
    if (!drift.ok) {
      console.log(
        '对账查询失败 HTTP ' + drift.status + ' ' + JSON.stringify(drift.body).slice(0, 500),
      );
      process.exit(1);
    }
    console.log('::group::明细行占用对账（订单 ' + orderId + '）');
    let driftCount = 0;
    for (const row of drift.body) {
      const pendingDrift = Number(row.pending_amount) !== Number(row.expected_pending);
      const confirmedDrift = Number(row.confirmed_amount) !== Number(row.expected_confirmed);
      if (pendingDrift || confirmedDrift) driftCount += 1;
      console.log(
        [
          String(row.name),
          'amount=' + row.amount,
          'confirmed=' +
            row.confirmed_amount +
            (confirmedDrift ? ' (期望 ' + row.expected_confirmed + ')' : ''),
          'pending=' +
            row.pending_amount +
            (pendingDrift ? ' (期望 ' + row.expected_pending + ')' : ''),
          'available=' + row.available_amount,
          pendingDrift || confirmedDrift ? 'DRIFT' : 'ok',
        ].join(' '),
      );
    }
    console.log('::endgroup::');
    console.log('偏差行数：' + driftCount);
    if (driftCount === 0) {
      console.log('RESULT: 列值与财务申请一致，无需修复');
    } else if (!apply) {
      console.log('RESULT: 存在偏差，加 --apply 才写回');
    } else {
      const fixed = await runQuery({ token, projectRef, query: fixSql({ orderId }) });
      if (!fixed.ok) {
        console.log(
          '修复失败 HTTP ' + fixed.status + ' ' + JSON.stringify(fixed.body).slice(0, 500),
        );
        process.exit(1);
      }
      console.log('RESULT: 已修复 ' + fixed.body.length + ' 行');
      for (const row of fixed.body) {
        console.log(
          'fixed ' +
            String(row.name) +
            ' confirmed=' +
            row.confirmed_amount +
            ' pending=' +
            row.pending_amount +
            ' available=' +
            row.available_amount,
        );
      }
    }
  } catch (error) {
    console.log('对账失败：' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}
