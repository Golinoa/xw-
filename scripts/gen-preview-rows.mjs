// 从契约的列表响应 schema 生成一条合法样例行，输出给 mock 服务做 override。
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { build } = require('D:/Coding/ERP/admin-clean/node_modules/esbuild');
const OUT = 'D:/Coding/ERP/scripts/preview-rows.json';
const bundle = await build({
  entryPoints: ['D:/Coding/ERP/udone/packages/contracts/src/index.ts'],
  bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
});
const p = 'D:/Coding/ERP/scripts/.rows-bundle.cjs';
writeFileSync(p, bundle.outputFiles[0].text);
const { ROUTES } = require(p);
unlinkSync(p);

const IDS = Array.from({ length: 20 }, (_, i) => {
  return `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
});
let n = 0;
function uid() { return IDS[n++ % IDS.length]; }
const ISO = '2026-11-24T06:00:00.000Z';

function sample(sch, d = 0) {
  if (d > 10) throw new Error('deep');
  const def = sch?._zod?.def;
  if (!def) throw new Error('bad schema');
  switch (def.type) {
    case 'string': {
      const fmt = def.format ?? def.checks?.find((c) => c._zod?.def?.format)?._zod?.def?.format;
      if (fmt === 'uuid') return uid();
      if (fmt === 'datetime') return ISO;
      if (fmt === 'date') return '2026-11-24';
      if (fmt === 'email') return 'demo@example.test';
      if (fmt === 'regex') {
        const pat = def.pattern ?? def.checks?.find((c) => c._zod?.def?.format === 'regex')?._zod?.def?.pattern;
        const src = pat?.source ?? String(pat ?? '');
        if (src.includes('{4}') && src.includes('(0[1-9]|1[0-2])')) return '2026-11';
        return 'A';
      }
      const min = def.checks?.find((c) => (c._zod?.def ?? c).check === 'min_length');
      return '示'.repeat(Math.max(1, (min?._zod?.def ?? min)?.minimum ?? 0));
    }
    case 'number': case 'int': case 'float': return 1;
    case 'boolean': return false;
    case 'literal': return def.values?.[0];
    case 'enum': return Object.values(def.entries ?? {})[0];
    case 'array': return [];
    case 'object': {
      const o = {};
      for (const [k, v] of Object.entries(def.shape)) {
        const x = sample(v, d + 1);
        if (x !== undefined) o[k] = x;
      }
      return o;
    }
    case 'optional': case 'nullable': case 'default': case 'nonoptional':
    case 'readonly': case 'catch': case 'brand':
      return sample(def.innerType, d + 1);
    case 'union': return sample(def.options?.[0], d + 1);
    case 'pipe': return sample(def.in, d + 1);
    case 'null': return null;
    case 'undefined': case 'void': return undefined;
    case 'any': case 'unknown': return null;
    default: throw new Error('type ' + def.type);
  }
}

const KEYS = [
  'listOrders', 'listLeads', 'listReceivables', 'listPayables',
  'listFinanceApplications', 'listSettlements', 'listTourists',
];
const out = {};
for (const key of KEYS) {
  const route = ROUTES[key];
  if (!route) { console.log('skip', key); continue; }
  try {
    const itemSch = route.response._zod.def.shape.items._zod.def.element;
    const row = sample(itemSch);
    const parsed = itemSch.safeParse(row);
    if (!parsed.success) {
      console.log('ROW FAIL', key, JSON.stringify(parsed.error.issues.slice(0, 2)));
      continue;
    }
    out[key] = parsed.data;
    console.log('ok', key, Object.keys(parsed.data).length, 'fields');
  } catch (error_) {
    console.log('FAIL', key, error_.message);
  }
}
writeFileSync(OUT, JSON.stringify(out, null, 2));
