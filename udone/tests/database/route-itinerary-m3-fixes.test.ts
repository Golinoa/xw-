import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M3 修复的迁移级守卫（C1/C2 的数据库侧口径）。
 *
 * 本机没有 supabase/psql，无法跑 pgTAP；这些断言只能证明「函数里确实有这道判定」，
 * 真实锁行与审批消费行为仍需在本地 supabase 栈或预发环境跑一次集成测试。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');

/**
 * 20270102000001 已按 DATABASE_STANDARDS 还原为发布时的原样，本次修复全部落在
 * 增量迁移 20270102000002。静态取证按「部署后 DDL」视角：后一个迁移里的同名函数
 * 覆盖前一个的旧定义。
 */
function deployedText(baseFile: string, fixFile: string): string {
  const base = readFileSync(join(migrationsDir, baseFile), 'utf8');
  const fix = readFileSync(join(migrationsDir, fixFile), 'utf8');
  let merged = base;
  for (const match of fix.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)/g)) {
    const marker = `CREATE OR REPLACE FUNCTION public.${match[1]}`;
    const start = merged.indexOf(marker);
    if (start === -1) continue;
    const next = merged.indexOf('CREATE OR REPLACE FUNCTION public.', start + 1);
    merged = merged.slice(0, start) + merged.slice(next === -1 ? merged.length : next);
  }
  return `${merged}\n${fix}`;
}

const m3 = deployedText(
  '20270102000001_route_itinerary_m3.sql',
  '20270102000002_route_itinerary_m3_scope_fix.sql',
);

function section(startMarker: string, endMarker: string): string {
  const start = m3.indexOf(startMarker);
  expect(start, `missing ${startMarker}`).toBeGreaterThanOrEqual(0);
  const rest = m3.slice(start + startMarker.length);
  const end = rest.indexOf(endMarker);
  return end === -1 ? rest : rest.slice(0, end);
}

const copyFn = section(
  'CREATE OR REPLACE FUNCTION public.copy_route_itinerary_to_order',
  'CREATE OR REPLACE FUNCTION public.create_order_with_items',
);
const replaceFn = section(
  'CREATE OR REPLACE FUNCTION public.replace_order_itinerary',
  'CREATE OR REPLACE FUNCTION public.reset_order_itinerary_from_route',
);
const saveFn = section(
  'CREATE OR REPLACE FUNCTION public.save_order_itinerary_as_route',
  'CREATE OR REPLACE FUNCTION public.request_order_modify',
);

describe('C1：改单与改行程共用同一张 approved 票据（互斥）', () => {
  it('两个写入 RPC 都以 order_modify_approved 放行', () => {
    expect(copyFn).toContain('public.order_modify_approved (requested_order_id)');
    expect(replaceFn).toContain('public.order_modify_approved (requested_order_id)');
  });

  it('两个写入 RPC 写入成功后都消费票据，一次批准只能放行一次修改', () => {
    expect(copyFn).toContain('perform public.consume_order_modify (requested_order_id);');
    expect(replaceFn).toContain('perform public.consume_order_modify (requested_order_id);');
  });

  it('消费发生在写入之后（先删后插再消费），不会未写先失效', () => {
    const copyConsume = copyFn.indexOf('perform public.consume_order_modify');
    const copyInsert = copyFn.indexOf('insert into public.order_itinerary_items');
    expect(copyInsert).toBeGreaterThanOrEqual(0);
    expect(copyConsume).toBeGreaterThan(copyInsert);

    const replaceConsume = replaceFn.indexOf('perform public.consume_order_modify');
    const replaceInsert = replaceFn.indexOf('insert into public.order_itinerary_items');
    expect(replaceInsert).toBeGreaterThanOrEqual(0);
    expect(replaceConsume).toBeGreaterThan(replaceInsert);
  });

  it('已批准未消费时不允许再申请（避免一张批准被反复叠加）', () => {
    expect(m3).toContain("raise exception 'modify_request_already_approved'");
  });
});

describe('C2：sales 直调 copy / save-as-route 的两道门', () => {
  it('copy 与 replace 都有 own 数据范围收敛（coalesce(sales_owner_id, created_by)）', () => {
    for (const fn of [copyFn, replaceFn]) {
      expect(fn).toMatch(/public\.current_data_scope \(\) = 'own'/);
      expect(fn).toMatch(
        /coalesce\(\w+\.sales_owner_id, \w+\.created_by\) is distinct from actor_id/,
      );
    }
  });

  it('reset-from-route 委托 copy，因此天然继承同一道 dataScope', () => {
    const resetFn = section(
      'CREATE OR REPLACE FUNCTION public.reset_order_itinerary_from_route',
      'CREATE OR REPLACE FUNCTION public.save_order_itinerary_as_route',
    );
    expect(resetFn).toContain('public.copy_route_itinerary_to_order (');
  });

  it('save-as-route 同时要求 route.write、order.write 与 dataScope', () => {
    expect(saveFn).toContain("has_permission ('route.write')");
    expect(saveFn).toContain("has_permission ('order.write')");
    expect(saveFn).toMatch(/public\.current_data_scope \(\) = 'own'/);
  });

  it('三个写入口都对数据库 RPC 做裸 PUBLIC 回收，只给 authenticated/service_role', () => {
    for (const signature of [
      'public.copy_route_itinerary_to_order (uuid, uuid, integer, text)',
      'public.reset_order_itinerary_from_route (uuid, uuid, integer)',
    ]) {
      expect(m3).toContain(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC;`);
    }
    expect(m3).toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.save_order_itinerary_as_route[\s\S]*?TO authenticated/,
    );
  });
});

describe('必修2/3：replace 保留来源快照并校验格式', () => {
  it('天级 source_* 与条目级 source_item_id 都会写回', () => {
    expect(replaceFn).toContain('source_route_id, source_route_version, source_day_index');
    expect(replaceFn).toContain('source_item_id, created_by, updated_by');
    expect(replaceFn).toContain("item_item ->> 'sourceItemId'");
  });

  it('不合法的来源格式整份拒绝，不静默丢字段', () => {
    expect(replaceFn).toMatch(/'sourceRouteId'[\s\S]{0,200}INVALID_ITINERARY/);
    expect(replaceFn).toMatch(/'sourceItemId'[\s\S]{0,200}INVALID_ITINERARY/);
  });
});
