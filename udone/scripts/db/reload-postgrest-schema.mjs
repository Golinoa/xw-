// 让 PostgREST 重新读取 schema 缓存。
//
// 背景：迁移是用 Management API 的 `database/query` 直接执行 SQL 的，函数建好了、
// 权限也给了（`has_function_privilege('authenticated', …)` 为 true），但 PostgREST
// 的 schema 缓存里没有它 —— 表现为 Worker 报 PGRST202 / 404「A required backend
// resource is missing」，线上功能整块不可用（2026-12-14 的批量删除进回收站就是这样）。
//
// 用法：node scripts/db/reload-postgrest-schema.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

/** Supabase 官方的缓存刷新通道：监听 pgrst 频道里的 reload schema 通知。 */
export const RELOAD_SQL = "notify pgrst, 'reload schema'";

export async function reloadPostgrestSchema({
  token,
  projectRef,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');
  const url = API_BASE + '/projects/' + projectRef + '/database/query';
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: RELOAD_SQL }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error('刷新 schema 缓存失败（HTTP ' + response.status + '）：' + text.slice(0, 300));
  }
  return true;
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    await reloadPostgrestSchema({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
    });
    console.log('PostgREST schema cache reload notified');
  } catch (error) {
    console.error('::error::' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
