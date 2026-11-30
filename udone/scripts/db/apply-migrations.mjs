// 通过 Supabase Management API 把本地迁移增量应用到线上项目。
//
// 为什么不用 `supabase db push`：它要一条含密码的 DB 连接串，而密码只在 Supabase
// 控制台可见。Management API 的 `POST /v1/projects/{ref}/database/migrations` 能用
// access token 直接应用一条迁移并写入迁移历史，效果与 db push 一致。
//
// 只做增量：本地有、线上没有的才提交。不 reset / 不 seed / 不 truncate / 不 drop。
//
// 用法：
//   node scripts/db/apply-migrations.mjs --dry-run   # 只列待应用，不写库（默认）
//   node scripts/db/apply-migrations.mjs --apply     # 按版本号顺序逐条应用
// 环境变量：SUPABASE_ACCESS_TOKEN（必填）、PROJECT_REF（必填）
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API_BASE = 'https://api.supabase.com/v1';
const MIGRATIONS_DIR = fileURLToPath(new URL('../../supabase/migrations', import.meta.url));

// 迁移文件名必须是 `<14 位版本号>_<小写名>.sql`，否则版本比较会静默错序。
const FILE_PATTERN = /^(\d{14})_([a-z0-9_]+)\.sql$/;

export function parseMigrationFile(file) {
  const matched = FILE_PATTERN.exec(file);
  return matched ? { version: matched[1], name: matched[2], file } : null;
}

/** 读本地迁移目录，按版本号升序返回；任何不符合命名的 .sql 都算配置错误。 */
export function readLocalMigrations(dir = MIGRATIONS_DIR) {
  const files = readdirSync(dir).filter((file) => file.endsWith('.sql'));
  const migrations = [];
  const invalid = [];
  for (const file of files) {
    const parsed = parseMigrationFile(file);
    if (parsed) migrations.push(parsed);
    else invalid.push(file);
  }
  if (invalid.length > 0) {
    throw new Error(`迁移文件名不符合 <版本号>_<名称>.sql：${invalid.join(', ')}`);
  }
  const seen = new Set();
  for (const migration of migrations) {
    if (seen.has(migration.version)) {
      throw new Error(`迁移版本号重复：${migration.version}`);
    }
    seen.add(migration.version);
  }
  migrations.sort((a, b) => a.version.localeCompare(b.version));
  return migrations;
}

/** 本地与线上的差集。orphaned = 线上有、本地没有，说明仓库落后于线上，要报出来。 */
export function computePlan(localMigrations, appliedVersions) {
  const applied = new Set(appliedVersions);
  const local = new Set(localMigrations.map((migration) => migration.version));
  return {
    pending: localMigrations.filter((migration) => !applied.has(migration.version)),
    orphaned: appliedVersions.filter((version) => !local.has(version)),
  };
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
  if (typeof body === 'string') return body.slice(0, 300);
  if (body && typeof body === 'object') return JSON.stringify(body).slice(0, 300);
  return String(body);
}

// 403 的实际含义几乎都是「token 有效但没勾这项权限」，直接把该勾的名字打出来，
// 否则用户只看到一句权限不足，不知道要改什么。
// 注意：API 里的权限名（database_migrations_read）和 Dashboard 里显示的标签不一样，
// 只说 API 名会让人在界面上找不到 —— 两套名字都给。
const PERMISSION_UI_LABELS = {
  database_migrations_read: 'Dashboard → Database 分组里的 Migrations，选 Read only',
  database_migrations_write: 'Dashboard → Database 分组里的 Migrations，选 Read and write',
};

function permissionHint(body) {
  const missing = body?.error?.missing_permissions;
  if (!Array.isArray(missing) || missing.length === 0) return '';
  const labels = missing.map((name) => PERMISSION_UI_LABELS[name]).filter(Boolean);
  const suffix =
    labels.length > 0
      ? `界面上的位置：${labels.join('；')}。`
      : '去 Supabase 账号设置 → Access Tokens 勾上该权限。';
  return (
    ` token 缺少权限：${missing.join(', ')}。${suffix}` +
    '新建 token 后覆盖 GitHub secret SUPABASE_ACCESS_TOKEN 再重跑。'
  );
}

