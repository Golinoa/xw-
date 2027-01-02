import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 第四轮对抗复核（ccae8a9，全新视角）：专门尝试打破第三轮修复。
 *
 * 本机无 supabase/psql/docker：下面是按版本顺序折叠迁移文本的静态取证，
 * 证明的是「迁移文本最终落成什么」，不等于真实 PG 上已执行过 RLS/ACL。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');
const sqlFiles = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const readSql = (name: string) => readFileSync(join(migrationsDir, name), 'utf8');
const allSql = sqlFiles.map((name) => ({ name, sql: readSql(name) }));

const READONLY = '20270102000003_order_itinerary_days_readonly.sql';

/** 去掉注释与函数体，只保留能影响表权限/策略的顶层语句。 */
function topLevelStatements(sql: string): string[] {
  return sql
    .replace(/\$\$[\s\S]*?\$\$/g, "''")
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

type TablePriv = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
const ALL_PRIVS: TablePriv[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];

type Role = 'public' | 'anon' | 'authenticated';
type TableAcl = Record<Role, Set<TablePriv>>;

function emptyAcl(): TableAcl {
  return { public: new Set(), anon: new Set(), authenticated: new Set() };
}

function expandPrivs(raw: string): TablePriv[] {
  const out: TablePriv[] = [];
  for (const token of raw.split(',')) {
    const value = token.trim().toUpperCase().replace(/\s+/g, ' ');
    if (value === 'ALL' || value === 'ALL PRIVILEGES') out.push(...ALL_PRIVS);
    else if ((ALL_PRIVS as string[]).includes(value)) out.push(value as TablePriv);
  }
  return out;
}

function foldTableAcl(table: string): TableAcl {
  const acl = emptyAcl();
  for (const { sql } of allSql) {
    for (const statement of topLevelStatements(sql)) {
      const grant = new RegExp(
        `^GRANT\\s+(.+?)\\s+ON\\s+public\\.${table}\\s+TO\\s+(.+)$`,
        'i',
      ).exec(statement);
      if (grant) {
        const privs = expandPrivs(grant[1] ?? '');
        for (const role of (grant[2] ?? '').split(',').map((r) => r.trim().toLowerCase())) {
          if (role === 'public' || role === 'anon' || role === 'authenticated') {
            for (const priv of privs) acl[role].add(priv);
          }
        }
        continue;
      }
      const revoke = new RegExp(
        `^REVOKE\\s+(.+?)\\s+ON\\s+public\\.${table}\\s+FROM\\s+(.+)$`,
        'i',
      ).exec(statement);
      if (revoke) {
        const privs = expandPrivs(revoke[1] ?? '');
        for (const role of (revoke[2] ?? '').split(',').map((r) => r.trim().toLowerCase())) {
          if (role === 'public' || role === 'anon' || role === 'authenticated') {
            for (const priv of privs) acl[role].delete(priv);
          }
        }
      }
    }
  }
  return acl;
}

function foldPolicies(table: 'order_itinerary_days' | 'order_itinerary_items'): string[] {
  const policies = new Set<string>();
  for (const { sql } of allSql) {
    for (const statement of topLevelStatements(sql)) {
      const created = new RegExp(
        `^CREATE POLICY\\s+(\\w+)\\s+ON\\s+public\\.${table}\\b`,
        'i',
      ).exec(statement);
      if (created?.[1]) policies.add(created[1]);
      const dropped = new RegExp(
        `^DROP POLICY\\s+(?:IF EXISTS\\s+)?(\\w+)\\s+ON\\s+public\\.${table}\\b`,
        'i',
      ).exec(statement);
      if (dropped?.[1]) policies.delete(dropped[1]);
    }
  }
  return [...policies].sort();
}

interface FnDef {
  file: string;
  header: string;
  body: string;
}

function extractPublicFunctions(file: string, sql: string): Record<string, FnDef> {
  const out: Record<string, FnDef> = {};
  const re = /CREATE OR REPLACE FUNCTION\s+public\.([a-z0-9_]+)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(sql)) !== null) {
    const start = match.index;
    const bodyOpen = sql.indexOf('$$', start);
    if (bodyOpen < 0) continue;
    const bodyClose = sql.indexOf('$$;', bodyOpen + 2);
    if (bodyClose < 0) continue;
    const name = match[1] ?? '';
    out[name] = {
      file,
      header: sql.slice(start, bodyOpen),
      body: sql.slice(bodyOpen + 2, bodyClose),
    };
    re.lastIndex = bodyClose + 3;
  }
  return out;
}

function latestFunctions(): Record<string, FnDef> {
  const latest: Record<string, FnDef> = {};
  for (const { name, sql } of allSql) {
    const defs = extractPublicFunctions(name, sql);
    for (const [fn, def] of Object.entries(defs)) latest[fn] = def;
  }
  return latest;
}

