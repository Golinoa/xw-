// 诊断 SUPABASE_ACCESS_TOKEN 到底能调哪些 Management API。
//
// 由来：`apply-migrations.mjs` 在 GitHub Actions 里连红两轮，先报「端点不存在」再报
// `403 Missing required permission(s): database_migrations_read`。Supabase 的
// access token 是**按权限勾选**的，报错只说缺哪一项，不告诉你还有哪条路能走。
// 本脚本对每个候选端点发一次**只读**请求，把状态码与缺的权限名列出来，
// 用来判断「是换个 token，还是换传输方式」。
//
// 只读性：唯一的 POST 是 `/database/query` 且语句固定为 `select 1`，不写任何数据。
//
// 用法：node scripts/db/probe-token.mjs
// 环境变量：SUPABASE_ACCESS_TOKEN（必填）、PROJECT_REF（必填）
import { pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';

// 每条探针标注「要它干嘛」，避免以后有人把它当无用代码删掉。
export function probeTargets(projectRef) {
  return [
    {
      id: 'project',
      purpose: 'token 是否有效（能读项目元数据）',
      method: 'GET',
      path: `/projects/${projectRef}`,
    },
    {
      id: 'migrations-read',
      purpose: '列迁移历史（apply-migrations 的差分依据）',
      method: 'GET',
      path: `/projects/${projectRef}/database/migrations`,
    },
    {
      id: 'query',
      purpose: '直接执行 SQL（迁移的备用传输方式）',
      method: 'POST',
      path: `/projects/${projectRef}/database/query`,
      body: { query: 'select 1 as ok' },
    },
  ];
}

function missingPermissions(body) {
  const missing = body?.error?.missing_permissions;
  return Array.isArray(missing) ? missing : [];
}

/** 依次打每条探针，返回 [{ id, purpose, status, ok, missing, detail }]，不抛错。 */
export async function probeToken({ token, projectRef, fetchImpl = globalThis.fetch } = {}) {
  const results = [];
  for (const target of probeTargets(projectRef)) {
    const init = {
      method: target.method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    };
    if (target.body !== undefined) init.body = JSON.stringify(target.body);

    const response = await fetchImpl(`${API_BASE}${target.path}`, init);
    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    results.push({
      id: target.id,
      purpose: target.purpose,
      status: response.status,
      ok: response.ok,
      missing: missingPermissions(body),
      detail: (typeof body === 'string' ? body : (JSON.stringify(body) ?? '')).slice(0, 200),
    });
  }
  return results;
}

/**
 * 结论：能列迁移历史 ⇒ 现有脚本就能跑；只能执行 SQL ⇒ 走 query 传输；
 * 两个都不行 ⇒ 必须换 token。
 */
export function summarize(results) {
  const byId = new Map(results.map((result) => [result.id, result]));
  const canReadMigrations = byId.get('migrations-read')?.ok === true;
  const canQuery = byId.get('query')?.ok === true;
  if (canReadMigrations) return 'migrations-api';
  if (canQuery) return 'query-api';
  return 'blocked';
}

function formatResults(results) {
  const conclusion = summarize(results);
  const lines = results.map(
    (result) =>
      `  ${result.ok ? 'OK  ' : 'FAIL'} ${result.status}  ${result.id.padEnd(16)} ${result.purpose}` +
      (result.missing.length > 0 ? `（缺 ${result.missing.join(', ')}）` : ''),
  );
  const verdict = {
    'migrations-api': '可以直接用 apply-migrations.mjs 的默认传输。',
    'query-api': '迁移历史读不到，但能执行 SQL ⇒ 可改用 query 传输。',
    blocked:
      '两条路都走不通：需要换一个勾了 database_migrations_read/write 的 token。' +
      '（Supabase 账号设置 → Access Tokens，覆盖 GitHub secret SUPABASE_ACCESS_TOKEN）',
  }[conclusion];
  return `${lines.join('\n')}\n结论：${verdict}`;
}

// Windows 上 argv[1] 是 `D:\...`，直接拼 `file://` 会解析错，必须走 pathToFileURL。
const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const projectRef = process.env.PROJECT_REF;
  if (!token || !projectRef) {
    console.error('::error::缺少 SUPABASE_ACCESS_TOKEN 或 PROJECT_REF');
    process.exitCode = 1;
  } else {
    const results = await probeToken({ token, projectRef });
    console.log(formatResults(results));
    if (summarize(results) === 'blocked') process.exitCode = 1;
  }
}
