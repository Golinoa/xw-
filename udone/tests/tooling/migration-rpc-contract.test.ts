import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 后端 rpc 调用合同守卫。
 *
 * 守的是一条真实会流血的口子：PostgREST 的 rpc/<name> 用 **命名参数** 调用 plpgsql
 * 函数，body 里多一个键 → 函数不认识它 → 400；少一个没有 DEFAULT 的键 → 函数缺
 * 必填参数 → 400。后端 TS 编译通过、迁移 SQL 也合法，双方各自都过编译/语法检查，
 * 错配只有等到线上那一次点击才炸。这里把它们钉在一起。
 *
 * 判定规则（按 PostgREST 语义，不是随手定的严格相等）：
 *   1. body 的每一个键都必须是对应迁移函数的形参名；多一个键即失配。
 *   2. 迁移函数里没有 DEFAULT 的形参必须出现在 body 里；少一个即失配。
 *   有 DEFAULT 的形参允许省略 —— 那是合法调用，不是缺口。
 *
 * 静态解析器写在本文件里（测试辅助代码）：它只服务这一条守卫，放进 scripts/ 会多出
 * 一份没人复用的公共解析器。
 */

const repoRoot = process.cwd();
const apiSourceDir = resolve(repoRoot, 'apps/api/src');
const migrationsDir = resolve(repoRoot, 'supabase/migrations');

/** 显式钉住的 8 个订单侧 RPC：它们错一个就是下单/改单/删单全挂。 */
const ORDER_RPCS = [
  'reconcile_orders',
  'soft_delete_orders',
  'restore_order',
  'create_order_with_items',
  'update_order_with_items',
  'transition_order_status',
  'upsert_resource_arrangement',
  'assign_order_owners',
] as const;

/** 调用点直接被解析出 body 键的 6 个订单 RPC（另外 2 个由局部函数/展开拼装，见白名单）。 */
const ORDER_RPCS_STATICALLY_RESOLVED = [
  'reconcile_orders',
  'soft_delete_orders',
  'restore_order',
  'transition_order_status',
  'upsert_resource_arrangement',
  'assign_order_owners',
] as const;

/**
 * body 无法静态求值的调用点白名单。
 *
 * 白名单是**审计结论**，不是逃生门：每条都必须说清为什么读不出键，名字写死在这里 ——
 * 想加一条就得改这份文件，改这份文件就得再想一遍。
 */
const DYNAMIC_BODY_ALLOWLIST: Record<string, string> = {
  adjust_account_balance:
    'body 由 balance-service.ts 的局部函数 identityBody(input) 拼装，调用点只看到标识符',
  create_fund_account:
    'body 由 balance-service.ts 的局部函数 identityBody(input) 拼装，调用点只看到标识符',
  create_order_with_items: 'body 由局部函数 rpcBody(input) 生成，调用点只看到标识符',
  update_order_with_items: 'body 含 ...rpcBody(input) 展开，展开的键在调用点不可见',
  tenant_daily_report: 'body 由 report-service.ts 的箭头函数 body(input) 生成',
  tenant_report: 'body 由 report-service.ts 的箭头函数 body(input) 生成',
  tenant_supplier_report: 'body 由 report-service.ts 的箭头函数 body(input) 生成',
};

type ParamInfo = { name: string; hasDefault: boolean };

type MigrationFunction = {
  schema: string;
  name: string;
  params: ParamInfo[];
  file: string;
  line: number;
};

type ComparedSite = { kind: 'compared'; file: string; line: number; rpc: string; keys: string[] };
type SkipReason =
  | 'dynamic-name'
  | 'dynamic-body'
  | 'spread-body'
  | 'no-body'
  | 'ambiguous-body'
  | 'no-call'
  | 'placeholder-name';
type SkippedSite = {
  kind: 'skipped';
  file: string;
  line: number;
  rpc: string;
  reason: SkipReason;
  detail: string;
};
type CallSite = ComparedSite | SkippedSite;

