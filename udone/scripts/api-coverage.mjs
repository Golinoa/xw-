#!/usr/bin/env node
/**
 * 接口契约覆盖门禁（审计计划阶段 1）。
 *
 * 对账三方：契约（packages/contracts/src/routes.ts）→ 后端实现 → 前端调用方。
 *   1. 契约每条端点必须在后端被 ROUTES.<key> / OPS_ROUTES.<key> 引用（实现）；
 *   2. 契约每条端点必须能在 admin-clean 或 admin 前端源码里找到调用点：
 *      - 按 key：`.call('<key>')` / `.invoke('<key>')` / `ROUTES.<key>`；
 *      - 按路径：把源码里的字符串/模板字面量归一化（${xxxPrefix} → /api/v1/ops，
 *        其余 ${...} → :param，/v1/ops → /api/v1/ops，去 query），与契约路径逐段匹配，
 *        静态段优先（字面量本身是另一条静态路由时不算参数路由命中）。
 *      测试文件与 dev-stub/fixtures/mock/__stub__ 文件不算调用方。
 *   3. 没有前端调用方的端点即「死端点」，必须在白名单 known-unused.txt 里写明原因：
 *      每行 `<key>  <原因>`（# 开头为注释），原因不得为空。
 *
 * 退出码：0 = 无实现缺口且所有死端点都有带原因的白名单；1 = 有新增死端点/缺原因/无实现。
 * 用法：node scripts/api-coverage.mjs [--json]
 *      node scripts/api-coverage.mjs --self-test
 * 环境：OMS_ROOT 指向仓库根（默认脚本上两级，即 udone 的父目录）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.OMS_ROOT
  ? path.resolve(process.env.OMS_ROOT)
  : path.resolve(HERE, '../..');
const U = path.join(REPO_ROOT, 'udone');
const WHITELIST_FILE = process.env.KNOWN_UNUSED_FILE ?? path.join(HERE, 'known-unused.txt');
const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'test-results',
  '.wrangler-tmp-clean',
  '.probe-junction',
  '.turbo',
  'coverage',
]);
const STUB_RE = /(dev-stub|fixtures|mock|__stub__)/;
const FRONTEND_DIRS = [
  path.join(REPO_ROOT, 'admin-clean/apps/web-antd/src'),
  path.join(REPO_ROOT, 'admin/apps/web-antd/src'),
];
const ROUTE_RE =
  /^ {2}([A-Za-z0-9_]+): defineRoute\(\{\s*\n\s*method: '([A-Z]+)',\s*\n\s*path: '([^']+)'/gm;

export function parseCatalog(src) {
  return [...src.matchAll(ROUTE_RE)].map((m) => ({ key: m[1], method: m[2], path: m[3] }));
}

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export function normalizeLiteral(raw) {
  let s = raw.split('?')[0];
  s = s.replace(/\$\{[^}]*prefix[^}]*\}/gi, '/api/v1/ops');
  s = s.replace(/\$\{[^}]*\}/g, ':param');
  if (s.startsWith('/v1/ops')) s = '/api' + s;
  if (!s.startsWith('/api/')) return null;
  return s;
}

/** 逐段匹配；静态段优先：字面量本身是另一条静态路由时，不算参数路由命中。 */
export function matchByLiteral(route, literals, staticPaths) {
  const rs = route.path.split('/');
  for (const lit of literals) {
    const segs = lit.split('/');
    if (segs.length !== rs.length) continue;
    let ok = true;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].startsWith(':')) {
        if (!segs[i]) {
          ok = false;
          break;
        }
      } else if (segs[i] !== rs[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (rs.some((s) => s.startsWith(':')) && staticPaths.has(lit)) continue;
    return true;
  }
  return false;
}

