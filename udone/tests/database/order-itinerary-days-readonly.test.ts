import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 第三轮对抗复核（b0d88d7）阻断 1 修复的静态取证：
 * order_itinerary_days 对 authenticated 只读化，写只走 SECURITY DEFINER RPC。
 *
 * 本机无 supabase/psql/docker：只能证明迁移文本里写了什么；真实 PG 上的
 * 权限/RLS/锁行仍需在 supabase 栈补跑。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');
const sqlFiles = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const readSql = (name: string) => readFileSync(join(migrationsDir, name), 'utf8');

const READONLY_MIGRATION = '20270102000003_order_itinerary_days_readonly.sql';
const readonlySql = readSql(READONLY_MIGRATION);
const m3Fix = readSql('20270102000002_route_itinerary_m3_scope_fix.sql');
const m3Base = readSql('20270102000001_route_itinerary_m3.sql');
const m1 = readSql('20270101000002_order_itinerary_items.sql');

function fnBody(sql: string, name: string): string {
  const marker = `CREATE OR REPLACE FUNCTION public.${name}`;
  const start = sql.indexOf(marker);
  expect(start, `missing function ${name}`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf('$$;', start);
  expect(end, `unterminated function ${name}`).toBeGreaterThan(start);
  return sql.slice(start, end);
}

describe('R3-阻断1：order_itinerary_days 收回 authenticated 直写权限', () => {
  it('新增 14 位版本号的增量迁移，排在 0002 之后，且不改写已有函数', () => {
    expect(READONLY_MIGRATION.split('_')[0]).toMatch(/^\d{14}$/);
    expect(sqlFiles).toContain(READONLY_MIGRATION);
    expect(readonlySql).not.toMatch(/CREATE (OR REPLACE )?FUNCTION/i);
  });

  it('REVOKE INSERT/UPDATE/DELETE FROM authenticated，只保留 SELECT', () => {
    expect(readonlySql).toMatch(
      /REVOKE\s+INSERT\s*,\s*UPDATE\s*,\s*DELETE\s+ON\s+public\.order_itinerary_days\s+FROM\s+authenticated/i,
    );
    expect(readonlySql).toMatch(
      /GRANT\s+SELECT\s+ON\s+public\.order_itinerary_days\s+TO\s+authenticated/i,
    );
    expect(readonlySql).not.toMatch(
      /GRANT[^;]*\b(INSERT|UPDATE|DELETE)\b[^;]*ON\s+public\.order_itinerary_days/i,
    );
  });

  it('三支写策略被 DROP，且新迁移不重建写策略或写授权', () => {
    for (const action of ['insert', 'update', 'delete']) {
      expect(readonlySql).toMatch(
        new RegExp(
          `DROP POLICY IF EXISTS order_itinerary_days_${action}_writer ON public\\.order_itinerary_days`,
          'i',
        ),
      );
    }
    expect(readonlySql).not.toMatch(/CREATE POLICY\s+order_itinerary_days_/i);
  });

  it('更晚的迁移不得再次授予写权限或重建写策略', () => {
    const later = sqlFiles.slice(sqlFiles.indexOf(READONLY_MIGRATION) + 1);
    for (const name of later) {
      expect(readSql(name), name).not.toMatch(
        /\bGRANT\b[^;]*\b(INSERT|UPDATE|DELETE)\b[^;]*ON\s+public\.order_itinerary_days/i,
      );
      expect(readSql(name), name).not.toMatch(
        /CREATE POLICY order_itinerary_days_(insert|update|delete)_writer/i,
      );
    }
  });

  it('order_itinerary_items 已是同口径只读（REVOKE ALL + 仅 GRANT SELECT，无写策略）', () => {
    expect(m1).toMatch(
      /REVOKE ALL ON public\.order_itinerary_items FROM public, anon, authenticated;/,
    );
    expect(m1).toMatch(/GRANT SELECT ON public\.order_itinerary_items TO authenticated;/);
    expect(m1).not.toMatch(
      /GRANT[^;]*\b(INSERT|UPDATE|DELETE)\b[^;]*ON\s+public\.order_itinerary_items/i,
    );
    expect(m1).not.toMatch(/CREATE POLICY order_itinerary_items_(insert|update|delete)_writer/i);
  });

  it('四个写 RPC 仍为 SECURITY DEFINER + 固定 search_path（收回表直写不影响）', () => {
    for (const [sql, name] of [
      [m3Fix, 'copy_route_itinerary_to_order'],
      [m3Fix, 'replace_order_itinerary'],
      [m3Fix, 'save_order_itinerary_as_route'],
      [m3Base, 'reset_order_itinerary_from_route'],
    ] as const) {
      const body = fnBody(sql, name);
      expect(body, name).toContain('SECURITY DEFINER');
      expect(body, name).toContain("search_path = ''");
    }
    // reset 委托 SECURITY DEFINER 的 copy
    const reset = fnBody(m3Base, 'reset_order_itinerary_from_route');
    expect(reset).toContain('public.copy_route_itinerary_to_order (');
  });

  it('RPC 的 EXECUTE 授权仍在（authenticated 仍能调用）', () => {
    expect(m1).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.replace_order_itinerary\s*\(\s*uuid,\s*jsonb,\s*jsonb,\s*integer\s*\)\s*TO authenticated/i,
    );
    expect(m3Base).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.copy_route_itinerary_to_order\s*\(\s*uuid,\s*uuid,\s*integer,\s*text\s*\)\s*TO authenticated/i,
    );
    expect(m3Base).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.reset_order_itinerary_from_route\s*\(\s*uuid,\s*uuid,\s*integer\s*\)\s*TO authenticated/i,
    );
    expect(m3Base).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.save_order_itinerary_as_route\s*\([^)]*\)\s*TO authenticated/i,
    );
    expect(m3Base).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.create_order_with_items\s*\([^)]*\)\s*TO authenticated/i,
    );
  });

  it('建单路径 create_order_with_items 为 SECURITY INVOKER，但不直接写行程两张表，只调用 SECURITY DEFINER 的 copy', () => {
    const create = fnBody(m3Base, 'create_order_with_items');
    expect(create).not.toContain('SECURITY DEFINER');
    expect(create).toMatch(
      /copy_route_itinerary_to_order \(new_order_id, requested_route_id, NULL, 'create'\)/,
    );
    expect(create).not.toMatch(
      /\b(INSERT|UPDATE|DELETE)\b[^;]*public\.order_itinerary_(days|items)/i,
    );
  });
});
