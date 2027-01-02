import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M4 线路图片 第五轮对抗复核（新文件，不改已有断言）。
 * 断言写的是「期望的安全/正确行为」：失败即缺陷证据。
 * 本机无 supabase/psql/docker，全部是迁移文本与源码的静态取证，不等价于真 PG 运行时。
 */
const SQL_DIR = join(__dirname, '../../supabase/migrations');
const API = join(__dirname, '../../apps/api/src');
const WEB = join(__dirname, '../../../admin-clean/apps/web-antd/src');

function migration(name: string): string {
  return readFileSync(join(SQL_DIR, name), 'utf8').replace(/\s+/g, ' ');
}

function api(...segments: string[]): string {
  return readFileSync(join(API, ...segments), 'utf8');
}

function web(...segments: string[]): string {
  return readFileSync(join(WEB, ...segments), 'utf8');
}

const M1 = migration('20270101000001_route_itinerary_template.sql');
const M3 = migration('20270101000003_route_attachment_entities.sql');

/**
 * 契约升级（2027-01-02 复核裁决）：修复放入增量迁移 20270102000005，不再改已提交的 0004。
 * 静态取证改为「基线 0004 + 增量 0005 叠合」：
 *   1) 0005 里 CREATE OR REPLACE 过的函数，剔除 0004 的旧定义（最终生效的是 0005 版）；
 *   2) 0005 里 DROP 掉的旧签名，连同 0004 里该签名的 GRANT/REVOKE 一并剔除。
 */
function deployedMigrations(baseFile: string, fixFile: string): string {
  const base = readFileSync(join(SQL_DIR, baseFile), 'utf8');
  const fix = readFileSync(join(SQL_DIR, fixFile), 'utf8');
  let merged = base;
  for (const match of fix.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)/g)) {
    const marker = `CREATE OR REPLACE FUNCTION public.${match[1]}`;
    let start = merged.indexOf(marker);
    while (start !== -1) {
      const next = merged.indexOf('CREATE OR REPLACE FUNCTION public.', start + 1);
      merged = merged.slice(0, start) + merged.slice(next === -1 ? merged.length : next);
      start = merged.indexOf(marker);
    }
  }
  for (const drop of fix.matchAll(/DROP FUNCTION IF EXISTS public\.(\w+)\s*\(([^)]*)\)\s*;/g)) {
    const name = drop[1];
    const signature = (drop[2] ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .split(/\s*,\s*/)
      .map((part) =>
        part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
      )
      .join('\\s*,\\s*');
    const stale = new RegExp(
      `(?:GRANT|REVOKE)[^;]*?ON FUNCTION public\\.${name}\\s*\\(\\s*${signature}\\s*\\)[^;]*;`,
      'g',
    );
    merged = merged.replace(stale, '');
  }
  return `${merged}\n${fix}`;
}

const M4 = deployedMigrations(
  '20270102000004_route_attachments_m4.sql',
  '20270102000005_route_attachments_m4_fix.sql',
).replace(/\s+/g, ' ');

function fnBody(sql: string, name: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$$;', start));
}

