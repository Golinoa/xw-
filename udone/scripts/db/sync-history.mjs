// 把线上迁移历史里「执行时间戳版本号」改写成本地文件名版本号。
//
// 为什么需要它：Management API 的 `POST /database/migrations` 只接受 {query, name}，
// 版本号由服务端按「执行的时刻」生成（例如 20261130152333），而我们本地文件名是
// 20261119000005_crm_leads.sql。结果是 SQL 全执行了、历史也写了，但两边版本号对不上：
// 差异比较会认为 57 条仍未应用，`supabase db push` 也会重复执行。
//
// 对齐依据（两条，任一对上即可，且必须唯一）：
//   1. 行的 idempotency_key 等于本地版本号（本项目的 apply 脚本提交时就是这么带的）；
//   2. 行的 name 等于本地文件名去掉版本号的那段。
// 只要有一条对不上或出现一对多，就整批拒绝写入 —— 宁可停下来说明，也不猜。
//
// 用法：
//   node scripts/db/sync-history.mjs            # 只读：打印对照表
//   node scripts/db/sync-history.mjs --write    # 执行 UPDATE 并复核
// 环境变量：SUPABASE_ACCESS_TOKEN、PROJECT_REF
import { pathToFileURL } from 'node:url';

import { readLocalMigrations } from './apply-migrations.mjs';

const API_BASE = 'https://api.supabase.com/v1';

async function runQuery(fetchImpl, token, projectRef, query) {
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

export async function readHistory(fetchImpl, token, projectRef) {
  const rows = await runQuery(
    fetchImpl,
    token,
    projectRef,
    'select version, name, idempotency_key from supabase_migrations.schema_migrations order by version',
  );
  return rows.map((row) => ({
    version: String(row.version ?? ''),
    name: row.name == null ? '' : String(row.name),
    idempotencyKey: row.idempotency_key == null ? '' : String(row.idempotency_key),
  }));
}

/**
 * 计算「哪些行需要改版本号」。返回 { renames, unmatched, conflicts }：
 * unmatched = 找不到对应的本地迁移；conflicts = 多个行映射到同一个本地版本。
 */
export function buildPlan(rows, localMigrations) {
  const localVersions = new Set(localMigrations.map((migration) => migration.version));
  const byName = new Map();
  const byVersion = new Map();
  for (const migration of localMigrations) {
    byName.set(migration.name, migration);
    byVersion.set(migration.version, migration);
  }

  const renames = [];
  const unmatched = [];
  for (const row of rows) {
    if (localVersions.has(row.version)) continue;
    const candidate =
      (row.idempotencyKey && byVersion.get(row.idempotencyKey)) ||
      (row.name && byName.get(row.name));
    if (!candidate) {
      unmatched.push(row);
      continue;
    }
    renames.push({ from: row.version, to: candidate.version, name: candidate.name });
  }

  const usedTargets = new Map();
  const conflicts = [];
  for (const rename of renames) {
    if (usedTargets.has(rename.to)) {
      conflicts.push({ to: rename.to, from: usedTargets.get(rename.to), also: rename.from });
    } else {
      usedTargets.set(rename.to, rename.from);
    }
  }
  return { renames, unmatched, conflicts };
}

/** 引用值进 SQL 前先卡格式，避免把错误数据拼进语句。 */
function sqlLiteral(value) {
  if (!/^[A-Za-z0-9_]+$/.test(value)) {
    throw new Error(`拒绝拼接非白名单字符：${value}`);
  }
  return `'${value}'`;
}

export async function syncHistory({
  token,
  projectRef,
  migrationsDir,
  fetchImpl = globalThis.fetch,
  write = false,
  log = console.log,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');

  const localMigrations = readLocalMigrations(migrationsDir);
  const rows = await readHistory(fetchImpl, token, projectRef);
  const { renames, unmatched, conflicts } = buildPlan(rows, localMigrations);

  log(`本地迁移 ${localMigrations.length} 条，线上历史 ${rows.length} 条。`);
  log(`版本号需要改写 ${renames.length} 条。`);
  for (const rename of renames) {
    log(`  ${rename.from} -> ${rename.to}  (${rename.name})`);
  }
  if (unmatched.length > 0) {
    log(`无法对应到本地迁移 ${unmatched.length} 条：`);
    for (const row of unmatched) log(`  ${row.version}  name=${row.name || '(空)'}`);
  }
  if (conflicts.length > 0) {
    log(`多条线上历史指向同一个本地版本 ${conflicts.length} 处：`);
    for (const conflict of conflicts) {
      log(`  -> ${conflict.to}  来自 ${conflict.from} 与 ${conflict.also}`);
    }
  }

  // 有任何一个对不上就不写：这种情况下强行改只会制造更难查的历史。
  if (unmatched.length > 0 || conflicts.length > 0) {
    throw new Error('存在无法唯一对应的历史行，已停止（未写入任何改动）。');
  }
  if (renames.length === 0) {
    log('版本号已经与本地一致，无需改动。');
    return { renames };
  }
  if (!write) {
    log('只读模式：未写入。确认对照表无误后加 --write 执行。');
    return { renames };
  }

  for (const rename of renames) {
    await runQuery(
      fetchImpl,
      token,
      projectRef,
      `update supabase_migrations.schema_migrations set version = ${sqlLiteral(rename.to)} where version = ${sqlLiteral(rename.from)} returning version`,
    );
  }

  const after = await readHistory(fetchImpl, token, projectRef);
  const missing = localMigrations
    .map((migration) => migration.version)
    .filter((version) => !after.some((row) => row.version === version));
  if (missing.length > 0) {
    throw new Error(`改写后仍缺这些本地版本：${missing.join(', ')}`);
  }
  log(`完成：线上历史 ${after.length} 条，本地 ${localMigrations.length} 条已全部对应。`);
  return { renames };
}

const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    await syncHistory({
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
      write: process.argv.includes('--write'),
    });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
