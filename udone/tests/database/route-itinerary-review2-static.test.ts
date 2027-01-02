import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 第二轮对抗复核（a5aeb35）的迁移静态取证。
 *
 * 本机无 supabase/psql/docker，下列断言只能证明「迁移文本里写了什么」，
 * 不能证明真实 PG 上的锁行、RLS 生效与事务回滚；结论按静态推断标注。
 */
const migrationsDir = join(__dirname, '../../supabase/migrations');

/**
 * 20270102000001 已还原为发布时的原样，区域的修复全部搬进增量迁移 20270102000002。
 * 静态取证按「部署后 DDL」：后一个迁移里的同名函数覆盖前一个的旧定义。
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
const ordersRls = readFileSync(
  join(migrationsDir, '20261219000003_order_owner_scope_flip.sql'),
  'utf8',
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

describe('R2-H：已取消（cancelled）订单应当与其它写入口一致地被拒', () => {
  it('基线口径：改单与金额行写入都把 cancelled 归为 ORDER_STATE_CONFLICT', () => {
    const orderUpdate = readFileSync(
      join(migrationsDir, '20261029000002_order_domain.sql'),
      'utf8',
    );
    const lineUpsert = readFileSync(
      join(migrationsDir, '20261029000006_order_line_upsert.sql'),
      'utf8',
    );
    expect(orderUpdate).toMatch(/status = 'cancelled' THEN[\s\S]{0,120}ORDER_STATE_CONFLICT/);
    expect(lineUpsert).toMatch(/status = 'cancelled' THEN[\s\S]{0,120}ORDER_STATE_CONFLICT/);
  });

  it('replace_order_itinerary 必须同样拒绝 cancelled', () => {
    expect(replaceFn).toMatch(/status = 'cancelled'/);
  });

  it('copy / reset / save-as-route 必须同样拒绝 cancelled', () => {
    expect(copyFn).toMatch(/status = 'cancelled'/);
    expect(saveFn).toMatch(/status = 'cancelled'/);
  });
});

describe('R2-I：own 数据范围的表达式与 orders RLS 同口径', () => {
  it('三个写入口都用 coalesce(sales_owner_id, created_by) is distinct from actor_id', () => {
    for (const fn of [copyFn, replaceFn, saveFn]) {
      expect(fn).toMatch(
        /coalesce\(\w+\.sales_owner_id, \w+\.created_by\) is distinct from actor_id/,
      );
    }
  });

  it('与 orders RLS 的 own 分支完全一致（coalesce(sales_owner_id, created_by) = auth.uid()）', () => {
    expect(ordersRls).toMatch(
      /coalesce\(sales_owner_id, created_by\) = \([\s\S]{0,60}auth\.uid \(\)/,
    );
  });

  it('dataScope=all 确实不受限：判定被包在 current_data_scope() = own 的条件里', () => {
    expect(replaceFn).toMatch(
      /if public\.current_data_scope \(\) = 'own'[\s\S]{0,200}ORDER_SCOPE_DENIED/,
    );
    expect(copyFn).toMatch(
      /if public\.current_data_scope \(\) = 'own'[\s\S]{0,200}order_scope_denied/,
    );
  });

  it('软删订单一律拒：三个入口都要求 deleted_at is null', () => {
    for (const fn of [copyFn, replaceFn, saveFn]) {
      expect(fn).toMatch(/deleted_at is null/);
    }
  });
});

describe('R2-J：乐观锁只推进 orders.version，且仅在传入 expectedVersion 时推进', () => {
  it('replace 仅在 requested_expected_version is not null 时 +1', () => {
    expect(replaceFn).toMatch(
      /if requested_expected_version is not null then[\s\S]{0,200}version = next_order_version/,
    );
  });

  it('copy 同口径，并且版本号写进审计', () => {
    expect(copyFn).toMatch(
      /if p_expected_version is not null then[\s\S]{0,200}version = next_order_version/,
    );
    expect(copyFn).toContain("'version', next_order_version");
  });
});

describe('R2-K：description 不可清空（回退 title）— 行为约束，不是本次回归', () => {
  it('replace 写入用 coalesce(description_text, title_text)', () => {
    expect(replaceFn).toMatch(/coalesce\(description_text, title_text\)/);
  });
});

describe('R2-L：迁移布局（必修 3 落地后）', () => {
  it('ORDER_SCOPE_DENIED 只在新增的增量迁移里，已发布基线不再被原地修订', () => {
    const files = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));
    const hits = files.filter((name) => {
      const text = readFileSync(join(migrationsDir, name), 'utf8');
      return text.includes('ORDER_SCOPE_DENIED');
    });
    // 契约升级（必修 3）：原断言「除 20270102000001 外无任何迁移含该判定」描述的正是
    // 被判定不通过的原地修订态；现已改为新增 14 位版本号的增量迁移，基线文件还原为
    // 220e204 原样，因此该判定只能出现在 20270102000002。
    expect(hits).toEqual(['20270102000002_route_itinerary_m3_scope_fix.sql']);
  });

  it('基线迁移保持发布原样，增量迁移是 14 位版本号且排在它之后', () => {
    const base = readFileSync(join(migrationsDir, '20270102000001_route_itinerary_m3.sql'), 'utf8');
    expect(base).not.toContain('ORDER_SCOPE_DENIED');
    const files = readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const fixName = '20270102000002_route_itinerary_m3_scope_fix.sql';
    expect(fixName.split('_')[0]).toMatch(/^\d{14}$/);
    expect(files.indexOf(fixName)).toBe(files.indexOf('20270102000001_route_itinerary_m3.sql') + 1);
  });
});
