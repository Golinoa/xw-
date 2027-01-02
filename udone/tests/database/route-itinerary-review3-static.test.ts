import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 第三轮对抗复核（b0d88d7）的迁移静态取证。
 *
 * 本机无 supabase/psql/docker：这里只能证明迁移文本里写了什么，
 * 真实 PG 上的锁行、RLS、事务回滚均为静态推断。
 * 本文件按函数名单独切体（不复用既有测试的 section 切法，避开跨函数串扰）。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');
const sqlFiles = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const readSql = (name: string) => readFileSync(join(migrationsDir, name), 'utf8');
const m3Base = readSql('20270102000001_route_itinerary_m3.sql');
const m3Fix = readSql('20270102000002_route_itinerary_m3_scope_fix.sql');

/** 从 CREATE OR REPLACE FUNCTION 起切到函数体结束的 $$;。 */
function fnBody(sql: string, name: string): string {
  const marker = `CREATE OR REPLACE FUNCTION public.${name}`;
  const start = sql.indexOf(marker);
  expect(start, `missing function ${name}`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf('$$;', start);
  expect(end, `unterminated function ${name}`).toBeGreaterThan(start);
  return sql.slice(start, end);
}

/** 参数列表原文（从 '(' 到配对 ')'），压缩空白后比较签名。 */
function signatureOf(sql: string, name: string): string {
  const marker = `CREATE OR REPLACE FUNCTION public.${name}`;
  const start = sql.indexOf(marker);
  expect(start, `missing function ${name}`).toBeGreaterThanOrEqual(0);
  const open = sql.indexOf('(', start);
  let depth = 0;
  for (let i = open; i < sql.length; i += 1) {
    if (sql[i] === '(') depth += 1;
    else if (sql[i] === ')') {
      depth -= 1;
      if (depth === 0)
        return sql
          .slice(open, i + 1)
          .replace(/\s+/g, ' ')
          .trim();
    }
  }
  throw new Error(`unbalanced signature for ${name}`);
}

function paramCount(signature: string): number {
  const inner = signature.slice(1, -1).trim();
  if (!inner) return 0;
  return inner.split(',').length;
}

describe('R3-M1：迁移布局与基线还原', () => {
  it('0001 已还原：不含 dataScope / cancelled / replace 来源回写（这些修复都在 0002）', () => {
    const baseCopy = fnBody(m3Base, 'copy_route_itinerary_to_order');
    const baseReplace = fnBody(m3Base, 'replace_order_itinerary');
    const baseSave = fnBody(m3Base, 'save_order_itinerary_as_route');
    // 基线 220e204 里 copy/save 已有 dataScope，只有 replace 缺；该缺口必须在 0002 补上
    expect(baseCopy).toContain('current_data_scope');
    expect(baseSave).toContain('current_data_scope');
    expect(baseReplace).not.toContain('current_data_scope');
    expect(baseReplace).not.toContain('source_route_id');
    for (const body of [baseCopy, baseReplace, baseSave]) {
      expect(body).not.toMatch(/status = 'cancelled'/);
    }
  });

  it('0002 自包含：三个函数都重定义且签名与 0001 完全一致（无重载残留、不靠 DROP）', () => {
    for (const name of [
      'copy_route_itinerary_to_order',
      'replace_order_itinerary',
      'save_order_itinerary_as_route',
    ]) {
      expect(signatureOf(m3Fix, name)).toBe(signatureOf(m3Base, name));
    }
    expect(m3Fix).not.toMatch(/DROP\s+FUNCTION/i);
  });

  it('copy 旧 2 参重载已 DROP；部署后最后一个 copy 定义是 4 参', () => {
    expect(m3Base).toMatch(
      /DROP FUNCTION IF EXISTS public\.copy_route_itinerary_to_order \(uuid, uuid\);/,
    );
    const defs: Array<{ file: string; count: number; signature: string }> = [];
    for (const name of sqlFiles) {
      const sql = readSql(name);
      const re = /CREATE OR REPLACE FUNCTION public\.copy_route_itinerary_to_order/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(sql)) !== null) {
        defs.push({
          file: name,
          count: paramCount(signatureOf(sql, 'copy_route_itinerary_to_order')),
          signature: signatureOf(sql, 'copy_route_itinerary_to_order'),
        });
      }
    }
    const last = defs.at(-1);
    expect(last?.file).toBe('20270102000002_route_itinerary_m3_scope_fix.sql');
    expect(last?.count).toBe(4);
    // 0002 之后的文件不得再定义 2 参 copy（契约升级：第三轮修复新增了
    // 20270102000003 收权迁移，只动表权限、不重定义任何函数，因此不再要求「其后为空」）。
    const afterFix = sqlFiles.slice(
      sqlFiles.indexOf('20270102000002_route_itinerary_m3_scope_fix.sql') + 1,
    );
    for (const name of afterFix) {
      expect(readSql(name), name).not.toMatch(
        /FUNCTION public\.copy_route_itinerary_to_order\s*\(/,
      );
    }
  });

  it('版本号 14 位且紧跟在 0001 之后；后续增量迁移仍用 14 位版本号', () => {
    const fixName = '20270102000002_route_itinerary_m3_scope_fix.sql';
    expect(fixName.split('_')[0]).toMatch(/^\d{14}$/);
    expect(sqlFiles.indexOf(fixName)).toBe(
      sqlFiles.indexOf('20270102000001_route_itinerary_m3.sql') + 1,
    );
    // 0003 是收权迁移；它之后仍允许追加新的 14 位版本号迁移（M4 起）。
    expect(sqlFiles).toContain('20270102000003_order_itinerary_days_readonly.sql');
    const last = sqlFiles.at(-1) ?? '';
    expect(last.split('_')[0]).toMatch(/^\d{14}$/);
  });
});