async function listAppliedVersions(fetchImpl, token, projectRef) {
  const listed = await callApi(fetchImpl, token, `/projects/${projectRef}/database/migrations`);
  if (!listed.ok) {
    throw new Error(
      `读取线上迁移列表失败（HTTP ${listed.status}）：${describe(listed.body)}${permissionHint(listed.body)}`,
    );
  }
  if (!Array.isArray(listed.body)) {
    throw new Error(`迁移列表响应不是数组：${describe(listed.body)}`);
  }
  return listed.body.map((row) => String(row.version ?? '')).filter(Boolean);
}

/**
 * 主流程。mode='dry-run' 只读；mode='apply' 逐条提交。
 * 返回 { pending, applied, total, orphaned }，失败时抛错且已提交的条数如实记录。
 */
export async function applyMigrations({
  mode = 'dry-run',
  token,
  projectRef,
  migrationsDir = MIGRATIONS_DIR,
  fetchImpl = globalThis.fetch,
  log = console.log,
} = {}) {
  if (!token) throw new Error('缺少 SUPABASE_ACCESS_TOKEN');
  if (!projectRef) throw new Error('缺少 PROJECT_REF');

  const localMigrations = readLocalMigrations(migrationsDir);
  const appliedVersions = await listAppliedVersions(fetchImpl, token, projectRef);
  const { pending, orphaned } = computePlan(localMigrations, appliedVersions);

  log(`本地迁移 ${localMigrations.length} 条，线上已应用 ${appliedVersions.length} 条。`);
  if (orphaned.length > 0) {
    log(`注意：线上有 ${orphaned.length} 条本地不存在的迁移：${orphaned.join(', ')}`);
  }
  if (pending.length === 0) {
    log('没有待应用的迁移。');
    return { pending, applied: [], total: localMigrations.length, orphaned };
  }
  log(`待应用 ${pending.length} 条：${pending.map((m) => m.version).join(', ')}`);

  if (mode !== 'apply') {
    log('dry-run：未写库。确认无误后用 --apply 执行。');
    return { pending, applied: [], total: localMigrations.length, orphaned };
  }

  const applied = [];
  for (const migration of pending) {
    const query = readFileSync(join(migrationsDir, migration.file), 'utf8');
    if (query.trim() === '') {
      throw new Error(`迁移文件为空：${migration.file}`);
    }
    const result = await callApi(fetchImpl, token, `/projects/${projectRef}/database/migrations`, {
      method: 'POST',
      headers: { 'Idempotency-Key': migration.version },
      body: JSON.stringify({ name: migration.name, query }),
    });
    if (!result.ok) {
      throw new Error(
        `应用 ${migration.file} 失败（HTTP ${result.status}）：${describe(result.body)}` +
          `${permissionHint(result.body)}；` +
          `已成功 ${applied.length}/${pending.length} 条，修复后重跑会从断点继续。`,
      );
    }
    applied.push(migration.version);
    log(`应用 ${migration.version}_${migration.name}（${applied.length}/${pending.length}）`);
  }

  // 用线上列表复核一次，避免「HTTP 200 但历史没写进去」被当成成功。
  const after = new Set(await listAppliedVersions(fetchImpl, token, projectRef));
  const missing = applied.filter((version) => !after.has(version));
  if (missing.length > 0) {
    throw new Error(`接口返回成功但线上迁移历史仍缺：${missing.join(', ')}`);
  }
  log(`完成：本次应用 ${applied.length} 条，线上共 ${after.size} 条。`);
  return { pending, applied, total: localMigrations.length, orphaned };
}

function parseArgs(argv) {
  const mode = argv.includes('--apply') ? 'apply' : 'dry-run';
  if (argv.includes('--apply') && argv.includes('--dry-run')) {
    throw new Error('--apply 与 --dry-run 不能同时使用');
  }
  return { mode };
}

// Windows 上 argv[1] 是 `D:\...`，直接拼 `file://` 会解析错，必须走 pathToFileURL。
const isCli =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isCli) {
  try {
    const { mode } = parseArgs(process.argv.slice(2));
    await applyMigrations({
      mode,
      token: process.env.SUPABASE_ACCESS_TOKEN,
      projectRef: process.env.PROJECT_REF,
    });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
