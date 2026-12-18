// 线上核对「服务有效期」的数据来源到底缺哪一环。
//
// get_my_profile() 把 ops.tenant_mappings、ops.customers、ops.subscriptions 联起来取服务到期日；
// 线上实测返回 service_status='none'、service_ends_on=null，而这有三种完全不同的原因：
//   1) 这家租户压根没有 tenant_mappings 记录（运营端没建映射）
//   2) 有映射但 mapping_status <> 'active'（pending/suspended/terminated）
//   3) 映射 active 但 ops.subscriptions 里没有 active/suspended/expired 的订阅行
// 猜不出来，只能读一眼。这个是只读探针，不写任何数据。
//
// 用法：node scripts/db/probe-service-period.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF、TARGET_ORGANIZATION_ID
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

/** ops.tenant_mappings 里这家租户的全部映射（不按状态过滤，否则就看不到 2) 这种情况）。 */
export function buildMappingSql(organizationId) {
  return `select
  m.id as mapping_id,
  m.customer_id,
  m.mapping_status,
  m.udone_organization_id,
  m.created_at,
  c.customer_no,
  c.name as customer_name,
  c.status as customer_status
from ops.tenant_mappings as m
left join ops.customers as c on c.id = m.customer_id
where m.udone_organization_id = '${organizationId}'
order by m.created_at desc`;
}

/** 映射命中的那些客户身上的订阅行，含区间与状态。 */
export function buildSubscriptionSql(organizationId) {
  return `select
  s.id as subscription_id,
  s.customer_id,
  s.starts_on,
  s.ends_on,
  s.status
from ops.subscriptions as s
where s.customer_id in (
  select m.customer_id from ops.tenant_mappings as m
  where m.udone_organization_id = '${organizationId}'
)
order by s.ends_on desc nulls last`;
}

/** 邀请列表用到的列是否都在（accepted_at 是 20261218000002 补上的）。 */
export function buildInvitationColumnSql() {
  return `select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'organization_invitations'
order by ordinal_position`;
}

async function runSql({ fetchImpl, token, projectRef, query }) {
  const response = await fetchImpl(`${API_BASE}/projects/${projectRef}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`sql query failed (${response.status}): ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : [];
}

async function main({ fetchImpl = fetch, env = process.env } = {}) {
  const token = env.SUPABASE_ACCESS_TOKEN;
  const projectRef = env.PROJECT_REF;
  const organizationId = env.TARGET_ORGANIZATION_ID;
  if (!token || !projectRef || !organizationId) {
    throw new Error('SUPABASE_ACCESS_TOKEN、PROJECT_REF、TARGET_ORGANIZATION_ID 都是必需的');
  }
  const mappings = await runSql({
    fetchImpl,
    token,
    projectRef,
    query: buildMappingSql(organizationId),
  });
  const subscriptions = await runSql({
    fetchImpl,
    token,
    projectRef,
    query: buildSubscriptionSql(organizationId),
  });
  const columns = await runSql({
    fetchImpl,
    token,
    projectRef,
    query: buildInvitationColumnSql(),
  });
  console.log(
    JSON.stringify(
      {
        organization_id: organizationId,
        tenant_mappings: mappings,
        subscriptions,
        invitation_columns: columns.map((column) => column.column_name),
      },
      null,
      2,
    ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