describe('R3-M2：cancelled 拦截逐个函数落到 SQL 且在 completed 之前', () => {
  for (const name of [
    'copy_route_itinerary_to_order',
    'replace_order_itinerary',
    'save_order_itinerary_as_route',
  ]) {
    it(`${name} 拒绝 cancelled 且返回 ORDER_STATE_CONFLICT`, () => {
      const body = fnBody(m3Fix, name);
      expect(body).toMatch(/if \w+\.status = 'cancelled' then/);
      if (name === 'replace_order_itinerary') {
        expect(body).toMatch(/return query select 0, 'ORDER_STATE_CONFLICT'/);
      } else {
        expect(body).toMatch(/raise exception 'order_state_conflict' using errcode = 'P0001'/);
      }
    });
  }

  for (const name of ['copy_route_itinerary_to_order', 'replace_order_itinerary']) {
    it(`${name} 的 cancelled 判定在 completed 审批判定之前，也早于任何写入`, () => {
      const body = fnBody(m3Fix, name);
      const cancelled = body.indexOf("status = 'cancelled'");
      const completed = body.indexOf("status = 'completed'");
      const firstWrite = Math.min(
        ...['delete from public.order_itinerary_days', 'insert into public.order_itinerary_days']
          .map((needle) => body.indexOf(needle))
          .filter((index) => index >= 0),
      );
      expect(cancelled).toBeGreaterThanOrEqual(0);
      expect(completed).toBeGreaterThan(cancelled);
      expect(firstWrite).toBeGreaterThan(cancelled);
    });
  }

  it('reset 仍委托 copy 且传 reset；0002 不重定义 reset（继承新 copy）', () => {
    const reset = fnBody(m3Base, 'reset_order_itinerary_from_route');
    expect(reset).toContain('public.copy_route_itinerary_to_order (');
    expect(reset).toContain("'reset'");
    expect(m3Fix).not.toContain('FUNCTION public.reset_order_itinerary_from_route');
  });

  it('建单路径：create_order_with_items 调用 copy 传 create，新单状态为 booking/active', () => {
    const create = fnBody(m3Base, 'create_order_with_items');
    expect(create).toMatch(
      /copy_route_itinerary_to_order \(new_order_id, requested_route_id, NULL, 'create'\)/,
    );
    expect(create).toMatch(
      /when requested_order_type = 'booking' then 'booking' else 'active' end/,
    );
    expect(create).not.toMatch(/status = 'cancelled'/);
  });
});