describe('R5-1：DB 兜底对 route_* 实体的类型白名单', () => {
  it('直调 create_tenant_attachment 为 route_cover 声明 application/pdf 应被 DB 拒绝', () => {
    const body = fnBody(M4, 'create_tenant_attachment');
    // 期望：route_* 实体在 DB 侧也只允许 image/png|jpeg|webp；现在的 allowed_types 是全类型白名单。
    const routeRestricted =
      /p_entity_type\s+(in|= any)\s*\(?\s*'route_cover'/.test(body) ||
      /route_cover[\s\S]{0,400}image\/png[\s\S]{0,120}image\/jpeg/.test(body);
    expect(routeRestricted).toBe(true);
  });
});

describe('R5-2：删天/覆盖保存后的孤儿回收可达性', () => {
  it('被删天的 client_key 必须先于 replace 被捕获并传给回收（replace 会物理删行）', () => {
    const routes = api('modules/route-itinerary/routes.ts');
    const replaceAt = routes.indexOf("'rpc/replace_route_itinerary'");
    const purgeAt = routes.indexOf("'rpc/purge_route_day_attachments'");
    expect(replaceAt).toBeGreaterThan(-1);
    expect(purgeAt).toBeGreaterThan(-1);
    // 期望：保存后回收时能把「已被 replace 删掉的天」的 client_key 交给 purge
    // （例如 replace 返回 removed_client_keys，或保存前先读旧 clientKey 再传 requested_removed_client_keys）。
    const capturesRemovedKeys =
      /removed_client_keys|removedClientKeys|requested_removed_client_keys/.test(routes);
    expect(capturesRemovedKeys).toBe(true);
  });

  it('purge_route_day_attachments 按 removed client_key 删，不再反查现存的天', () => {
    const body = fnBody(M4, 'purge_route_day_attachments');
    // 契约升级：B1 的修法是「按调用方保存前捕获的 removed client_key 删」，
    // 不再依赖 replace 之后还现存的那些天（那正是断链根因）。
    expect(body).toContain('requested_removed_client_keys');
    expect(body).not.toContain('route_itinerary_days');
    expect(body).toMatch(/attachment\.entity_id = any \(removed_keys\)/);
  });
});

describe('R5-3：API 预检 409 的口径与 DB 兜底一致', () => {
  it('API 预检超限 409 也应携带 reason=ATTACHMENT_LIMIT_REACHED', () => {
    const routes = api('modules/tenant-attachments/routes.ts');
    const precheck = routes.slice(routes.indexOf('existing.length >= policy.maxPerEntity') - 200, routes.indexOf('const result = await repository(context).create(body)'));
    expect(precheck).toContain('ATTACHMENT_LIMIT_REACHED');
  });
});

describe('R5-4：配额并发与 pending 占位', () => {
  it('create 先计数再插入应有锁/唯一索引/序列化兜底', () => {
    const body = fnBody(M4, 'create_tenant_attachment');
    const guarded =
      body.includes('for update') || body.includes('pg_advisory') || body.includes('on conflict');
    expect(guarded).toBe(true);
  });

  it('pending 行长期占用配额（无过期清理）应被排除或可过期', () => {
    const body = fnBody(M4, 'create_tenant_attachment');
    // 期望：计数只统计 stored，或对 pending 有 created_at 过期窗口。
    expect(/status\s*=\s*'stored'|created_at\s*>/.test(body)).toBe(true);
  });
});

describe('R5-5：删线路（软删可恢复）与附件物理清理的冲突', () => {
  it('软删线路不应立刻物理删附件行（回收站恢复后封面/配图永久丢失）', () => {
    const routes = api('modules/routes/routes.ts');
    // 期望：purge 只在不可恢复的物理删除路径调用；软删只进回收站。
    expect(routes.includes('purgeAttachments(')).toBe(false);
  });
});

describe('R5-6：P2-15 与 HEAD 对账回归（正向确认）', () => {
  it('complete 的权限检查在 stored 短路之前', () => {
    const body = fnBody(M4, 'complete_tenant_attachment');
    const permAt = body.indexOf('has_permission');
    const storedShortCircuit = body.indexOf("status = 'stored'");
    expect(permAt).toBeGreaterThan(-1);
    expect(storedShortCircuit).toBeGreaterThan(-1);
    expect(permAt).toBeLessThan(storedShortCircuit);
  });

  it('supabase headObject 读取 content-type 响应头，缺失返回 null', () => {
    const source = api('modules/ops/storage/supabase.ts');
    expect(source).toContain("response.headers.get('content-type')");
  });

  it('七牛 headObject 读取 stat 的 mimeType，空串按 null', () => {
    const source = api('modules/ops/storage/qiniu.ts');
    expect(source).toContain('body.mimeType');
    expect(source).toContain(': null');
  });

  it('reorder 拒绝重复 id（array_length 与 matched 双向校验）', () => {
    const body = fnBody(M4, 'reorder_tenant_attachments');
    expect(body).toContain('matched <> array_length(ordered, 1)');
  });
});

describe('R5-7：前端上传时机与不触发保存（正向确认）', () => {
  it('未保存的天不渲染上传入口且 load 不发列表请求', () => {
    const day = web('views/trade/routes/route-day-images.vue');
    expect(day).toContain('if (!props.persisted || !props.clientKey)');
    expect(day).toMatch(/v-if="canWrite && persisted"/);
    expect(day).toContain('if (uploadDisabled.value || limitReached.value) return;');
  });

  it('封面/配图上传不调用行程保存接口', () => {
    const cover = web('views/trade/routes/route-cover-field.vue');
    const day = web('views/trade/routes/route-day-images.vue');
    const upload = web('views/trade/routes/route-image-upload.ts');
    for (const source of [cover, day, upload]) {
      expect(source).not.toContain('replaceRouteItinerary');
    }
    expect(api('modules/route-images/routes.ts')).not.toContain('itinerary_version');
  });
});

describe('R5-8：验收口径未回退（正向确认）', () => {
  it('M4 迁移不触碰 order_itinerary_ready', () => {
    expect(M4).not.toContain('order_itinerary_ready');
  });

  it('route_cover→routes.id、route_itinerary_day→client_key 挂载键未变', () => {
    expect(M3).toContain("'route_cover'");
    expect(M4).toContain("attachment.entity_type = 'route_cover' and attachment.entity_id = requested_route_id");
    expect(M4).toContain('days.client_key');
    expect(M1).toContain('client_key');
  });
});

describe('R5-9：前端图片类型白名单（低）', () => {
  it('uploadRouteImage 应在 create 前拒绝 svg/gif 等非白名单图片类型', () => {
    const upload = web('views/trade/routes/route-image-upload.ts');
    const whitelisted =
      /image\/png[\s\S]{0,80}image\/jpeg[\s\S]{0,80}image\/webp/.test(upload) &&
      /includes\(/.test(upload);
    expect(whitelisted).toBe(true);
  });
});
