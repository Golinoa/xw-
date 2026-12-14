// 自动锁团的「会真的锁到谁」计数。
//
// POST /api/company-settings/auto-lock 只有在组织开启 order_auto_complete 时才调
// auto_lock_completed_orders。要验证这个函数在生产可用，就得先把开关打开 —— 打开前
// 先数清楚有多少单会被锁：0 单才可以在生产上真调一次，否则就是在拿真实数据做实验。
//
// 用法：node scripts/db/count-auto-lock-candidates.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF、TARGET_ORGANIZATION_ID
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

export function candidatesSql(organizationId) {
  if (!/^[0-9a-f-]{36}$/i.test(organizationId)) {
    throw new Error('TARGET_ORGANIZATION_ID 不是 uuid：' + organizationId);
  }
  // 与 auto_lock_completed_orders 的判定逐条对应（20261208000001）：未删、active、
  // 两侧总额都 > 0、两侧已确认合计都 >= 总额。
  return `select count(*)::int as candidates
from public.orders as orders
where orders.organization_id = '${organizationId}'::uuid
  and orders.deleted_at is null
  and orders.status = 'active'
  and orders.receivable_total > 0
  and orders.payable_total > 0
  and (
    select pg_catalog.coalesce(pg_catalog.sum(receivables.confirmed_amount), 0)
    from public.order_receivables as receivables
    where receivables.order_id = orders.id
  ) >= orders.receivable_total
  and (
    select pg_catalog.coalesce(pg_catalog.sum(payables.confirmed_amount), 0)
    from public.order_payables as payables
    where payables.order_id = orders.id
  ) >= orders.payable_total`;
}

export async function countCandidates({
  token,
  projectRef,
  organizationId,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');
  if (!organizationId) throw new Error('缺少 TARGET_ORGANIZATION_ID');
  const response = await fetchImpl(API_BASE + '/projects/' + projectRef + '/database/query', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: candidatesSql(organizationId) }),
  });
  const text = await response.text();
  if (!response.ok)
    throw new Error('计数 SQL 失败（HTTP ' + response.status + '）：' + text.slice(0, 300));
  const rows = text ? JSON.parse(text) : [];
  return Number(rows[0]?.candidates ?? 0);
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    const candidates = await countCandidates({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
      organizationId: process.env.TARGET_ORGANIZATION_ID,
    });
    console.log('auto lock candidates = ' + candidates);
    console.log(candidates === 0 ? 'SAFE_TO_CALL' : 'DO_NOT_CALL_IN_PRODUCTION');
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