/* ------------------------------------------------------------------ *
 * 词法层：注释与字面量
 * ------------------------------------------------------------------ */

/** 返回字面量结束后的下标（处理转义、模板里的 ${} 表达式）。 */
function skipLiteral(source: string, start: number): number {
  const quote = source[start];
  if (quote !== "'" && quote !== '"' && quote !== '`') return start + 1;
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (quote === '`' && ch === '$' && source[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < source.length && depth > 0) {
        const inner = source[i];
        if (inner === "'" || inner === '"' || inner === '`') {
          i = skipLiteral(source, i);
          continue;
        }
        if (inner === '{') depth += 1;
        else if (inner === '}') depth -= 1;
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return source.length;
}

function makeBlanker(out: string[]): (from: number, to: number) => void {
  return (from: number, to: number): void => {
    for (let k = from; k < to && k < out.length; k += 1) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };
}

/** 注释整段抹成空格（保留换行，行号仍准确）。 */
function stripComments(source: string): string {
  const out = source.split('');
  const blank = makeBlanker(out);
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      while (i < source.length && source[i] !== '\n') i += 1;
      blank(start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(source.length, i + 2);
      blank(start, i);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipLiteral(source, i);
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/** 字面量内容抹成空格：结构扫描不会把字符串里的括号当成代码括号。 */
function maskLiterals(source: string): string {
  const out = source.split('');
  const blank = makeBlanker(out);
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipLiteral(source, i);
      blank(i, end);
      i = end;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/** SQL 注释抹成空格；单引号/双引号字面量原样跳过。 */
function stripSqlComments(sql: string): string {
  const out = sql.split('');
  const blank = makeBlanker(out);
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === '-' && sql[i + 1] === '-') {
      const start = i;
      while (i < sql.length && sql[i] !== '\n') i += 1;
      blank(start, i);
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i = Math.min(sql.length, i + 2);
      blank(start, i);
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipLiteral(sql, i);
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/* ------------------------------------------------------------------ *
 * 结构层
 * ------------------------------------------------------------------ */

function findMatching(structure: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < structure.length; i += 1) {
    const ch = structure[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitRanges(structure: string, start: number, end: number): Array<[number, number]> {
  const raw: Array<[number, number]> = [];
  let depth = 0;
  let segStart = start;
  for (let i = start; i < end; i += 1) {
    const ch = structure[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      raw.push([segStart, i]);
      segStart = i + 1;
    }
  }
  raw.push([segStart, end]);
  return raw.map(([s, e]) => {
    let a = s;
    let b = e;
    while (a < b && /\s/.test(structure[a] ?? '')) a += 1;
    while (b > a && /\s/.test(structure[b - 1] ?? '')) b -= 1;
    return [a, b] as [number, number];
  });
}

type KeyRead = { key: string | null; spread: boolean };

function readKey(clean: string, start: number, end: number): KeyRead {
  if (clean.slice(start, start + 3) === '...') return { key: null, spread: true };
  const ch = clean[start];
  if (ch === "'" || ch === '"') {
    const stop = skipLiteral(clean, start);
    return { key: clean.slice(start + 1, stop - 1), spread: false };
  }
  const matched = /^[A-Za-z0-9_$]+/.exec(clean.slice(start, end));
  if (!matched) return { key: null, spread: false };
  return { key: matched[0], spread: false };
}

type ObjectShape = { keys: string[]; spread: boolean; unreadable: boolean };

/** 解析对象字面量的顶层键；start 必须指向 '{'。 */
function parseObjectShape(
  clean: string,
  structure: string,
  start: number,
  end: number,
): ObjectShape | null {
  if (structure[start] !== '{') return null;
  const close = findMatching(structure, start);
  if (close < 0 || close > end) return null;
  const shape: ObjectShape = { keys: [], spread: false, unreadable: false };
  for (const [ps, pe] of splitRanges(structure, start + 1, close)) {
    if (ps >= pe) continue;
    const read = readKey(clean, ps, pe);
    if (read.spread) {
      shape.spread = true;
      continue;
    }
    if (!read.key) {
      shape.unreadable = true;
      continue;
    }
    shape.keys.push(read.key);
  }
  return shape;
}

function lineIndex(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

/** 注释已剥离，所以这里不会有注释里的假调用点。 */
function findRpcLiterals(clean: string): Array<{ start: number; end: number; content: string }> {
  const found: Array<{ start: number; end: number; content: string }> = [];
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipLiteral(clean, i);
      const content = clean.slice(i + 1, end - 1);
      if (content.startsWith('rpc/')) found.push({ start: i, end, content });
      i = end;
      continue;
    }
    i += 1;
  }
  return found;
}

/** 从字面量向左找包住它的 '('。 */
function findCallOpen(structure: string, from: number): number {
  let depth = 0;
  for (let j = from; j >= 0; j -= 1) {
    const ch = structure[j];
    if (ch === ')' || ch === ']' || ch === '}') {
      depth += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      if (depth === 0) return ch === '(' ? j : -1;
      depth -= 1;
      continue;
    }
    if (depth === 0 && ch === ';') return -1;
  }
  return -1;
}

/** 取 '(' 前的被调名，跳过 rest<T> 这类泛型尖括号。 */
function findCallee(structure: string, openIndex: number): string {
  let j = openIndex - 1;
  while (j >= 0 && /\s/.test(structure[j] ?? '')) j -= 1;
  if (structure[j] === '>') {
    let depth = 0;
    for (; j >= 0; j -= 1) {
      const ch = structure[j];
      if (ch === '>') depth += 1;
      else if (ch === '<') {
        depth -= 1;
        if (depth === 0) {
          j -= 1;
          break;
        }
      }
    }
  }
  const end = j + 1;
  while (j >= 0 && /[A-Za-z0-9_$]/.test(structure[j] ?? '')) j -= 1;
  return structure.slice(j + 1, end);
}

/* ------------------------------------------------------------------ *
 * rpc 调用点解析
 * ------------------------------------------------------------------ */

/** rest-client.ts 上的三个传输方法，body 只能是 init 对象里的 body 属性。 */
const TRANSPORT_CALLEES = new Set(['rest', 'restPage', 'auth']);

/**
 * 注释和文档里写示例时会出现 'rpc/xxx'、'rpc/<name>'、'rpc/name' 这类占位名。
 * 它们不是调用点，也不可能是迁移里的函数：既不比对，也不能混进「找不到同名函数」的失败里，
 * 否则一条注释就能让整条守卫变红。真正的注释剥离在 stripComments 里做，这里是第二道闸。
 */
const PLACEHOLDER_NAMES = new Set([
  'name',
  'xxx',
  'foo',
  'bar',
  'example',
  'placeholder',
  'your_rpc_name',
]);

function isPlaceholderName(name: string): boolean {
  if (PLACEHOLDER_NAMES.has(name.toLowerCase())) return true;
  if (/[<>{}()]/.test(name)) return true;
  if (/^x+$/i.test(name)) return true;
  return false;
}

function collectCallSites(relativePath: string, source: string): CallSite[] {
  const clean = stripComments(source);
  const structure = maskLiterals(clean);
  const sites: CallSite[] = [];

  for (const literal of findRpcLiterals(clean)) {
    const line = lineIndex(clean, literal.start);
    const rawName = literal.content.slice(4);

    // 三类「不是真实调用」的字面量，必须在「非法标识符」检查之前分流：
    //   1. 模板变量拼接（rpc/${name}）—— 静态不可知，dynamic-name；
    //   2. 文档示例（rpc/<name>、rpc/xxx）—— 尖括号/占位词，placeholder-name；
    //   3. 其余非法标识符 —— 也归 dynamic-name，不让它误入比对集合。
    // 先占位后动态会让 rpc/${name} 被 <name> 的尖括号规则吃掉，反过来则让 rpc/<name>
    // 变成 dynamic-name。所以先用 ${ 精确识别模板拼接，再做占位判定。
    if (rawName.includes('${')) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'dynamic-name',
        detail: '函数名由模板变量拼接，静态不可知',
      });
      continue;
    }

    if (isPlaceholderName(rawName)) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'placeholder-name',
        detail: '示例/占位用的函数名，不是真实 rpc 调用',
      });
      continue;
    }

    if (!/^[A-Za-z0-9_]+$/.test(rawName)) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'dynamic-name',
        detail: '函数名含非法标识符字符，静态不可知',
      });
      continue;
    }

    const open = findCallOpen(structure, literal.start - 1);

    if (open < 0) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'no-call',
        detail: '字面量不在调用实参里',
      });
      continue;
    }

    const close = findMatching(structure, open);
    if (close < 0) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'no-call',
        detail: '调用括号不闭合',
      });
      continue;
    }

    const callee = findCallee(structure, open);
    const args = splitRanges(structure, open + 1, close);

    let bodyRange: [number, number] | null = null;
    for (const [start] of args) {
      if (structure[start] !== '{') continue;
      const objectClose = findMatching(structure, start);
      if (objectClose < 0) continue;
      for (const [ps, pe] of splitRanges(structure, start + 1, objectClose)) {
        if (readKey(clean, ps, pe).key !== 'body') continue;
        const colon = structure.indexOf(':', ps);
        if (colon < 0 || colon >= pe) continue;
        let valueStart = colon + 1;
        while (valueStart < pe && /\s/.test(structure[valueStart] ?? '')) valueStart += 1;
        bodyRange = [valueStart, pe];
      }
    }

    if (!bodyRange && !TRANSPORT_CALLEES.has(callee)) {
      // 本地包装器：rpc(context, 'rpc/x', { ...body 键 }) —— 第二个对象实参就是 body。
      const objects = args.filter(
        ([start, end]) => structure[start] === '{' && findMatching(structure, start) === end - 1,
      );
      const first = objects[0];
      if (first) bodyRange = first;
      else if (objects.length > 1) {
        sites.push({
          kind: 'skipped',
          file: relativePath,
          line,
          rpc: rawName,
          reason: 'ambiguous-body',
          detail: callee + '() 有多个对象字面量实参，无法确定哪个是 body',
        });
        continue;
      }
    }

    if (!bodyRange) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'no-body',
        detail: callee + '() 未传 body，函数全部形参都必须有 DEFAULT',
      });
      continue;
    }

    const text = clean.slice(bodyRange[0], bodyRange[1]).replace(/\s+/g, ' ');
    const shape = parseObjectShape(clean, structure, bodyRange[0], bodyRange[1]);
    if (!shape) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'dynamic-body',
        detail: text.slice(0, 120),
      });
      continue;
    }
    if (shape.spread) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'spread-body',
        detail: 'body 含展开：' + text.slice(0, 120),
      });
      continue;
    }
    // body: {} 是能读懂的实参：键集为空，只和无入参函数对得上。
    // 早先把它一并当成动态 body，等于放过了一个可以真比对的机会，
    // 结果每个无参 RPC 都得往白名单里塞一条（get_my_profile 就是这么冒出来的）。
    if (shape.unreadable) {
      sites.push({
        kind: 'skipped',
        file: relativePath,
        line,
        rpc: rawName,
        reason: 'dynamic-body',
        detail: text.slice(0, 120),
      });
      continue;
    }

    sites.push({ kind: 'compared', file: relativePath, line, rpc: rawName, keys: shape.keys });
  }

  return sites;
}