export function collectFrontendUsage(frontendDirs) {
  const keyHits = new Set();
  const literals = new Set();
  let fileCount = 0;
  for (const dir of frontendDirs) {
    for (const f of walk(dir)) {
      if (!/\.(ts|vue|tsx)$/.test(f)) continue;
      if (/\.(test|spec)\./.test(f)) continue;
      if (STUB_RE.test(path.basename(f))) continue;
      fileCount += 1;
      const t = fs.readFileSync(f, 'utf8');
      for (const m of t.matchAll(/\.(?:call|invoke)\(\s*['"`]([A-Za-z0-9_]+)['"`]/g))
        keyHits.add(m[1]);
      for (const m of t.matchAll(/\b(?:OPS_)?ROUTES\.([A-Za-z0-9_]+)/g)) keyHits.add(m[1]);
      for (const m of t.matchAll(/`([^`\n]*)`/g)) literals.add(m[1]);
      for (const m of t.matchAll(/'([^'\n\\]*)'/g)) literals.add(m[1]);
      for (const m of t.matchAll(/"([^"\n\\]*)"/g)) literals.add(m[1]);
    }
  }
  const normalized = new Set([...literals].map(normalizeLiteral).filter(Boolean));
  return { keyHits, literals: normalized, fileCount };
}

export function collectBackendImplementation(apiDir) {
  const keys = new Set();
  let fileCount = 0;
  for (const f of walk(apiDir)) {
    if (!/\.ts$/.test(f) || /\.(test|spec)\./.test(f)) continue;
    fileCount += 1;
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/\b(?:ROUTES|OPS_ROUTES)\.([A-Za-z0-9_]+)/g)) keys.add(m[1]);
  }
  return { keys, fileCount };
}

export function parseWhitelist(text) {
  const entries = new Map();
  const missingReason = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_]+)\s*[:\s]\s*(.*)$/);
    if (!m) {
      missingReason.push(line);
      continue;
    }
    const key = m[1];
    const reason = m[2].trim();
    if (!reason) missingReason.push(key);
    entries.set(key, reason);
  }
  return { entries, missingReason };
}

export function evaluate({ catalog, backendKeys, frontend, whitelist }) {
  const staticPaths = new Set(
    catalog.filter((r) => !r.path.includes(':')).map((r) => r.path.split('?')[0]),
  );
  const unimplemented = [];
  const dead = [];
  for (const r of catalog) {
    if (!backendKeys.has(r.key)) unimplemented.push(r);
    const called = frontend.keyHits.has(r.key) || matchByLiteral(r, frontend.literals, staticPaths);
    if (!called) dead.push(r);
  }
  const unlisted = dead.filter((r) => !whitelist.entries.has(r.key));
  const stale = [...whitelist.entries.keys()].filter((k) => !dead.some((r) => r.key === k));
  return { unimplemented, dead, unlisted, stale, missingReason: whitelist.missingReason };
}

function selfTest() {
  const assert = (cond, msg) => {
    if (!cond) {
      console.error('self-test 失败：' + msg);
      process.exitCode = 1;
    } else {
      console.log('ok  ' + msg);
    }
  };
  const catalog = [
    { key: 'listItems', method: 'GET', path: '/api/items' },
    { key: 'getItem', method: 'GET', path: '/api/items/:itemId' },
    { key: 'getSpecial', method: 'GET', path: '/api/items/special' },
    { key: 'getLead', method: 'GET', path: '/api/leads/:leadId' },
  ];
  const backendKeys = new Set(['listItems', 'getItem', 'getSpecial', 'getLead']);
  const frontend = {
    keyHits: new Set(['listItems']),
    literals: new Set(['/api/items/special']),
    fileCount: 1,
  };
  const res = evaluate({
    catalog,
    backendKeys,
    frontend,
    whitelist: { entries: new Map(), missingReason: [] },
  });
  assert(
    res.dead.some((r) => r.key === 'getItem'),
    '静态段优先：/api/items/special 不算 /api/items/:itemId 的调用',
  );
  assert(
    res.dead.some((r) => r.key === 'getLead'),
    '未调用的参数路由判为死端点',
  );
  assert(res.unlisted.length === res.dead.length, '白名单为空时所有死端点都算未登记');

  const whitelisted = evaluate({
    catalog,
    backendKeys,
    frontend,
    whitelist: { entries: new Map([['getItem', '预留']]), missingReason: [] },
  });
  assert(
    whitelisted.unlisted.every((r) => r.key !== 'getItem'),
    '已写白名单的死端点不再报红',
  );

  const parsed = parseWhitelist('# 注释\ngetItem  预留\ngetLead:\nbad-line\n');
  assert(parsed.missingReason.length === 2, '白名单缺少原因的条目被识别');
  assert(parsed.entries.get('getItem') === '预留', '白名单原因可解析');

  assert(normalizeLiteral('${OPS_API_PREFIX}/items') === '/api/v1/ops/items', '模板前缀归一化');
  assert(
    normalizeLiteral('${OPS_API_PREFIX}/items/${itemId}') === '/api/v1/ops/items/:param',
    '模板参数归一化',
  );
  assert(normalizeLiteral('/api/items?page=1') === '/api/items', '去掉查询串');

  const noImpl = evaluate({
    catalog,
    backendKeys: new Set(['listItems']),
    frontend,
    whitelist: { entries: new Map(), missingReason: [] },
  });
  assert(noImpl.unimplemented.length === 3, '后端未实现的端点被识别');
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  selfTest();
  process.exit(process.exitCode ?? 0);
}

const catalog = parseCatalog(
  fs.readFileSync(path.join(U, 'packages/contracts/src/routes.ts'), 'utf8'),
);
const backend = collectBackendImplementation(path.join(U, 'apps/api/src'));
const frontend = collectFrontendUsage(FRONTEND_DIRS);
const whitelist = fs.existsSync(WHITELIST_FILE)
  ? parseWhitelist(fs.readFileSync(WHITELIST_FILE, 'utf8'))
  : { entries: new Map(), missingReason: [] };
const result = evaluate({ catalog, backendKeys: backend.keys, frontend, whitelist });

const report = {
  catalog: catalog.length,
  backendImplemented: catalog.filter((r) => backend.keys.has(r.key)).length,
  frontendFiles: frontend.fileCount,
  dead: result.dead.map((r) => ({ key: r.key, method: r.method, path: r.path })),
  whitelisted: result.dead.filter((r) => whitelist.entries.has(r.key)).map((r) => r.key),
  unlisted: result.unlisted.map((r) => ({ key: r.key, method: r.method, path: r.path })),
  missingReason: result.missingReason,
  stale: result.stale,
  unimplemented: result.unimplemented.map((r) => ({ key: r.key, method: r.method, path: r.path })),
};

if (args.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    '接口契约覆盖：契约 ' +
      catalog.length +
      ' 条，后端实现 ' +
      report.backendImplemented +
      ' 条，前端源码 ' +
      frontend.fileCount +
      ' 个文件',
  );
  console.log(
    '前端无调用方（死端点）：' +
      result.dead.length +
      ' 条（白名单 ' +
      report.whitelisted.length +
      ' 条）',
  );
  for (const r of result.dead) {
    const reason = whitelist.entries.get(r.key);
    console.log(
      '  - ' +
        r.key +
        ' ' +
        r.method +
        ' ' +
        r.path +
        (reason ? '  [' + reason + ']' : '  <未登记>'),
    );
  }
  if (result.unimplemented.length) {
    console.log('后端无实现：');
    for (const r of result.unimplemented)
      console.log('  - ' + r.key + ' ' + r.method + ' ' + r.path);
  }
  if (result.missingReason.length) {
    console.log('白名单条目缺少原因：');
    for (const k of result.missingReason) console.log('  - ' + k);
  }
  if (result.stale.length) {
    console.log('白名单中已不再是死端点的条目（可清理）：');
    for (const k of result.stale) console.log('  - ' + k);
  }
}

const failed =
  result.unlisted.length > 0 || result.missingReason.length > 0 || result.unimplemented.length > 0;
process.exit(failed ? 1 : 0);
