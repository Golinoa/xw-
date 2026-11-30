// 一次性开通运营后台（/ops/）：暴露 ops schema → 把某个账号绑成运营超管。
//
// 为什么不能走接口：ops 的写权限一行都没授予客户端，写入全部走 SECURITY DEFINER RPC；
// 而「第一个运营超管」必须先有权限才调得动那些 RPC —— 又一次鸡生蛋。所以这里直接用
// Management API 的 SQL 通道（以 postgres 身份执行），只做幂等插入，不删不改已有数据。
//
// 为什么还要改 PostgREST 配置：Worker 访问 ops 表要发 `Accept-Profile: ops`，
// 而线上项目只暴露了 public / graphql_public ⇒ 运营登录直接 503
// （`The operator directory is unavailable`）。`supabase/config.toml` 里本来就写着
// ops 属于暴露 schema，线上没对齐而已；ops 每张表都开了 RLS + 策略，暴露不等于裸奔。
//
// 🔴 权限目录与 6 个预置角色（含 platform_admin）已由迁移
// `20261030000003_ops_identity.sql` 种好，**本脚本不复制一份**：两处维护同一份清单，
// 迟早对不上（线上实测 39 条，脚本若自带目录就会多插或漏插）。
//
// 用法：
//   node scripts/db/ops-bootstrap.mjs            # 只读：打印现状与将要做什么
//   node scripts/db/ops-bootstrap.mjs --apply    # 执行
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF、OPS_ADMIN_EMAIL（可选）、OPS_ADMIN_NAME（可选）
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

/** 平台管理员是迁移里的预置角色，拿满全部动作码。脚本只引用，不创建。 */
export const SUPER_ADMIN_ROLE_CODE = 'platform_admin';

