// 从 @erp/contracts 的响应 schema 自动生成合法桩数据，供本地预览 mock API 使用。
// 生成后用每个 schema 自身 safeParse 自检，坏桩直接抛错，不产出文件。
import { createRequire, createRequire as createTopRequire } from 'node:module';
const topRequire = createTopRequire(import.meta.url);
const { build } = topRequire('D:/Coding/ERP/admin-clean/node_modules/esbuild');
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const OUT = 'D:/Coding/ERP/scripts/mock-fixtures.json';

const bundle = await build({
  entryPoints: ['D:/Coding/ERP/udone/packages/contracts/src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logLevel: 'silent',
});
const cjsPath = join('D:/Coding/ERP/scripts', `.fixture-bundle-${Date.now()}.cjs`);
writeFileSync(cjsPath, bundle.outputFiles[0].text);
const moduleRequire = createRequire(cjsPath);
let ROUTES;
try {
  ({ ROUTES } = moduleRequire(cjsPath));
} finally {
  unlinkSync(cjsPath);
}

let uuidCounter = 0;
const UUIDS = Array.from({ length: 40 }, (_, i) =>
  `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const ISO = '2026-11-24T06:00:00.000Z';

function sample(schema, depth = 0) {
  if (depth > 12) throw new Error('schema 递归过深');
  const def = schema?._zod?.def;
  if (!def) throw new Error(`非法 schema: ${JSON.stringify(schema)?.slice(0, 80)}`);
  const t = def.type;
  switch (t) {
    case 'string': {
      const fmt = def.format ?? def.checks?.find((c) => c._zod?.def?.format) ?._zod?.def?.format;
      if (fmt === 'uuid') return UUIDS[uuidCounter++ % UUIDS.length];
      if (fmt === 'datetime') return ISO;
      if (fmt === 'email') return 'demo@example.test';
      if (fmt === 'url') return 'https://example.test';
      if (fmt === 'date') return '2026-11-24';
      if (fmt === 'time') return '06:00:00';
      if (fmt === 'cuid') return 'c' + 'a'.repeat(24);
      if (fmt === 'nanoid') return 'a'.repeat(21);
      if (fmt === 'base64') return '';
      if (fmt === 'regex') {
        const pattern = def.pattern ?? def.checks?.find((c) => c._zod?.def?.format === 'regex')?._zod?.def?.pattern;
        const src = pattern?.source ?? String(pattern ?? '');
        if (src.includes('{4}') && src.includes('(0[1-9]|1[0-2])')) return '2026-11';
        return 'A';
      }
      const min = def.checks?.find((c) => (c._zod?.def ?? c).check === 'min_length');
      const n = (min?._zod?.def ?? min)?.minimum ?? 0;
      return '示'.repeat(Math.max(1, n));
    }
    case 'number':
    case 'int':
    case 'float':
    case 'bigint':
      return 1;
    case 'nan':
      return NaN;
    case 'boolean':
      return false;
    case 'date':
      return new Date(ISO);
    case 'literal':
      return def.values?.[0];
    case 'enum':
      return Object.values(def.entries ?? {})[0];
    case 'array': {
      const min = def.checks?.find((c) => c._zod?.def?.check === 'min_length')?._zod?.def?.minimum ?? 0;
      return Array.from({ length: Math.min(1, min) }, () => sample(def.element, depth + 1));
    }
    case 'set':
      return new Set();
    case 'map':
      return new Map();
    case 'object': {
      const out = {};
      for (const [k, v] of Object.entries(def.shape)) {
        const s = sample(v, depth + 1);
        if (s !== undefined) out[k] = s;
      }
      return out;
    }
    case 'record': {
      const out = {};
      return out;
    }
    case 'tuple':
      return def.items.map((v) => sample(v, depth + 1));
    case 'optional':
    case 'nullable':
    case 'default':
    case 'nonoptional':
    case 'readonly':
    case 'catch':
    case 'brand':
      return sample(def.innerType, depth + 1);
    case 'union':
      return sample(def.options?.[0], depth + 1);
    case 'pipe':
      return sample(def.in, depth + 1);
    case 'lazy':
      return sample(def.getter(), depth + 1);
    case 'undefined':
    case 'void':
      return undefined;
    case 'null':
      return null;
    case 'any':
    case 'unknown':
      return null;
    case 'never':
      throw new Error('never 类型无法生成样例');
    case 'intersection': {
      const out = {};
      for (const v of def.options) Object.assign(out, sample(v, depth + 1));
      return out;
    }
    default:
      throw new Error(`未处理的 schema 类型: ${t}`);
  }
}

const fixtures = {};
const failures = [];
for (const [key, route] of Object.entries(ROUTES)) {
  const value = sample(route.response);
  const parsed = route.response.safeParse(value);
  if (!parsed.success) {
    failures.push(`${key}: ${JSON.stringify(parsed.error.issues.slice(0, 3))}`);
    continue;
  }
  fixtures[`${route.method} ${route.path}`] = parsed.data;
}
if (failures.length) {
  console.error('桩数据自检失败：\n' + failures.slice(0, 30).join('\n'));
  process.exit(1);
}
writeFileSync(OUT, JSON.stringify(fixtures));
console.log(`生成 ${Object.keys(fixtures).length} 个合法桩 → ${OUT}`);
