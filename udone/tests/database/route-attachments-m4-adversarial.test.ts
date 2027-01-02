import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M4 线路图片：对抗式复核（新增文件，不改既有断言）。
 *
 * 每条断言写的是「设计期望的安全/正确行为」，不是「当前实现」——失败即缺陷证据。
 * 本机无 supabase/psql/docker，全部是迁移文本与 Worker/前端源码的静态取证，
 * 不等于在真 PG 上跑过 RLS/ACL/并发。
 */
const MIGRATIONS = join(__dirname, '../../supabase/migrations');
const API = join(__dirname, '../../apps/api/src');
const WEB = join(__dirname, '../../../admin-clean/apps/web-antd/src');

function sql(name: string): string {
  return readFileSync(join(MIGRATIONS, name), 'utf8');
}

function source(...segments: string[]): string {
  return readFileSync(join(API, ...segments), 'utf8');
}

function web(...segments: string[]): string {
  return readFileSync(join(WEB, ...segments), 'utf8');
}

const M4 = sql('20270102000004_route_attachments_m4.sql');
const M5 = sql('20270102000005_route_attachments_m4_fix.sql');
const M1 = sql('20270101000001_route_itinerary_template.sql');

/**
 * 契约升级（2027-01-02 复核裁决）：修复放入增量迁移 20270102000005，不改已提交的 0004。
 * 静态取证改为「基线 0004 + 增量 0005 叠合」：0005 里 CREATE OR REPLACE 过的函数剔除
 * 0004 的旧定义；0005 里 DROP 掉的旧签名连同 0004 里该签名的 GRANT/REVOKE 一并剔除。
 */
function deployedMigrations(baseFile: string, fixFile: string): string {
  const base = sql(baseFile);
  const fix = sql(fixFile);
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
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
      .join('\\s*,\\s*');
    const stale = new RegExp(
      `(?:GRANT|REVOKE)[^;]*?ON FUNCTION public\\.${name}\\s*\\(\\s*${signature}\\s*\\)[^;]*;`,
      'g',
    );
    merged = merged.replace(stale, '');
  }
  return `${merged}\n${fix}`;
}

const M4_DEPLOYED = deployedMigrations(
  '20270102000004_route_attachments_m4.sql',
  '20270102000005_route_attachments_m4_fix.sql',
);
const flatM4 = M4_DEPLOYED.replace(/\s+/g, ' ');
const flatM1 = M1.replace(/\s+/g, ' ');

/** 全部迁移拼一份：唯一索引/约束可能落在别的文件里。 */
const ALL_SQL = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => readFileSync(join(MIGRATIONS, name), 'utf8'))
  .join('\n')
  .replace(/\s+/g, ' ');

function fnBody(flat: string, name: string): string {
  const start = flat.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  expect(start, `${name} 不在迁移里`).toBeGreaterThan(-1);
  const end = flat.indexOf('$$;', start);
  return flat.slice(start, end);
}

describe('ADV-1：覆盖保存/删天之后，日图孤儿回收能否定位到被删的天', () => {
  it('replace_route_itinerary 先物理删掉不在请求里的天', () => {
    const body = fnBody(flatM1, 'replace_route_itinerary');
    expect(body).toContain('delete from public.route_itinerary_days');
    expect(body).toContain('not (days.client_key = any (kept_keys))');
  });

  // 契约升级（2027-01-02 复核裁决）：旧断言按 buggy 实现要求 purge 里出现
  // `from public.route_itinerary_days as days`。正确的修法是「按调用方保存前捕获的
  // removed client_key 删，不再反查现存的天」，故断言改为验证入参与删除条件。
  it('purge_route_day_attachments 按 removed client_key 删除（不再反查现存的天）', () => {
    const body = fnBody(flatM4, 'purge_route_day_attachments');
    expect(body).toContain('requested_removed_client_keys');
    expect(body).not.toContain('route_itinerary_days');
    expect(body).toMatch(/attachment\.entity_id = any \(removed_keys\)/);
  });

  it('保存后回收仍能定位被删天的图（不能只依赖已删的天行）', () => {
    const purgeReliesOnLiveDays = fnBody(flatM4, 'purge_route_day_attachments').includes(
      'from public.route_itinerary_days as days',
    );
    const replaceDeletesDayRows = fnBody(flatM1, 'replace_route_itinerary').includes(
      'delete from public.route_itinerary_days',
    );
    // 两者同时成立 ⇒ 回收子查询永远查不到刚被删掉的天 ⇒ 日图行与对象永久遗留。
    expect(purgeReliesOnLiveDays && replaceDeletesDayRows).toBe(false);
  });
});

describe('ADV-2：complete 的大小/类型对账是否可被直调 RPC 绕过', () => {
  it('DB 的 complete_tenant_attachment 自己也校验存储事实（byte_size / content_type）', () => {
    const body = fnBody(flatM4, 'complete_tenant_attachment');
    expect(body).toContain('byte_size');
    expect(body).toContain('content_type');
  });

  it('complete_tenant_attachment 不应授予 authenticated（否则绕过 Worker 的 HEAD 对账）', () => {
    const grant =
      /GRANT EXECUTE ON FUNCTION public\.complete_tenant_attachment \(uuid\) TO ([^;]*);/.exec(
        flatM4,
      );
    expect(grant?.[1] ?? '').not.toContain('authenticated');
  });
});

describe('ADV-3：配额 DB 兜底的并发与占用', () => {
  it('create 的「先计数再插入」必须有锁或唯一约束兜底', () => {
    const body = fnBody(flatM4, 'create_tenant_attachment');
    const hasLock =
      body.includes('for update') || body.includes('pg_advisory') || body.includes('on conflict');
    const hasUniqueCoverIndex = /CREATE UNIQUE INDEX[^;]*route_cover/i.test(ALL_SQL);
    expect(hasLock || hasUniqueCoverIndex).toBe(true);
  });

  it('待上传（pending）的行不应长期占用配额', () => {
    const body = fnBody(flatM4, 'create_tenant_attachment');
    expect(body).toContain("attachment.status = 'stored'");
  });
});

describe('ADV-4：软删线路后的可恢复性', () => {
  it('软删线路只是进回收站，不能同时物理销毁封面与日图行', () => {
    const routes = source('modules/routes/routes.ts');
    expect(routes.includes('repository.remove(') && routes.includes('purgeAttachments(')).toBe(
      false,
    );
  });
});

describe('ADV-5：换封面的失败中间态', () => {
  it('换封面不得先摘旧（旧指针先清空，上传失败即永久丢封面）', () => {
    const field = web('views/trade/routes/route-cover-field.vue');
    const clearFirst = /attachmentId: null[\s\S]{0,600}uploadRouteImage/.test(field);
    expect(clearFirst).toBe(false);
  });
});

describe('ADV-6：reorder 的空列表语义', () => {
  it('reorder RPC 不应把 array_length 的 NULL 与 count(*) 混用', () => {
    const body = fnBody(flatM4, 'reorder_tenant_attachments');
    // 空数组时 array_length('{}',1) 是 NULL；`NULL is distinct from 0` 为真，
    // 于是「0 张图」被误判成 attachment_not_found，而不是「无可排序」。
    expect(body).not.toContain('array_length(ordered, 1) is distinct from');
  });
});