/* ------------------------------------------------------------------ *
 * 迁移侧
 * ------------------------------------------------------------------ */

function parseParams(clean: string, structure: string, start: number, end: number): ParamInfo[] {
  const params: ParamInfo[] = [];
  for (const [ps, pe] of splitRanges(structure, start, end)) {
    if (ps >= pe) continue;
    const tokens = structure.slice(ps, pe).trim().split(/\s+/);
    let name: string | null = null;
    for (const token of tokens) {
      if (token === 'IN' || token === 'OUT' || token === 'INOUT' || token === 'VARIADIC') continue;
      name = token.replace(/^"|"$/g, '');
      break;
    }
    if (!name) continue;
    // DEFAULT 判据在 clean 上做：maskLiterals 不会混淆，且能识别 DEFAULT 后跟字面量。
    const hasDefault = /\bDEFAULT\b/i.test(clean.slice(ps, pe));
    params.push({ name, hasDefault });
  }
  return params;
}

async function loadMigrationFunctions(): Promise<MigrationFunction[]> {
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  const functions: MigrationFunction[] = [];

  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), 'utf8');
    const clean = stripSqlComments(sql);
    const structure = maskLiterals(clean);
    const pattern = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([A-Za-z0-9_."]+)/gi;

    for (let match = pattern.exec(structure); match; match = pattern.exec(structure)) {
      const qualified = (match[1] ?? '').replace(/"/g, '');
      let paren = match.index + match[0].length;
      while (paren < structure.length && /\s/.test(structure[paren] ?? '')) paren += 1;
      if (structure[paren] !== '(') continue;
      const close = findMatching(structure, paren);
      if (close < 0) continue;

      const dot = qualified.lastIndexOf('.');
      const schema = dot < 0 ? 'public' : qualified.slice(0, dot);
      const name = dot < 0 ? qualified : qualified.slice(dot + 1);
      functions.push({
        schema,
        name,
        params: parseParams(clean, structure, paren + 1, close),
        file,
        line: lineIndex(clean, match.index),
      });
    }
  }

  return functions;
}

/** 同一个函数会被后续迁移 CREATE OR REPLACE 重定义，按文件版本序取最后一次。 */
function lastDefinitions(functions: MigrationFunction[]): Map<string, MigrationFunction> {
  const byQualified = new Map<string, MigrationFunction>();
  for (const fn of functions) byQualified.set(fn.schema + '.' + fn.name, fn);

  const byBare = new Map<string, MigrationFunction>();
  for (const fn of byQualified.values()) {
    const existing = byBare.get(fn.name);
    // 同名跨 schema 时以 public 为准：PostgREST 暴露 public，ops.* 是内部实现。
    if (!existing || (fn.schema === 'public' && existing.schema !== 'public'))
      byBare.set(fn.name, fn);
  }
  return byBare;
}

/* ------------------------------------------------------------------ *
 * 合同比对
 * ------------------------------------------------------------------ */

function contractProblems(keys: readonly string[], params: readonly ParamInfo[]): string[] {
  const problems: string[] = [];
  const names = new Set(params.map((param) => param.name));

  for (const key of keys) {
    if (!names.has(key)) problems.push('body 传了迁移函数不认识的参数 ' + key);
  }
  for (const param of params) {
    if (!param.hasDefault && !keys.includes(param.name)) {
      problems.push('迁移函数必填参数 ' + param.name + ' 没有出现在 body 里');
    }
  }
  return problems;
}

async function walkTypeScript(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith('.ts')) continue;
    if (entry.name.endsWith('.test.ts')) continue;
    files.push(join(entry.parentPath, entry.name));
  }
  return files.sort();
}

