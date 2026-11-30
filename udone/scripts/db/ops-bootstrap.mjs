// 一次性开通运营后台（/ops/）：暴露 ops schema → 落权限目录 → 建超管角色 → 绑定运营账号。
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
// 用法：
//   node scripts/db/ops-bootstrap.mjs            # 只读：打印现状与将要做什么
//   node scripts/db/ops-bootstrap.mjs --apply    # 执行
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF、OPS_ADMIN_EMAIL（可选）、OPS_ADMIN_NAME（可选）
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

// 权限目录 = 后端真正校验的那些码（requireOpsPermission 与各模块动作映射的并集）。
// 少一个的后果不是报错，而是「超管也点不动那个按钮」，所以这张表要跟代码一起改。
export const OPS_PERMISSIONS = [
  { code: 'overview.read', description: '查看运营总览' },
  { code: 'tenant.read', description: '查看租户' },
  { code: 'tenant.provision', description: '开通租户', highRisk: true },
  { code: 'tenant.suspend', description: '暂停租户', highRisk: true },
  { code: 'tenant.restore', description: '恢复租户', highRisk: true },
  { code: 'tenant.retry', description: '重试租户派发' },
  { code: 'customer.read', description: '查看客户' },
  { code: 'customer.write', description: '编辑客户' },
  { code: 'contract.read', description: '查看合同' },
  { code: 'contract.write', description: '编辑合同' },
  { code: 'contract.approve', description: '审批合同', highRisk: true },
  { code: 'catalog.read', description: '查看商品目录' },
  { code: 'catalog.write', description: '编辑商品目录' },
  { code: 'receivable.read', description: '查看应收' },
  { code: 'receivable.write', description: '编辑应收' },
  { code: 'receipt.record', description: '登记收款' },
  { code: 'receipt.reconcile', description: '核销收款' },
  { code: 'receipt.approve', description: '审批收款', highRisk: true },
  { code: 'receipt.refund', description: '退款', highRisk: true },
  { code: 'receipt.reverse', description: '冲销收款', highRisk: true },
  { code: 'entitlement.read', description: '查看权益' },
  { code: 'entitlement.request', description: '申请权益' },
  { code: 'entitlement.approve', description: '审批权益', highRisk: true },
  { code: 'entitlement.execute', description: '执行权益变更', highRisk: true },
  { code: 'deployment.read', description: '查看部署' },
  { code: 'deployment.write', description: '编辑部署' },
  { code: 'ticket.read', description: '查看工单' },
  { code: 'ticket.create', description: '创建工单' },
  { code: 'ticket.assign', description: '分派工单' },
  { code: 'ticket.update', description: '更新工单' },
  { code: 'operator.read', description: '查看运营人员' },
  { code: 'operator.manage', description: '管理运营人员', highRisk: true },
  { code: 'role.manage', description: '管理角色与权限', highRisk: true },
  { code: 'settings.manage', description: '修改运营配置', highRisk: true },
  { code: 'audit.read', description: '查看审计日志' },
  { code: 'export.read', description: '下载导出文件' },
  { code: 'export.create', description: '创建导出任务' },
];

export const SUPER_ADMIN_ROLE = {
  code: 'platform_admin',
  name: '平台超级管理员',
  description: '拥有全部运营权限，供初始开通使用',
};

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