const isDefiner = (fn: FnDef) => /\bSECURITY\s+DEFINER\b/i.test(fn.header);
const hasEmptySearchPath = (fn: FnDef) => /\bSET\s+search_path\s*=\s*''/i.test(fn.header);

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, acc);
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.includes('.test.'))
      acc.push(full);
  }
  return acc;
}

describe('R4-ACL：折叠部署态下 order_itinerary_days 对 authenticated 只读（含 anon/PUBLIC 断言）', () => {
  it('最终 ACL：authenticated 仅 SELECT；anon 与 PUBLIC 无任何权限', () => {
    const acl = foldTableAcl('order_itinerary_days');
    expect([...acl.authenticated].sort(), 'authenticated').toEqual(['SELECT']);
    expect([...acl.anon], 'anon').toEqual([]);
    expect([...acl.public], 'PUBLIC').toEqual([]);
  });

  it('最终策略：order_itinerary_days 只剩 SELECT 策略，三支写策略全部消失', () => {
    expect(foldPolicies('order_itinerary_days')).toEqual(['order_itinerary_days_select_reader']);
  });

  it('0003 的 DROP POLICY 名称与 20261201000002 创建的三支写策略逐一对应（防拼写错漏）', () => {
    const base = readSql('20261201000002_order_itinerary.sql');
    const created = [...base.matchAll(/CREATE POLICY\s+(order_itinerary_days_\w+_writer)/g)].map(
      (m) => m[1],
    );
    expect(created.sort()).toEqual([
      'order_itinerary_days_delete_writer',
      'order_itinerary_days_insert_writer',
      'order_itinerary_days_update_writer',
    ]);
    const readonly = readSql(READONLY);
    for (const name of created) {
      expect(readonly).toMatch(
        new RegExp(`DROP POLICY IF EXISTS ${name} ON public\\.order_itinerary_days`),
      );
    }
  });

  it('后于 0003 的迁移不得再对 order_itinerary_days 授写权限或重建写策略', () => {
    const later = sqlFiles.slice(sqlFiles.indexOf(READONLY) + 1);
    for (const name of later) {
      const sql = readSql(name);
      expect(sql, name).not.toMatch(
        /\bGRANT\b[^;]*\b(INSERT|UPDATE|DELETE|ALL)\b[^;]*ON\s+public\.order_itinerary_days/i,
      );
      expect(sql, name).not.toMatch(/CREATE POLICY\s+order_itinerary_days_\w+_writer/i);
    }
  });

  it('任何迁移都不得用 ALTER DEFAULT PRIVILEGES 为行程天表开写权限', () => {
    for (const { name, sql } of allSql) {
      expect(sql, name).not.toMatch(/ALTER\s+DEFAULT\s+PRIVILEGES[^;]*order_itinerary_days/i);
    }
  });

  it('order_itinerary_days 的 RLS 未被关闭/强制绕过，唯一键约束未被删除', () => {
    const base = readSql('20261201000002_order_itinerary.sql');
    expect(base).toMatch(/ALTER TABLE public\.order_itinerary_days ENABLE ROW LEVEL SECURITY/);
    expect(base).toMatch(/CONSTRAINT order_itinerary_days_day_key UNIQUE \(order_id, day_index\)/);
    for (const { name, sql } of allSql) {
      expect(sql, name).not.toMatch(/DISABLE ROW LEVEL SECURITY/i);
      expect(sql, name).not.toMatch(
        /DROP\s+CONSTRAINT\s+(?:IF EXISTS\s+)?order_itinerary_days_day_key/i,
      );
      expect(sql, name).not.toMatch(/FORCE\s+ROW\s+LEVEL\s+SECURITY/i);
    }
  });

  it('order_itinerary_items 同样折叠为 authenticated 仅 SELECT，anon/PUBLIC 无权限', () => {
    const acl = foldTableAcl('order_itinerary_items');
    expect([...acl.authenticated].sort()).toEqual(['SELECT']);
    expect([...acl.anon]).toEqual([]);
    expect([...acl.public]).toEqual([]);
    expect(foldPolicies('order_itinerary_items')).toEqual(['order_itinerary_items_select_reader']);
  });

  it('0003 版本号 14 位且排在 0002 之后，未改写任何既有函数', () => {
    expect(READONLY.split('_')[0]).toMatch(/^\d{14}$/);
    // 0003 之后允许追加新的 14 位版本号迁移；0003 必须仍在且不改写函数。
    expect(sqlFiles).toContain(READONLY);
    expect(readSql(READONLY)).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i);
  });
});

