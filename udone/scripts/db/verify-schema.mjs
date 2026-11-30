// 线上库结构体检：一条固定 SQL，只看数量，不改任何东西。
//
// 用途：迁移应用完（或以后每次发布前）确认「表/视图/函数/RLS 策略/迁移历史」与预期一致，
// 而不是只信 apply 脚本自己打印的日志。SQL 是写死的，不接受外部输入。
//
// 用法：node scripts/db/verify-schema.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

export const VERIFY_SQL = `
select
  (select count(*) from pg_tables where schemaname = 'public') as public_tables,
  (select count(*) from pg_tables where schemaname = 'ops') as ops_tables,
  (select count(*) from pg_views where schemaname in ('public', 'ops')) as views,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'ops')) as routines,
  (select count(*) from pg_policies where schemaname in ('public', 'ops')) as policies,
  (select count(*) from pg_tables where schemaname in ('public', 'ops') and rowsecurity) as tables_with_rls,
  (select count(*) from supabase_migrations.schema_migrations) as migration_rows
`;

export async function verifySchema({ token, projectRef, fetchImpl = globalThis.fetch } = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');
  const response = await fetchImpl(`${API_BASE}/projects/${projectRef}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: VERIFY_SQL }),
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
      `体检 SQL 失败（HTTP ${response.status}）：${JSON.stringify(body).slice(0, 300)}`,
    );
  }
  const row = Array.isArray(body) ? (body[0] ?? {}) : {};
  return row;
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    const row = await verifySchema({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
    });
    for (const [key, value] of Object.entries(row)) {
      console.log(`${key} = ${value}`);
    }
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
