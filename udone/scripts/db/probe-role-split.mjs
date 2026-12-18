// 线上核对 role_split 迁移是否真的落地，并在 --apply 时清掉探针留下的邀请。
//
// 为什么需要它：迁移靠 .github/workflows/apply-db-migrations.yml 手动 dispatch 上线，
// 「仓库里有这条迁移」不等于「线上库跑过」。而 PostgREST 只暴露表与 RPC，pg_proc / pg_constraint
// 这类目录在 REST 上读不到，所以要借 Management API 的 SQL 通道看一眼函数体与约束定义。
//
// 用法：
//   node scripts/db/probe-role-split.mjs            # 只读：打印函数体/约束/迁移历史/探针残留
//   node scripts/db/probe-role-split.mjs --apply    # 额外删除 qa.roleprobe.*@udone.test 的邀请与账号
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

/** 探针邮箱前缀，删除时只按这个字面前缀匹配，不做模糊匹配。 */
export const PROBE_EMAIL_PREFIX = 'qa.roleprobe.';

/** 迁移版本号（不含前导 0 差异），用于核对线上是否记录为已应用。 */
export const ROLE_SPLIT_VERSION_PREFIX = '20261202';

export function buildFunctionSql() {
  return `select p.proname,
       position('departure' in pg_get_functiondef(p.oid)) > 0 as has_departure,
       position('sales' in pg_get_functiondef(p.oid)) > 0 as has_sales
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('create_organization_invitation', 'update_organization_member')
order by p.proname`;
}

export function buildConstraintSql() {
  return `select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.organization_members'::regclass
  and contype = 'c'
order by conname`;
}

export function buildHistorySql(prefix = ROLE_SPLIT_VERSION_PREFIX) {
  return `select version, name
from supabase_migrations.schema_migrations
where version like '${prefix}%'
order by version`;
}

export function buildColumnSql() {
  return `select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'organization_invitations'
order by ordinal_position`;
}

/**
 * 探针邀请按「整行文本包含前缀」匹配：organization_invitations 到底把邮箱存成哪一列
 * 没有契约保证（线上实测没有 email 列），按行匹配不必猜列名，也不会误伤别的行。
 */
export function buildProbeListSql(prefix = PROBE_EMAIL_PREFIX) {
  return `select to_jsonb(i) as row
from public.organization_invitations i
where to_jsonb(i)::text like '%${prefix}%'
order by to_jsonb(i)::text`;
}

export function buildProbeDeleteSql(prefix = PROBE_EMAIL_PREFIX) {
  return [
    `delete from public.organization_invitations i
where to_jsonb(i)::text like '%${prefix}%'
returning to_jsonb(i) as row`,
    // organization_members.user_id 是 NO ACTION（不是 CASCADE）：探针账号一旦接受过邀请，
    // 直接删 auth.users 会被 23503 挡住，账号和成员行一起留在线上。先删成员行再删账号。
    `delete from public.organization_members m
using auth.users u
where u.id = m.user_id and u.email like '${prefix}%'
returning m.user_id, m.role`,
    `delete from auth.users u where u.email like '${prefix}%' returning u.id, u.email`,
  ];
}

async function runSql({ fetchImpl, token, projectRef, query }) {
  const response = await fetchImpl(`${API_BASE}/projects/${projectRef}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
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
  if (!response.ok) {
    throw new Error(
      `SQL 执行失败（HTTP ${response.status}）：${JSON.stringify(body).slice(0, 300)}`,
    );
  }
  return Array.isArray(body) ? body : [];
}

export async function probeRoleSplit({
  token,
  projectRef,
  apply = false,
  fetchImpl = globalThis.fetch,
  log = console.log,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');
  const run = (query) => runSql({ fetchImpl, token, projectRef, query });

  const functions = await run(buildFunctionSql());
  log('functions ' + JSON.stringify(functions));
  log('invitation_columns ' + JSON.stringify(await run(buildColumnSql())));
  const constraints = await run(buildConstraintSql());
  const roleCheck = constraints.filter((row) => String(row.definition).includes('role'));
  log('role_constraints ' + JSON.stringify(roleCheck));
  const history = await run(buildHistorySql());
  log('history ' + JSON.stringify(history));
  const probes = await run(buildProbeListSql());
  log('probe_invitations ' + JSON.stringify(probes));

  if (apply) {
    for (const query of buildProbeDeleteSql()) {
      const removed = await run(query);
      log('removed ' + JSON.stringify(removed));
    }
    log('probe_invitations_after ' + JSON.stringify(await run(buildProbeListSql())));
  }
  return { functions, roleCheck, history, probes };
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  probeRoleSplit({
    token: process.env.SUPABASE_ACCESS_TOKEN,
    projectRef: process.env.PROJECT_REF,
    apply: process.argv.includes('--apply'),
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