describe('R4-FN：所有写行程两表的「最终定义」必须是 SECURITY DEFINER，不依赖调用者表权限', () => {
  it('写 order_itinerary_days / items 的最终函数只有 DEFINER，且 search_path 固定为空', () => {
    const latest = latestFunctions();
    const writeRe =
      /\b(insert\s+into|delete\s+from|update)\s+public\.order_itinerary_(days|items)\b/i;
    const writers = Object.entries(latest)
      .filter(([, def]) => writeRe.test(def.body))
      .map(([name]) => name)
      .sort();
    expect(writers.length, '至少应发现 replace/copy 两个写入者').toBeGreaterThanOrEqual(2);
    expect(writers).toContain('replace_order_itinerary');
    expect(writers).toContain('copy_route_itinerary_to_order');
    for (const name of writers) {
      const def = latest[name];
      expect(def, name).toBeDefined();
      expect(
        isDefiner(def as FnDef),
        `${name} @ ${(def as FnDef).file} 必须是 SECURITY DEFINER`,
      ).toBe(true);
      expect(hasEmptySearchPath(def as FnDef), `${name} 缺少固定 search_path`).toBe(true);
    }
  });

  it('四个写 RPC 的最终定义均为 DEFINER + 空 search_path（逐条给出源文件）', () => {
    const latest = latestFunctions();
    const expected: Record<string, string> = {
      replace_order_itinerary: '20270102000002_route_itinerary_m3_scope_fix.sql',
      copy_route_itinerary_to_order: '20270102000002_route_itinerary_m3_scope_fix.sql',
      save_order_itinerary_as_route: '20270102000002_route_itinerary_m3_scope_fix.sql',
      reset_order_itinerary_from_route: '20270102000001_route_itinerary_m3.sql',
    };
    for (const [name, file] of Object.entries(expected)) {
      const def = latest[name];
      expect(def, `缺少最终定义 ${name}`).toBeDefined();
      expect((def as FnDef).file, `${name} 最终定义来源`).toBe(file);
      expect(isDefiner(def as FnDef), `${name} 必须是 DEFINER`).toBe(true);
      expect(hasEmptySearchPath(def as FnDef), `${name} 必须固定 search_path`).toBe(true);
    }
  });

  it('reset 委托 DEFINER 的 copy，建单路径为 INVOKER 且不直接写两表、只经 copy 写入', () => {
    const latest = latestFunctions();
    const reset = latest.reset_order_itinerary_from_route as FnDef;
    expect(reset.body).toMatch(/public\.copy_route_itinerary_to_order\s*\(/);
    expect(isDefiner(latest.copy_route_itinerary_to_order as FnDef)).toBe(true);

    const create = latest.create_order_with_items as FnDef;
    expect(create, '缺少 create 最终定义').toBeDefined();
    expect(isDefiner(create), 'create 应是 INVOKER').toBe(false);
    expect(create.header).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(create.body).not.toMatch(
      /\b(insert\s+into|update|delete\s+from)\s+public\.order_itinerary_(days|items)\b/i,
    );
    expect(create.body).toMatch(
      /copy_route_itinerary_to_order\s*\(\s*new_order_id\s*,\s*requested_route_id\s*,\s*NULL\s*,\s*'create'\s*\)/,
    );
  });

  it('五个可调用函数的 EXECUTE 保留给 authenticated，且没有任何迁移从 authenticated 收回', () => {
    const names = [
      'replace_order_itinerary',
      'copy_route_itinerary_to_order',
      'reset_order_itinerary_from_route',
      'save_order_itinerary_as_route',
      'create_order_with_items',
    ];
    for (const name of names) {
      const source = allSql.map((entry) => entry.sql).join('\n');
      expect(source, name).toMatch(
        new RegExp(
          `GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${name}\\s*\\([^;]*?TO\\s+[^;]*authenticated`,
          'i',
        ),
      );
      expect(source, name).not.toMatch(
        new RegExp(
          `REVOKE\\s+[^;]*ON\\s+FUNCTION\\s+public\\.${name}\\b[^;]*FROM\\s+[^;]*authenticated`,
          'i',
        ),
      );
    }
  });
});

describe('R4-REST：API 源码里没有对行程两表的 PostgREST 直写', () => {
  it('所有出现 order_itinerary_days/items 的查询行都是 select 只读', () => {
    const apiSrc = join(__dirname, '../../apps/api/src');
    const files = sourceFiles(apiSrc);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? '';
        if (!/order_itinerary_(days|items)\?/.test(line)) continue;
        const window = lines.slice(index, index + 6).join('\n');
        if (!/select=/.test(line) || /method:\s*'(POST|PATCH|DELETE)'/.test(window)) {
          offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });
});