describe('R3-M3：0002 补全 replace 的 dataScope 与来源快照', () => {
  it('replace 单独含 own 范围判定，且表达式与 orders RLS 同口径', () => {
    const body = fnBody(m3Fix, 'replace_order_itinerary');
    expect(body).toMatch(/if public\.current_data_scope \(\) = 'own'/);
    expect(body).toMatch(
      /coalesce\(current_order\.sales_owner_id, current_order\.created_by\) is distinct from actor_id/,
    );
    expect(body).toMatch(/return query select 0, 'ORDER_SCOPE_DENIED'/);
  });

  it('copy / save 的 own 判定同样存在，且包在 data_scope = own 条件里（all 不受限）', () => {
    for (const name of ['copy_route_itinerary_to_order', 'save_order_itinerary_as_route']) {
      const body = fnBody(m3Fix, name);
      expect(body).toMatch(/if public\.current_data_scope \(\) = 'own'/);
      expect(body).toContain('is distinct from actor_id');
      expect(body).toContain("'order_scope_denied'");
    }
  });

  it('replace 回写天级 source_* 与条目级 source_item_id，并校验格式', () => {
    const body = fnBody(m3Fix, 'replace_order_itinerary');
    expect(body).toContain('source_route_id, source_route_version, source_day_index');
    expect(body).toContain('source_item_id, created_by, updated_by');
    expect(body).toMatch(/'sourceRouteId'[\s\S]{0,260}INVALID_ITINERARY/);
    expect(body).toMatch(/'sourceRouteVersion'[\s\S]{0,220}INVALID_ITINERARY/);
    expect(body).toMatch(/'sourceDayIndex'[\s\S]{0,220}INVALID_ITINERARY/);
    expect(body).toMatch(/'sourceItemId'[\s\S]{0,220}INVALID_ITINERARY/);
  });
});

describe('R3-BYPASS：cancelled/审批拦截的其它绕过口', () => {
  it('部署后 order_itinerary_days 不得对 authenticated 直接开放 INSERT/UPDATE/DELETE 写权限与写策略', () => {
    // 契约升级（第三轮阻断修复）：写授权与三支写策略来自不可改写的历史迁移 20261201000002，
    // 修复只能落在后续增量迁移 20270102000003 的 REVOKE / DROP POLICY 上。
    // 原断言按「单文件」判定，会永久把历史迁移判为违规；这里改为按版本序叠合出部署后的最终状态。
    let writeGranted = false;
    const writerPolicies = new Set<string>();
    for (const name of sqlFiles) {
      const code = readSql(name).replace(/--[^\n]*/g, '');
      for (const statement of code.split(';').map((part) => part.replace(/\s+/g, ' ').trim())) {
        if (
          /^GRANT\b/i.test(statement) &&
          /\b(INSERT|UPDATE|DELETE)\b/i.test(statement) &&
          /\bON public\.order_itinerary_days\b/i.test(statement)
        ) {
          writeGranted = true;
        }
        if (
          /^REVOKE\b/i.test(statement) &&
          /\b(INSERT|UPDATE|DELETE|ALL)\b/i.test(statement) &&
          /\bON public\.order_itinerary_days\b/i.test(statement)
        ) {
          writeGranted = false;
        }
        const created =
          /^CREATE POLICY (order_itinerary_days_(?:insert|update|delete)_writer)\b/i.exec(
            statement,
          );
        if (created?.[1]) writerPolicies.add(created[1]);
        const dropped =
          /^DROP POLICY (?:IF EXISTS )?(order_itinerary_days_(?:insert|update|delete)_writer)\b/i.exec(
            statement,
          );
        if (dropped?.[1]) writerPolicies.delete(dropped[1]);
      }
    }
    expect(writeGranted, '直接写表可绕过 RPC 的 cancelled/completed 门与乐观锁').toBe(false);
    expect([...writerPolicies], '写策略必须先 DROP 再收回写授权').toEqual([]);
  });
});
