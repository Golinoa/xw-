#!/usr/bin/env node
/**
 * 契约测试覆盖门禁。
 *
 * 契约 key（ROUTES.<key> / OPS_ROUTES.<key>）必须能在某个测试文件里找到至少一种断言入口：
 *   1. 直接引用 key：ROUTES.<key> / OPS_ROUTES.<key>；
 *   2. 路径字面量命中：测试里的 '/api/...' 字符串与契约路径逐段匹配（:param 段任意非空），
 *      静态段优先——若字面量本身就是另一条静态路由，不再算作参数路由的命中。
 *
 * 退出码：0 全部覆盖；1 有未覆盖且不在基线文件里。
 * 基线：contract-test-coverage.baseline.txt（每行一个 key，注释用 #），存量豁免。
 * 用法：node scripts/contract-test-coverage.mjs [--json] [--write-baseline]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const U = process.env.OMS_ROOT
  ? path.join(path.resolve(process.env.OMS_ROOT), 'udone')
  : path.resolve(HERE, '..');
const BASELINE_FILE =
  process.env.CONTRACT_TEST_COVERAGE_BASELINE ??
  path.join(HERE, 'contract-test-coverage.baseline.txt');
const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'test-results',
  '.wrangler-tmp-clean',
  '.probe-junction',
  '.turbo',
]);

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

function readCatalog() {
  const src = fs.readFileSync(path.join(U, 'packages/contracts/src/routes.ts'), 'utf8');
  const pattern =
    /^ {2}([A-Za-z0-9_]+): defineRoute\(\{\s*\n\s*method: '([A-Z]+)',\s*\n\s*path: '([^']+)'/gm;
  return [...src.matchAll(pattern)].map((m) => ({ key: m[1], method: m[2], path: m[3] }));
}

function readTests() {
  const files = walk(U).filter((f) => /\.(test|spec)\.(ts|tsx|mjs)$/.test(f));
  return files.map((f) => ({ file: f, text: fs.readFileSync(f, 'utf8') }));
}

function pathLiterals(text) {
  const out = new Set();
  for (const m of text.matchAll(/['"`](\/api\/[^'"`\s]*)['"`]/g)) out.add(m[1]);
  return out;
}

function matchByLiteral(route, literals, staticPaths) {
  const rs = route.path.split('/');
  for (const lit of literals) {
    const segs = lit.split('?')[0].split('/');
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
    if (rs.some((s) => s.startsWith(':')) && staticPaths.has(lit.split('?')[0])) continue;
    return true;
  }
  return false;
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_FILE)) return new Set();
  const keys = new Set();
  for (const raw of fs.readFileSync(BASELINE_FILE, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    keys.add(line.split(/\s+/)[0]);
  }
  return keys;
}

function analyze() {
  const catalog = readCatalog();
  const tests = readTests();
  const corpus = tests.map((t) => t.text).join('\n');
  const staticPaths = new Set(
    catalog.filter((r) => !r.path.includes(':')).map((r) => r.path.split('?')[0]),
  );
  const literals = pathLiterals(corpus);
  const covered = [];
  const uncovered = [];
  for (const r of catalog) {
    const keyHit = new RegExp('(?:OPS_)?ROUTES\\.' + r.key + '\\b').test(corpus);
    if (keyHit || matchByLiteral(r, literals, staticPaths)) covered.push(r);
    else uncovered.push(r);
  }
  return { catalog, covered, uncovered, testFileCount: tests.length };
}

const args = process.argv.slice(2);
const { catalog, covered, uncovered, testFileCount } = analyze();
const baseline = readBaseline();
const fresh = uncovered.filter((r) => !baseline.has(r.key));
const stale = [...baseline].filter((key) => !uncovered.some((r) => r.key === key));

if (args.includes('--write-baseline')) {
  const lines = [
    '# 契约测试覆盖基线（存量豁免）。每行一个契约 key；新增未覆盖端点必须先补测试或说明原因。',
  ];
  for (const r of uncovered) lines.push(r.key);
  fs.writeFileSync(BASELINE_FILE, lines.join('\n') + '\n');
  console.log('已写入基线：' + BASELINE_FILE + '（' + uncovered.length + ' 条）');
  process.exit(0);
}

const report = {
  catalog: catalog.length,
  covered: covered.length,
  uncovered: uncovered.length,
  fresh: fresh.map((r) => ({ key: r.key, method: r.method, path: r.path })),
  stale: stale,
  testFileCount,
};

if (args.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    '契约测试覆盖：' +
      covered.length +
      '/' +
      catalog.length +
      '（测试文件 ' +
      testFileCount +
      ' 个）',
  );
  if (fresh.length) {
    console.log('新增未覆盖（不在基线内）：');
    for (const r of fresh) console.log('  - ' + r.key + ' ' + r.method + ' ' + r.path);
  }
  if (stale.length) {
    console.log('基线中已不再未覆盖（可删除基线行）：');
    for (const key of stale) console.log('  - ' + key);
  }
}

process.exit(fresh.length > 0 ? 1 : 0);