type Loaded = {
  callSites: CallSite[];
  compared: ComparedSite[];
  skipped: SkippedSite[];
  functions: Map<string, MigrationFunction>;
  sourceFiles: number;
};

let cached: Promise<Loaded> | null = null;

function load(): Promise<Loaded> {
  cached ??= (async () => {
    const files = await walkTypeScript(apiSourceDir);
    const callSites: CallSite[] = [];
    for (const file of files) {
      const source = await readFile(file, 'utf8');
      const relativePath = relative(repoRoot, file).replace(/\\/g, '/');
      callSites.push(...collectCallSites(relativePath, source));
    }
    const allFunctions = await loadMigrationFunctions();
    return {
      callSites,
      compared: callSites.filter((site): site is ComparedSite => site.kind === 'compared'),
      skipped: callSites.filter((site): site is SkippedSite => site.kind === 'skipped'),
      functions: lastDefinitions(allFunctions),
      sourceFiles: files.length,
    };
  })();
  return cached;
}

function where(site: { file: string; line: number }): string {
  return site.file + ':' + site.line;
}

/* ------------------------------------------------------------------ *
 * 用例
 * ------------------------------------------------------------------ */

describe('rpc 调用与迁移函数签名一致', () => {
  it('扫到了足够多的调用点（正则失效必须变红，而不是静默通过）', async () => {
    const loaded = await load();

    expect(loaded.sourceFiles).toBeGreaterThan(50);
    expect(loaded.callSites.length).toBeGreaterThan(40);
    // 动态函数名的包装器（callOpsRpc / rpc / callOpsExportRpc）也必须被看见。
    expect(loaded.skipped.filter((site) => site.reason === 'dynamic-name').length).toBeGreaterThan(
      8,
    );
    // 占位名绝不能进比对集合：注释里的 'rpc/xxx' 不是调用点。
    expect(loaded.compared.some((site) => site.rpc === 'xxx')).toBe(false);
  });

  it('8 个订单侧 RPC 全部被解析到', async () => {
    const loaded = await load();
    const appeared = new Set(loaded.callSites.map((site) => site.rpc));
    const comparedNames = new Set(loaded.compared.map((site) => site.rpc));

    expect(ORDER_RPCS.filter((name) => !appeared.has(name))).toEqual([]);
    expect(ORDER_RPCS_STATICALLY_RESOLVED.filter((name) => !comparedNames.has(name))).toEqual([]);

    const audited = loaded.skipped.filter(
      (site) => site.rpc === 'create_order_with_items' || site.rpc === 'update_order_with_items',
    );
    expect([...new Set(audited.map((site) => site.rpc))].sort()).toEqual([
      'create_order_with_items',
      'update_order_with_items',
    ]);
  });

  it('每个 rpc 调用都能在迁移里找到同名函数', async () => {
    const loaded = await load();
    const missing = loaded.callSites
      .filter((site) => site.reason !== 'dynamic-name' && site.reason !== 'placeholder-name')
      .filter((site) => !loaded.functions.has(site.rpc))
      .map((site) => where(site) + ' → rpc/' + site.rpc + ' 在 supabase/migrations 里没有定义');

    expect(missing).toEqual([]);
  });

  it('body 键与形参名完全对齐（多一个失配，少一个必填失配）', async () => {
    const loaded = await load();
    const failures: string[] = [];

    for (const site of loaded.compared) {
      const fn = loaded.functions.get(site.rpc);
      if (!fn) continue;
      for (const problem of contractProblems(site.keys, fn.params)) {
        failures.push(
          where(site) +
            ' → rpc/' +
            site.rpc +
            '：' +
            problem +
            '（迁移 ' +
            fn.file +
            ':' +
            fn.line +
            '）',
        );
      }
    }

    expect(failures).toEqual([]);
  });

  it('跳过的调用点只有已审计的那几类', async () => {
    const loaded = await load();

    const dynamicBodies = loaded.skipped
      .filter((site) => site.reason === 'dynamic-body' || site.reason === 'spread-body')
      .map((site) => site.rpc)
      .sort();
    expect(dynamicBodies).toEqual(Object.keys(DYNAMIC_BODY_ALLOWLIST).sort());

    expect(
      loaded.skipped.filter(
        (site) => site.reason === 'ambiguous-body' || site.reason === 'no-call',
      ),
    ).toEqual([]);
    expect(loaded.skipped.filter((site) => site.reason === 'no-body').length).toBeGreaterThan(0);
  });

  it('白名单不是空壳：每条都对应一个真实被跳过的调用点', async () => {
    const loaded = await load();
    const unbacked = Object.keys(DYNAMIC_BODY_ALLOWLIST).filter(
      (name) =>
        !loaded.skipped.some(
          (site) =>
            site.rpc === name && (site.reason === 'dynamic-body' || site.reason === 'spread-body'),
        ),
    );

    expect(unbacked).toEqual([]);
  });

  it('真源码改一个 body 键，守卫必须变红（防假绿）', async () => {
    const loaded = await load();
    const source = await readFile(resolve(apiSourceDir, 'modules/orders/order-service.ts'), 'utf8');
    const renamed = source.replace(
      'requested_reconciled: reconciled',
      'requested_reconcile: reconciled',
    );
    expect(renamed).not.toBe(source);

    const sites = collectCallSites('orders/order-service.mutated.ts', renamed);
    const site = sites.find((item) => item.kind === 'compared' && item.rpc === 'reconcile_orders');
    expect(site).toBeDefined();

    const fn = loaded.functions.get('reconcile_orders');
    expect(fn).toBeDefined();
    const problems = contractProblems((site as ComparedSite).keys, fn!.params).join('\n');

    expect(problems).toContain('requested_reconcile');
    expect(problems).toContain('requested_reconciled');
  });

  it('省略 body 的调用点，对应函数形参必须全部有 DEFAULT', async () => {
    const loaded = await load();
    const failures: string[] = [];

    for (const site of loaded.skipped.filter((item) => item.reason === 'no-body')) {
      const fn = loaded.functions.get(site.rpc);
      if (!fn) continue;
      for (const param of fn.params) {
        if (!param.hasDefault) {
          failures.push(
            where(site) +
              ' → rpc/' +
              site.rpc +
              ' 没传 body，但必填参数 ' +
              param.name +
              ' 没有 DEFAULT（迁移 ' +
              fn.file +
              ':' +
              fn.line +
              '）',
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it('迁移里定义但后端没调用的函数只统计、不失败', async () => {
    const loaded = await load();
    const called = new Set(loaded.callSites.map((site) => site.rpc));
    const unused = [...loaded.functions.keys()].filter((name) => !called.has(name)).sort();

    expect(loaded.functions.size).toBeGreaterThan(200);
    expect(unused.length).toBeGreaterThan(100);
  });

  it('自检：解析器抓得住参数改名漂移', () => {
    const brokenSource = [
      'export async function demo(client: RestClient) {',
      "  return client.rest('rpc/transition_order_status', {",
      "    method: 'POST',",
      '    organizationId,',
      '    body: { requested_order_id: id, requested_actoin: action, requested_version: version },',
      '  });',
      '}',
    ].join('\n');

    const compared = collectCallSites('synthetic.ts', brokenSource).filter(
      (site): site is ComparedSite => site.kind === 'compared',
    );
    expect(compared).toHaveLength(1);

    const site = compared[0]!;
    expect(site.rpc).toBe('transition_order_status');
    expect(site.keys).toEqual(['requested_order_id', 'requested_actoin', 'requested_version']);

    const params: ParamInfo[] = [
      { name: 'requested_order_id', hasDefault: false },
      { name: 'requested_action', hasDefault: false },
      { name: 'requested_version', hasDefault: false },
      { name: 'requested_reason', hasDefault: true },
    ];
    const problems = contractProblems(site.keys, params).join('\n');
    expect(problems).toContain('requested_actoin');
    expect(problems).toContain('requested_action');
  });

  it('自检：多行 body、注释里的假名字、模板名、无 body 都分得清', () => {
    const source = [
      'async function rpc(context: Ctx, path: string, body: Record<string, unknown>) {',
      "  return client(context).rest(path, { method: 'POST', body });",
      '}',
      'export const demo = async () => {',
      "  await rpc(context, 'rpc/upsert_group_tour_product', {",
      '    requested_product_id: null,',
      '    // 注释里出现的 rpc/not_a_call 不该被当成调用点',
      '    requested_name: name,',
      '  });',
      '__DYNAMIC_LINE__',
      "  await client.rest('rpc/get_ops_overview', { method: 'POST', organizationId });",
      '};',
    ]
      .join('\n')
      .replace(
        '__DYNAMIC_LINE__',
        "  await client.rest(`rpc/${dynamicName}`, { method: 'POST', body: { p_x: 1 } });",
      );

    const sites = collectCallSites('synthetic2.ts', source);
    const compared = sites.filter((site): site is ComparedSite => site.kind === 'compared');

    expect(compared).toHaveLength(1);
    expect(compared[0]!.rpc).toBe('upsert_group_tour_product');
    expect(compared[0]!.keys).toEqual(['requested_product_id', 'requested_name']);
    expect(sites.some((site) => site.kind === 'skipped' && site.reason === 'dynamic-name')).toBe(
      true,
    );
    expect(sites.some((site) => site.kind === 'skipped' && site.reason === 'no-body')).toBe(true);
    expect(sites.some((site) => site.rpc === 'not_a_call')).toBe(false);

    // 注释/文档里的占位写法：既不能比对，也不能变成「迁移里找不到同名函数」。
    const docExample = [
      'export function describeFailure(): string {',
      "  return '路径里已经带了 rpc/xxx，检查迁移是否应用';",
      '}',
      "const shown = 'rpc/<name>';",
    ].join('\n');
    const placeholderSites = collectCallSites('synthetic3.ts', docExample);
    expect(placeholderSites.filter((site) => site.kind === 'compared')).toEqual([]);
    expect(
      placeholderSites.every(
        (site) => site.kind === 'skipped' && site.reason === 'placeholder-name',
      ),
    ).toBe(true);
    // 句子里内嵌的「rpc/xxx」不是独立字面量（整句以「路径里…」开头），解析器按设计
    // 不收集它——它连「长得像调用」都算不上。只有独立的 'rpc/<name>' 才需要被归类为
    // 占位符，否则它会先撞上「非法标识符」分支被误判成模板变量。
    expect(placeholderSites.map((site) => site.rpc).sort()).toEqual(['<name>']);
  });

  it('登录标识符 RPC 的迁移签名与权限固定（前端 supabase.rpc 直调）', async () => {
    const sql = await readFile(
      resolve(migrationsDir, '20261209000001_login_identifier.sql'),
      'utf8',
    );
    const compact = sql.replace(/\s+/g, ' ');

    expect(compact).toContain(
      `CREATE OR REPLACE FUNCTION public.resolve_login_identifier (p_identifier text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$`,
    );
    expect(compact).toContain(
      `CREATE OR REPLACE FUNCTION public.set_login_identifiers (p_username text, p_phone text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$`,
    );
    expect(compact).toContain(
      'GRANT EXECUTE ON FUNCTION public.resolve_login_identifier (text) TO anon, authenticated;',
    );
    expect(compact).toContain(
      'GRANT EXECUTE ON FUNCTION public.set_login_identifiers (text, text) TO authenticated;',
    );
    expect(compact).toContain(
      'REVOKE ALL ON FUNCTION public.resolve_login_identifier (text) FROM public, anon, authenticated;',
    );
    expect(compact).toContain(
      'REVOKE ALL ON FUNCTION public.set_login_identifiers (text, text) FROM public, anon, authenticated;',
    );
    expect(compact).toContain(
      'ADD COLUMN IF NOT EXISTS username text, ADD COLUMN IF NOT EXISTS phone text;',
    );
  });
});
