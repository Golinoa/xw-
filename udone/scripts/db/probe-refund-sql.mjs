// 线上库「客户退款」体检：这条链路只在真实库才可能暴露问题，静态测试看不出来。
//
// 用途：POST /api/finance-applications/refund 返回 500 INTERNAL_ERROR 时，先看
// 表上到底有哪些 CHECK / 外键（迁移清单是写在纸上，这里读的是线上真实定义），
// 再按真实 JWT 声明在库里直接调一次 create_finance_refund，把 Postgres 原始报错
// 打出来——Worker 只会透出 INTERNAL_ERROR，看不到 23514/23503 这类错误码。
//
// SQL 写死，不接受外部输入。
//
// 用法：node scripts/db/probe-refund-sql.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF、REFUND_RECEIPT_ID（可选，默认取验收单）
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

export const CONSTRAINTS_SQL = `
select
  con.conname as name,
  pg_catalog.pg_get_constraintdef(con.oid) as definition
from pg_catalog.pg_constraint as con
join pg_catalog.pg_class as rel on rel.oid = con.conrelid
join pg_catalog.pg_namespace as ns on ns.oid = rel.relnamespace
where ns.nspname = 'public'
  and rel.relname = 'finance_applications'
order by con.conname
`;

export function refundProbeSql({ receiptId, actorId, organizationId }) {
  const claims = JSON.stringify({ sub: actorId, role: 'authenticated' });
  const headers = JSON.stringify({ 'x-organization-id': organizationId });
  return [
    "select pg_catalog.set_config('request.jwt.claims', '" + claims + "', true);",
    "select pg_catalog.set_config('request.headers', '" + headers + "', true);",
    'select * from public.create_finance_refund(' +
      "'" +
      receiptId +
      "'::uuid, 1, 'cash', '2026-12-15'::date, '线上退款体检', null);",
  ].join('\n');
}

export function relatedRowsSql({ receiptId, organizationId }) {
  return `
select
  applications.id,
  applications.kind,
  applications.status,
  applications.amount,
  applications.refund_of,
  applications.current_step,
  applications.version,
  applications.occurred_on,
  applications.created_at,
  applications.remark
from public.finance_applications as applications
where applications.organization_id = '${organizationId}'::uuid
  and (applications.id = '${receiptId}'::uuid or applications.refund_of = '${receiptId}'::uuid)
order by applications.created_at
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
  const receiptId = process.env.REFUND_RECEIPT_ID ?? '311147b7-2c07-41ce-b51b-0f79cc0ae7f8';
  const actorId = process.env.REFUND_ACTOR_ID ?? 'c06c380e-34df-48aa-8dc8-9dcfb6802e02';
  const organizationId =
    process.env.REFUND_ORGANIZATION_ID ?? '7c448f21-b953-4060-9f56-a7b6bceeffb0';
  try {
    const constraints = await runQuery({ token, projectRef, query: CONSTRAINTS_SQL });
    console.log('::group::finance_applications 线上约束');
    if (constraints.ok) {
      for (const row of constraints.body) {
        console.log(String(row.name) + ' :: ' + String(row.definition).replace(/\s+/g, ' '));
      }
    } else {
      console.log(
        '约束查询失败 HTTP ' +
          constraints.status +
          ' ' +
          JSON.stringify(constraints.body).slice(0, 500),
      );
    }
    console.log('::endgroup::');
    const rows = await runQuery({
      token,
      projectRef,
      query: relatedRowsSql({ receiptId, organizationId }),
    });
    console.log('::group::原收款与它的退款单');
    if (rows.ok) {
      for (const row of rows.body) {
        console.log(
          String(row.kind) +
            ' ' +
            String(row.id) +
            ' status=' +
            String(row.status) +
            ' amount=' +
            String(row.amount) +
            ' refund_of=' +
            String(row.refund_of) +
            ' step=' +
            String(row.current_step) +
            ' version=' +
            String(row.version) +
            ' remark=' +
            String(row.remark ?? ''),
        );
      }
      console.log('rows = ' + rows.body.length);
    } else {
      console.log(
        '单据查询失败 HTTP ' + rows.status + ' ' + JSON.stringify(rows.body).slice(0, 500),
      );
    }
    console.log('::endgroup::');
    const probe = await runQuery({
      token,
      projectRef,
      query: refundProbeSql({ receiptId, actorId, organizationId }),
    });
    console.log('::group::create_finance_refund 真实调用');
    console.log('HTTP ' + probe.status + ' ' + JSON.stringify(probe.body).slice(0, 2000));
    console.log('::endgroup::');
    if (!probe.ok) process.exitCode = 1;
  } catch (error) {
    console.error('::error::' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