/** 把 ops 并进暴露的 schema 列表；已存在则原样返回（保持顺序、去重）。 */
export function withOpsSchema(dbSchema) {
  const parts = String(dbSchema ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return 'public,graphql_public,ops';
  if (!parts.includes('ops')) parts.push('ops');
  return parts.join(',');
}

function assertSafeEmail(email) {
  if (!/^[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}$/.test(email)) {
    throw new Error(`运营账号邮箱格式不合法：${email}`);
  }
  return email;
}

/** 幂等 SQL：账号存在才绑，重复执行不会重复插入，也不会改已有行。 */
export function buildSeedSql(email, displayName) {
  const safeEmail = assertSafeEmail(email);
  const safeName = displayName.replace(/'/g, "''");

  return `
-- 预置角色必须已存在；不存在就别继续（宁可失败，也不要静默建一个权限不全的角色）。
do $$
begin
  if not exists (select 1 from ops.roles where code = '${SUPER_ADMIN_ROLE_CODE}') then
    raise exception '预置角色 ${SUPER_ADMIN_ROLE_CODE} 不存在：迁移没跑全，先补迁移再开运营账号';
  end if;
end $$;

insert into ops.operators (user_id, email, display_name, status)
select account.id, account.email, '${safeName}', 'active'
from auth.users as account
where lower(account.email) = lower('${safeEmail}')
on conflict (user_id) do nothing;

-- granted_by 是 NOT NULL 且指回 operators：第一个超管只能自己批自己。
insert into ops.operator_roles (operator_id, role_id, granted_by)
select operator.id, role.id, operator.id
from ops.operators as operator
join ops.roles as role on role.code = '${SUPER_ADMIN_ROLE_CODE}'
where lower(operator.email) = lower('${safeEmail}')
  and operator.status <> 'disabled'
on conflict (operator_id, role_id) do nothing;
`;
}

/** 现状体检：账号必须存在、没被停用、角色权限没缺。 */
export function buildVerifySql(email) {
  const safeEmail = assertEmailOrThrow(email);
  return `
select
  (select count(*) from auth.users where lower(email) = lower('${safeEmail}')) as auth_accounts,
  (select count(*) from ops.permissions) as permissions,
  (select count(*) from ops.roles) as roles,
  (select count(*) from ops.role_permissions rp
     join ops.roles r on r.id = rp.role_id
     where r.code = '${SUPER_ADMIN_ROLE_CODE}') as super_admin_permissions,
  (select count(*) from ops.operators where lower(email) = lower('${safeEmail}')) as operator_rows,
  (select count(*) from ops.operators
     where lower(email) = lower('${safeEmail}') and status = 'active') as active_operator_rows,
  (select count(*) from ops.operator_roles orl
     join ops.roles r on r.id = orl.role_id
     join ops.operators o on o.id = orl.operator_id
     where r.code = '${SUPER_ADMIN_ROLE_CODE}'
       and lower(o.email) = lower('${safeEmail}')) as super_admin_bindings
`;
}

function assertEmailOrThrow(email) {
  return assertSafeEmail(email);
}

async function callApi(fetchImpl, token, path, init = {}) {
  const response = await fetchImpl(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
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
  return { status: response.status, ok: response.ok, body };
}

function describe(body) {
  return typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body)?.slice(0, 300);
}

async function runSql({ fetchImpl, token, projectRef, query }) {
  const result = await callApi(fetchImpl, token, `/projects/${projectRef}/database/query`, {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
  if (!result.ok) {
    throw new Error(`SQL 执行失败（HTTP ${result.status}）：${describe(result.body)}`);
  }
  return Array.isArray(result.body) ? result.body : [];
}

function summarize(row) {
  return (
    `权限 ${row?.permissions} 条 / 角色 ${row?.roles} 个 / 其中超管已授权 ${row?.super_admin_permissions} 项 / ` +
    `账号 ${row?.auth_accounts} 个 / 运营记录 ${row?.operator_rows} 条（启用 ${row?.active_operator_rows}）/ 超管绑定 ${row?.super_admin_bindings} 条`
  );
}

export async function bootstrapOpsAdmin({
  token,
  projectRef,
  email = 'admin@udone.app',
  displayName = '系统超管',
  apply = false,
  fetchImpl = globalThis.fetch,
  log = console.log,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');
  assertSafeEmail(email);

  const current = await callApi(fetchImpl, token, `/projects/${projectRef}/postgrest`);
  if (!current.ok) {
    throw new Error(`读取 PostgREST 配置失败（HTTP ${current.status}）：${describe(current.body)}`);
  }
  const before = String(current.body?.db_schema ?? '');
  const after = withOpsSchema(before);
  const needsSchema = before !== after;
  log(`暴露 schema：现在 "${before}"${needsSchema ? ` → "${after}"` : '（已含 ops）'}`);

  const [pre] = await runSql({ fetchImpl, token, projectRef, query: buildVerifySql(email) });
  log(`现状：${summarize(pre)}`);
  if (Number(pre?.auth_accounts) === 0) {
    throw new Error(`auth.users 里没有 ${email}：先在后台建好这个账号再开通运营权限`);
  }

  if (!apply) {
    log('只读模式：未写入。确认后加 --apply。');
    return { needsSchema, before, after, pre };
  }

  if (needsSchema) {
    const patched = await callApi(fetchImpl, token, `/projects/${projectRef}/postgrest`, {
      method: 'PATCH',
      body: JSON.stringify({ db_schema: after }),
    });
    if (!patched.ok) {
      throw new Error(
        `更新 PostgREST 配置失败（HTTP ${patched.status}）：${describe(patched.body)}`,
      );
    }
    log('已更新 PostgREST 暴露 schema，等生效…');
    // 平台改配置到 PostgREST 生效有秒级延迟，给一次短等待再复核。
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const recheck = await callApi(fetchImpl, token, `/projects/${projectRef}/postgrest`);
    const confirmed = String(recheck.body?.db_schema ?? '');
    if (!confirmed.includes('ops')) {
      throw new Error(`PostgREST 配置未生效：db_schema="${confirmed}"`);
    }
  }

  await runSql({ fetchImpl, token, projectRef, query: buildSeedSql(email, displayName) });
  log('已写入运营人员与角色绑定（幂等，重复执行不会重复插入）。');

  const [post] = await runSql({ fetchImpl, token, projectRef, query: buildVerifySql(email) });
  log(`完成：${summarize(post)}`);
  if (Number(post?.active_operator_rows) === 0 || Number(post?.super_admin_bindings) === 0) {
    throw new Error(
      '写入后仍是「未启用 / 未绑定」，请检查 operators 与 role 的 code 是否与预期一致',
    );
  }
  return { needsSchema, before, after, pre, post };
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    await bootstrapOpsAdmin({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
      email: process.env.OPS_ADMIN_EMAIL ?? 'admin@udone.app',
      displayName: process.env.OPS_ADMIN_NAME ?? '系统超管',
      apply: process.argv.includes('--apply'),
    });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