/** 幂等 SQL：全部是「不存在才插」，重复执行不会改已有数据。 */
export function buildSeedSql(email, displayName) {
  const safeEmail = assertSafeEmail(email);
  const safeName = displayName.replace(/'/g, "''");
  const permissionRows = OPS_PERMISSIONS.map((permission) => {
    const domain = permission.code.split('.')[0];
    const description = permission.description.replace(/'/g, "''");
    return `('${permission.code}','${domain}','${description}',${permission.highRisk === true})`;
  }).join(',\n    ');

  return `
insert into ops.permissions (code, domain, description, is_high_risk) values
    ${permissionRows}
  on conflict (code) do nothing;

insert into ops.roles (code, name, description, is_system)
values ('${SUPER_ADMIN_ROLE.code}', '${SUPER_ADMIN_ROLE.name}', '${SUPER_ADMIN_ROLE.description}', true)
on conflict (code) do nothing;

-- 超管 = 目录里的全部权限。目录以后新增权限时，重跑本脚本会把新权限补给它。
insert into ops.role_permissions (role_id, permission_code)
select role.id, permission.code
from ops.roles as role
cross join ops.permissions as permission
where role.code = '${SUPER_ADMIN_ROLE.code}'
on conflict (role_id, permission_code) do nothing;

insert into ops.operators (user_id, email, display_name, status)
select account.id, account.email, '${safeName}', 'active'
from auth.users as account
where lower(account.email) = lower('${safeEmail}')
on conflict (user_id) do nothing;

-- granted_by 是 NOT NULL 且指回 operators：第一个超管只能自己批自己。
insert into ops.operator_roles (operator_id, role_id, granted_by)
select operator.id, role.id, operator.id
from ops.operators as operator
join ops.roles as role on role.code = '${SUPER_ADMIN_ROLE.code}'
where lower(operator.email) = lower('${safeEmail}')
on conflict (operator_id, role_id) do nothing;
`;
}

export const VERIFY_SQL = `
select
  (select count(*) from ops.permissions) as permissions,
  (select count(*) from ops.roles) as roles,
  (select count(*) from ops.role_permissions rp
     join ops.roles r on r.id = rp.role_id
     where r.code = '${SUPER_ADMIN_ROLE.code}') as super_admin_permissions,
  (select count(*) from ops.operators where status = 'active') as active_operators,
  (select count(*) from ops.operator_roles orl
     join ops.roles r on r.id = orl.role_id
     where r.code = '${SUPER_ADMIN_ROLE.code}') as super_admin_bindings
`;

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

  const current = await callApi(fetchImpl, token, `/projects/${projectRef}/postgrest`);
  if (!current.ok) {
    throw new Error(`读取 PostgREST 配置失败（HTTP ${current.status}）：${describe(current.body)}`);
  }
  const before = String(current.body?.db_schema ?? '');
  const after = withOpsSchema(before);
  const needsSchema = before !== after;
  log(`暴露 schema：现在 "${before}"${needsSchema ? ` → "${after}"` : '（已含 ops）'}`);

  // 先看现状，再决定要不要写：重复执行时应当什么都没发生。
  const [pre] = await runSql({
    fetchImpl,
    token,
    projectRef,
    query: VERIFY_SQL,
  });
  log(
    `现状：权限 ${pre?.permissions} 条 / 角色 ${pre?.roles} 个 / 超管已授权 ${pre?.super_admin_permissions} 项 / 有效运营人员 ${pre?.active_operators} 人`,
  );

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
    log('已更新 PostgREST 暴露 schema，等待生效…');
    // 平台改配置到 PostgREST 生效有秒级延迟，给一次短等待再校验。
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const check = await fetchImpl(`${API_BASE}/projects/${projectRef}/postgrest`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const confirmed = await check.json();
    if (!String(confirmed?.db_schema ?? '').includes('ops')) {
      throw new Error(`PostgREST 配置未生效：db_schema=${confirmed?.db_schema}`);
    }
  }

  await runSql({ fetchImpl, token, projectRef, query: buildSeedSql(email, displayName) });
  log('已写入权限目录 / 超管角色 / 运营账号绑定（幂等，重复执行不会重复插入）。');

  const [after_] = await runSql({ fetchImpl, token, projectRef, query: VERIFY_SQL });
  log(
    `完成：权限 ${after_.permissions} 条 / 角色 ${after_.roles} 个 / 超管已授权 ${after_.super_admin_permissions} 项 / ` +
      `有效运营人员 ${after_.active_operators} 人 / 超管绑定 ${after_.super_admin_bindings} 条`,
  );
  return { needsSchema, before, after, pre, post: after_ };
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
