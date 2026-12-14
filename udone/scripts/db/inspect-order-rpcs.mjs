// 线上库「订单类 RPC」体检：一条固定 SQL，列出函数签名与执行授权。
//
// 用途：Worker 报 `A required backend resource is missing`（PostgREST PGRST202）时，
// 先分清是「函数真的没建」「参数签名不一致」还是「执行权限没给 authenticated」，
// 避免拿迁移清单一条条人工比对。SQL 写死，不接受外部输入。
//
// 用法：node scripts/db/inspect-order-rpcs.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

export const INSPECT_SQL = `
select
  n.nspname as schema,
  p.proname as name,
  pg_catalog.pg_get_function_identity_arguments(p.oid) as args,
  pg_catalog.pg_get_userbyid(p.proowner) as owner,
  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_catalog.pg_proc as p
join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
where p.proname in (
    'batch_lock_orders',
    'reconcile_orders',
    'soft_delete_orders',
    'batch_finance_applications',
    'restore_order'
  )
order by p.proname, p.oid
`;

export async function inspectOrderRpcs({ token, projectRef, fetchImpl = globalThis.fetch } = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');
  const url = API_BASE + '/projects/' + projectRef + '/database/query';
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: INSPECT_SQL }),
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
  if (!response.ok) {
    throw new Error(
      '体检 SQL 失败（HTTP ' + response.status + '）：' + JSON.stringify(body).slice(0, 300),
    );
  }
  return Array.isArray(body) ? body : [];
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    const rows = await inspectOrderRpcs({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
    });
    for (const row of rows) {
      console.log(
        String(row.schema) +
          '.' +
          String(row.name) +
          '(' +
          String(row.args) +
          ') owner=' +
          String(row.owner) +
          ' authenticated=' +
          String(row.authenticated_execute) +
          ' service_role=' +
          String(row.service_role_execute),
      );
    }
    console.log('total routines = ' + rows.length);
  } catch (error) {
    console.error('::error::' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
