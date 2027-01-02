import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 对抗式复核：M3 + P0 迁移 20270102000001 的静态守卫。
 * 只读文件，不改业务代码；失败的断言即复核发现。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');

/** 基线迁移保持发布原样，本次修复在增量迁移里；静态取证按部署后的 DDL 叠合。 */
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
const m1 = readFileSync(join(migrationsDir, '20270101000002_order_itinerary_items.sql'), 'utf8');

function section(source: string, startMarker: string, endMarker?: string): string {
  const start = source.indexOf(startMarker);
  expect(start, `missing ${startMarker}`).toBeGreaterThanOrEqual(0);
  const rest = source.slice(start);
  if (!endMarker) return rest;
  const end = rest.indexOf(endMarker, startMarker.length);
  return end === -1 ? rest : rest.slice(0, end);
}

const copyFn = section(
  m3,
  'CREATE OR REPLACE FUNCTION public.copy_route_itinerary_to_order',
  'CREATE OR REPLACE FUNCTION public.create_order_with_items',
);
const replaceFn = section(
  m3,
  'CREATE OR REPLACE FUNCTION public.replace_order_itinerary',
  'CREATE OR REPLACE FUNCTION public.reset_order_itinerary_from_route',
);
const saveFn = section(
  m3,
  'CREATE OR REPLACE FUNCTION public.save_order_itinerary_as_route',
  'CREATE OR REPLACE FUNCTION public.request_order_modify',
);
const requestFn = section(
  m3,
  'CREATE OR REPLACE FUNCTION public.request_order_modify',
  'CREATE OR REPLACE FUNCTION public.list_route_metrics',
);

describe('P0-3 copy_route_itinerary_to_order 加固', () => {
  it('先 DROP 两参旧签名再建四参新函数，不留重载', () => {
    const dropIndex = m3.indexOf(
      'DROP FUNCTION IF EXISTS public.copy_route_itinerary_to_order (uuid, uuid);',
    );
    const createIndex = m3.indexOf(
      'CREATE OR REPLACE FUNCTION public.copy_route_itinerary_to_order (',
    );
    expect(dropIndex).toBeGreaterThanOrEqual(0);
    expect(createIndex).toBeGreaterThan(dropIndex);
    expect(m3).not.toMatch(
      /DROP FUNCTION IF EXISTS public\.copy_route_itinerary_to_order \(uuid, uuid, integer, text\)/,
    );
  });

  it('SECURITY DEFINER + 固定 search_path，且有 dataScope / 审批 / 乐观锁 / 审计', () => {
    expect(copyFn).toContain('SECURITY DEFINER');
    expect(copyFn).toContain("search_path = ''");
    expect(copyFn).toMatch(/current_data_scope \(\) = 'own'/);
    expect(copyFn).toMatch(
      /coalesce\(target_order\.sales_owner_id, target_order\.created_by\) is distinct from actor_id/,
    );
    expect(copyFn).toContain('order_modify_approved (requested_order_id)');
    expect(copyFn).toContain('version_conflict');
    expect(copyFn).toContain('perform public.consume_order_modify (requested_order_id);');
    expect(copyFn).toContain("'order.itinerary_from_route'");
    expect(copyFn).toContain("'previousDayCount'");
    expect(copyFn).toContain("'previousItemCount'");
    expect(copyFn).toMatch(/p_source = 'create' then 'create' else 'reset'/);
  });

  it('create_order_with_items 仍为 INVOKER，调用 copy 时来源记 create；reset RPC 委托 copy 并传 reset', () => {
    const createFn = section(
      m3,
      'CREATE OR REPLACE FUNCTION public.create_order_with_items',
      'CREATE OR REPLACE FUNCTION public.reset_order_itinerary_from_route',
    );
    expect(createFn).not.toContain('SECURITY DEFINER');
    expect(createFn).toMatch(
      /copy_route_itinerary_to_order \(new_order_id, requested_route_id, NULL, 'create'\)/,
    );
    const resetFn = section(
      m3,
      'CREATE OR REPLACE FUNCTION public.reset_order_itinerary_from_route',
      'CREATE OR REPLACE FUNCTION public.save_order_itinerary_as_route',
    );
    expect(resetFn).toMatch(/'reset'/);
    expect(resetFn).toContain('SECURITY DEFINER');
  });
});

describe('B4 / Q2 / 另存为模板', () => {
  it('request_order_modify 遇未消费 approved 直接拒绝', () => {
    expect(requestFn).toContain("r.status = 'approved'");
    expect(requestFn).toContain("raise exception 'modify_request_already_approved'");
  });

  it('save_order_itinerary_as_route 需要 route.write + order.write + dataScope，撞名报 route_name_conflict', () => {
    expect(saveFn).toContain("has_permission ('route.write')");
    expect(saveFn).toContain("has_permission ('order.write')");
    expect(saveFn).toMatch(/current_data_scope \(\) = 'own'/);
    expect(saveFn).toContain("'route_name_conflict'");
    expect(saveFn).toContain("'route.itinerary_save_from_order'");
  });

  it('list_route_metrics 在 RPC 内按 dataScope 收敛', () => {
    const metricsFn = section(m3, 'CREATE OR REPLACE FUNCTION public.list_route_metrics');
    expect(metricsFn).toMatch(/public\.current_data_scope \(\) <> 'own'/);
    expect(metricsFn).toMatch(
      /coalesce\(orders\.sales_owner_id, orders\.created_by\) = \(SELECT auth\.uid \(\)\)/,
    );
  });
});

describe('对抗断言：replace_order_itinerary 的越权与来源丢失', () => {
  it('replace_order_itinerary 必须对 own 数据范围做归属校验（P0-3 同类越权）', () => {
    expect(replaceFn).toMatch(/current_data_scope \(\) = 'own'/);
    expect(replaceFn).toMatch(/sales_owner_id/);
  });

  it('手工保存行程后仍应保留 source_route_id / version / day_index 以支撑模板差异与重置', () => {
    expect(replaceFn).toContain('source_route_id');
    expect(replaceFn).toContain('source_route_version');
  });

  it('M1 旧函数内同样没有 dataScope 守卫（回归基线说明）', () => {
    const oldCopy = section(m1, 'CREATE OR REPLACE FUNCTION public.copy_route_itinerary_to_order');
    expect(oldCopy).not.toContain('current_data_scope');
  });
});
