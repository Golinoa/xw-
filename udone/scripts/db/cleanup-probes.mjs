// 清理联调/探针留在生产库里的线索数据。
//
// 为什么需要它：`public.leads` 没有给 anon / authenticated / service_role 任何 DELETE 授权
// （42501），PostgREST 删不掉，只能走 Management API 的 SQL 通道。而「我自己造的测试数据
// 不该留在生产库里」是硬要求，所以给它一个固定的、有边界的语句：
//   只按名单里的名字 + 最近 2 天创建 才删，不做模糊匹配、不碰别的表。
//
// 用法：
//   node scripts/db/cleanup-probes.mjs            # 只读：列出将被删除的行
//   node scripts/db/cleanup-probes.mjs --apply    # 执行删除并复核
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

/** 探针用的线索名。新增探针时把名字加到这里，别写成模糊匹配。 */
export const PROBE_LEAD_NAMES = ['复现测试线索', '仅填一半'];

function quoteList(names) {
  return names.map((name) => `'${name.replace(/'/g, "''")}'`).join(', ');
}

export function buildListSql(names = PROBE_LEAD_NAMES) {
  return `select id, name, created_at from public.leads
where name in (${quoteList(names)})
  and created_at > now() - interval '2 days'
order by created_at`;
}

export function buildDeleteSql(names = PROBE_LEAD_NAMES) {
  return `delete from public.leads
where name in (${quoteList(names)})
  and created_at > now() - interval '2 days'
returning id, name`;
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

export async function cleanupProbeLeads({
  token,
  projectRef,
  names = PROBE_LEAD_NAMES,
  apply = false,
  fetchImpl = globalThis.fetch,
  log = console.log,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');

  const found = await runSql({
    fetchImpl,
    token,
    projectRef,
    query: buildListSql(names),
  });
  log(`命中 ${found.length} 条探针线索：${found.map((row) => row.name).join('、') || '（无）'}`);
  if (found.length === 0) return { found: [], deleted: [] };
  if (!apply) {
    log('只读模式：未删除。确认后加 --apply。');
    return { found, deleted: [] };
  }

  const deleted = await runSql({ fetchImpl, token, projectRef, query: buildDeleteSql(names) });
  log(`已删除 ${deleted.length} 条。`);

  const remaining = await runSql({
    fetchImpl,
    token,
    projectRef,
    query: buildListSql(names),
  });
  if (remaining.length > 0) {
    throw new Error(`删除后仍剩 ${remaining.length} 条，可能存在外键阻塞，需人工确认`);
  }
  return { found, deleted };
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    await cleanupProbeLeads({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
      apply: process.argv.includes('--apply'),
    });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
