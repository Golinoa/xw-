import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M4 第七轮对抗式复核（全新视角，2027-01-02）。
 * 新文件，不改已有断言；静态取证（本机无 PG 运行时）+ API 源码证据。
 */
const SQL = join(__dirname, '../../supabase/migrations');
const API = join(__dirname, '../../apps/api/src');

function sql(name: string): string {
  return readFileSync(join(SQL, name), 'utf8').replace(/\s+/g, ' ');
}
function api(...segments: string[]): string {
  return readFileSync(join(API, ...segments), 'utf8');
}
function fnBody(flat: string, name: string): string {
  const start = flat.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  expect(start, `${name} 不存在`).toBeGreaterThan(-1);
  return flat.slice(start, flat.indexOf('$$;', start));
}

const M4 = sql('20270102000004_route_attachments_m4.sql');

describe('R7-1：墓碑表不可被 anon/authenticated 直写（PostgREST 伪造墓碑）', () => {
  it('表启用 RLS、REVOKE ALL 给 PUBLIC/anon/authenticated，且全量迁移中没有对墓碑表的 GRANT/POLICY', () => {
    expect(M4).toMatch(
      /CREATE TABLE IF NOT EXISTS public\.route_itinerary_day_tombstones[\s\S]*?PRIMARY KEY \(route_id, client_key\)/,
    );
    expect(M4).toContain(
      'ALTER TABLE public.route_itinerary_day_tombstones ENABLE ROW LEVEL SECURITY',
    );
    expect(M4).toMatch(
      /REVOKE ALL ON TABLE public\.route_itinerary_day_tombstones FROM PUBLIC, anon, authenticated/,
    );
    for (const file of readdirSync(SQL).filter((name) => name.endsWith('.sql'))) {
      const text = sql(file);
      const grants = text.match(
        /GRANT [^;]*ON (TABLE )?public\.route_itinerary_day_tombstones[^;]*;/g,
      );
      expect(grants, `${file} 不应给墓碑表授权`).toBeNull();
      expect(text, `${file} 不应给墓碑表建 policy`).not.toMatch(
        /CREATE POLICY[^;]*ON public\.route_itinerary_day_tombstones/i,
      );
      if (file === '20270102000004_route_attachments_m4.sql') continue;
      expect(
        text.match(/insert into public\.route_itinerary_day_tombstones/gi)?.length ?? 0,
        `${file} 不应直接 INSERT 墓碑`,
      ).toBe(0);
    }
  });
});

describe('R7-2：墓碑只能由 replace 在本线路删天前同事务写入（不可伪造跨线路归属）', () => {
  const replace = fnBody(M4, 'replace_route_itinerary');
  it('墓碑 INSERT 仅从本线路 route_itinerary_days 选取，且严格早于删天', () => {
    expect(replace).toContain('insert into public.route_itinerary_day_tombstones as tombstone');
    const insertAt = replace.indexOf('insert into public.route_itinerary_day_tombstones');
    const deleteAt = replace.indexOf('delete from public.route_itinerary_days');
    expect(insertAt).toBeGreaterThan(-1);
    expect(deleteAt).toBeGreaterThan(insertAt);
    const insertStmt = replace.slice(insertAt, deleteAt);
    expect(insertStmt).toContain('from public.route_itinerary_days as days');
    expect(insertStmt).toContain('days.route_id = requested_route_id');
    expect(insertStmt).toContain('days.organization_id = current_org_id');
    expect(insertStmt).toContain('not (days.client_key = any (kept_keys))');
    // 只有 replace 写墓碑（另一处写墓碑的迁移不存在）
    for (const file of readdirSync(SQL).filter((name) => name.endsWith('.sql'))) {
      if (file === '20270102000004_route_attachments_m4.sql') continue;
      expect(sql(file).toLowerCase()).not.toContain('route_itinerary_day_tombstones');
    }
  });
  it('全量校验与版本/权限检查都在写墓碑之前，失败路径直接 return（同事务回滚）', () => {
    const insertAt = replace.indexOf('insert into public.route_itinerary_day_tombstones');
    expect(replace.indexOf('VERSION_CONFLICT')).toBeLessThan(insertAt);
    expect(replace.indexOf('INVALID_ITINERARY')).toBeLessThan(insertAt);
    expect(replace).not.toMatch(/exception when/i);
  });
});

describe('R7-3：purge 拒绝存活天与无墓碑 key，且删除条件再带存活天兜底', () => {
  const purge = fnBody(M4, 'purge_route_day_attachments');
  it('先查存活天（全组织）再查墓碑，任一不满足直接返回拒绝状态', () => {
    const liveAt = purge.indexOf("'live_day_protected'");
    const tombAt = purge.indexOf("'invalid_removed_client_keys'");
    const deleteAt = purge.indexOf('delete from public.tenant_attachments');
    expect(liveAt).toBeGreaterThan(-1);
    expect(tombAt).toBeGreaterThan(liveAt);
    expect(deleteAt).toBeGreaterThan(tombAt);
    expect(purge).toMatch(
      /from public\.route_itinerary_days as days\s+where days\.organization_id = current_org_id\s+and days\.client_key = requested\.client_key/,
    );
    expect(purge).toMatch(
      /from public\.route_itinerary_day_tombstones as tombstone\s+where tombstone\.organization_id = current_org_id\s+and tombstone\.route_id = requested_route_id\s+and tombstone\.client_key = requested\.client_key/,
    );
  });
  it('无墓碑的历史孤儿 key 会被判 invalid_removed_client_keys（不会被静默删）', () => {
    expect(purge).toMatch(
      /if unproven_key_count > 0 then return jsonb_build_object\('status', 'invalid_removed_client_keys'\)/,
    );
  });
});

