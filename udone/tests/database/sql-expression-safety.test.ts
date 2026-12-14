import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 迁移里不能把 SQL 表达式构造写成 pg_catalog 的「函数」。
 *
 * 线上事故（0.1.52）：批量进回收站 / 批量对账 / 批量锁团 / 补跑自动锁团四个入口
 * 全部返回 500「A required backend resource is missing」。真因是函数体里写了
 * `pg_catalog.coalesce(array_agg(...), ARRAY[]::uuid[])`：COALESCE 是表达式构造，
 * 不是 pg_catalog 里的函数，解析器真的去找这个函数名 → Postgres 42883 →
 * PostgREST 把 42883 映射成 404 → rest-client 当成「PostgREST 里没有这个 RPC」。
 * 函数存在、权限也对，报错却指向完全错误的层面，排查花了整整一轮发版。
 *
 * 这条守卫扫全部迁移，防止同样的写法再被写进来。
 */

const directory = join(process.cwd(), 'supabase/migrations');
const files = readdirSync(directory).filter((name) => name.endsWith('.sql'));

/** 只允许真正是 pg_catalog 函数的名字被这样限定；表达式构造一律不许。 */
const QUALIFIED_EXPRESSION = /pg_catalog\.(coalesce|nullif|greatest|least)\s*\(/gi;

describe('migration SQL expression safety', () => {
  it('never schema-qualifies a SQL expression construct', () => {
    const offenders: string[] = [];
    for (const name of files) {
      const sql = readFileSync(join(directory, name), 'utf8');
      // 注释里允许出现这个写法（说明事故），只检查非注释行。
      const code = sql
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n');
      if (QUALIFIED_EXPRESSION.test(code)) offenders.push(name);
      QUALIFIED_EXPRESSION.lastIndex = 0;
    }
    expect(offenders).toEqual([]);
  });

  it('recreates the four order functions that production lost to that bug', () => {
    const sql = readFileSync(join(directory, '20261215000003_fix_qualified_coalesce.sql'), 'utf8');
    for (const name of [
      'reconcile_orders',
      'soft_delete_orders',
      'batch_lock_orders',
      'auto_lock_completed_orders',
    ]) {
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.' + name);
    }
    // 重建之后必须重新确认授权，否则 authenticated 调不动。
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION[\s\S]*TO authenticated/);
  });
});