describe('R7-4：API 保存流程 removed = 旧 − 新，且 purge 在 replace 成功之后', () => {
  const routes = api('modules/route-itinerary/routes.ts');
  it('旧 key 在 replace 之前读取；removed 为差集；keep 为本次提交；新增天不被误删', () => {
    const loadAt = routes.indexOf('await loadDayClientKeys(context, routeId)');
    const replaceAt = routes.indexOf("'rpc/replace_route_itinerary'");
    const purgeCallAt = routes.indexOf('await purgeRemovedDayImages(');
    expect(loadAt).toBeGreaterThan(-1);
    expect(replaceAt).toBeGreaterThan(loadAt);
    expect(purgeCallAt).toBeGreaterThan(replaceAt);
    expect(routes).toContain('previousClientKeys.filter((key) => !keptClientKeys.includes(key))');
    expect(routes).toContain('requested_keep_client_keys: kept');
    expect(routes).toContain('requested_removed_client_keys: [...removedClientKeys]');
    // 失败（error_code 非空）路径在 purge 之前 throw
    const failThrow = routes.indexOf('if (!outcome || outcome.error_code)');
    expect(failThrow).toBeGreaterThan(replaceAt);
    expect(failThrow).toBeLessThan(purgeCallAt);
  });
});

describe('R7-5：API 预检与 DB pending TTL 口径一致，409 reason 统一', () => {
  const t = api('modules/tenant-attachments/routes.ts');
  it('TTL 常量 30 分钟；stored 或未过期 pending；过期 pending 不阻塞；409 ATTACHMENT_LIMIT_REACHED', () => {
    expect(t).toMatch(/ATTACHMENT_PENDING_TTL_MS = 30 \* 60 \* 1000/);
    expect(t).toContain("if (attachment.status === 'stored') return true;");
    expect(t).toContain('createdAt > pendingCutoff');
    expect(t).toContain("{ reason: 'ATTACHMENT_LIMIT_REACHED' }");
    const db = fnBody(M4, 'create_tenant_attachment');
    expect(db).toContain("pending_ttl constant interval := interval '30 minutes'");
    expect(db).toMatch(
      /attachment\.status = 'stored'\s+or attachment\.created_at > now\(\) - pending_ttl/,
    );
  });
  it('API 预检失败不会调用 create（并发仍由 DB advisory lock 兜底）', () => {
    const checkAt = t.indexOf('if (existing.length >= policy.maxPerEntity + inFlightSlots)');
    const createAt = t.indexOf('const result = await repository(context).create(body)');
    expect(checkAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(checkAt);
    expect(t.slice(checkAt, createAt)).toContain('ATTACHMENT_LIMIT_REACHED');
  });
});

describe('R7-6：迁移无重载残留，墓碑在 purge/删线路时清理', () => {
  it('purge_route_day_attachments 只有三参签名（旧两参先 DROP）；replace 只有一份定义', () => {
    expect(M4).toMatch(
      /DROP FUNCTION IF EXISTS public\.purge_route_day_attachments \(uuid, uuid\[\]\);/,
    );
    const defs = [
      ...M4.matchAll(/CREATE OR REPLACE FUNCTION public\.purge_route_day_attachments\s*\(/g),
    ];
    expect(defs.length).toBe(1);
    const replaceDefs = [
      ...M4.matchAll(/CREATE OR REPLACE FUNCTION public\.replace_route_itinerary\s*\(/g),
    ];
    expect(replaceDefs.length).toBe(1);
  });
  it('purge 与 purge_route_attachments 都清理墓碑（不会无限增长）', () => {
    const purge = fnBody(M4, 'purge_route_day_attachments');
    expect(purge).toContain('delete from public.route_itinerary_day_tombstones as tombstone');
    const routePurge = fnBody(M4, 'purge_route_attachments');
    expect(routePurge).toMatch(
      /delete from public\.route_itinerary_day_tombstones as tombstone\s+where tombstone\.organization_id = current_org_id\s+and tombstone\.route_id = requested_route_id/,
    );
  });
});

describe('R7-7（残存绕过口）：purge_route_attachments 未防护 client_key 跨线路碰撞', () => {
  // route_itinerary_days 的唯一键是 (route_id, client_key)，client_key 由客户端在
  // replace_route_itinerary 里任意提供；tenant_attachments.entity_id 只存 client_key，
  // 不含 route_id。攻击者（同组织 route.write）可建线路 B，回填受害者线路 A 存活天的
  // client_key，再调用 purge_route_attachments(B)：该函数的分支
  // `entity_id in (select days.client_key ... where days.route_id = B)` 会把 A 存活天的
  // 附件行当作 B 的删除（且不检查该 key 是否仍被其它线路的存活天引用）。
  it('删线路的 purge_route_attachments 应排除仍被其它线路存活天引用的 client_key', () => {
    const routePurge = fnBody(M4, 'purge_route_attachments');
    const dayBranch = routePurge.slice(
      routePurge.indexOf("attachment.entity_type = 'route_itinerary_day'"),
      routePurge.indexOf("attachment.entity_type = 'route_itinerary_item'"),
    );
    // 期望的防护：本线路天分支里的 key 不能同时是别条线路的存活天
    expect(dayBranch).toMatch(
      /not exists \(\s*select 1\s+from public\.route_itinerary_days as other/,
    );
  });
});
