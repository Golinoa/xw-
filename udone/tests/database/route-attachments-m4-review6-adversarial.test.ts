import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M4 第六轮对抗式复核（全新视角，2027-01-02）。
 *
 * 与既有断言互不影响的新文件；断言写「期望的正确行为」——失败即缺陷证据。
 * 本机无 supabase/psql/docker，全部是迁移文本与 API 源码静态取证，不等价于真 PG 运行时。
 */
const SQL = join(__dirname, '../../supabase/migrations');
const API = join(__dirname, '../../apps/api/src');

function sql(name: string): string {
  return readFileSync(join(SQL, name), 'utf8').replace(/\s+/g, ' ');
}

function api(...segments: string[]): string {
  return readFileSync(join(API, ...segments), 'utf8');
}

const M4 = sql('20270102000004_route_attachments_m4.sql');
// 2027-01-02 协调方重新裁决：0004 为首次发版前原地修订，0005 已合并回 0004 并删除。
const M5 = M4;

function fnBody(flat: string, name: string): string {
  const start = flat.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  expect(start, `${name} 不在迁移里`).toBeGreaterThan(-1);
  return flat.slice(start, flat.indexOf('$$;', start));
}

describe('R6-1：直调 create 传 pdf 占配额（B2 DB 白名单）', () => {
  it('route_cover/day/item 的 allowed_types 只含 image/png|jpeg|webp，pdf 只在其他实体分支', () => {
    const body = fnBody(M5, 'create_tenant_attachment');
    const routeBranch =
      /p_entity_type in \('route_cover', 'route_itinerary_day', 'route_itinerary_item'\)\s+then array\['image\/png', 'image\/jpeg', 'image\/webp'\]/.test(
        body,
      );
    expect(routeBranch).toBe(true);
    expect(body.indexOf("then array['image/png', 'image/jpeg', 'image/webp']")).toBeLessThan(
      body.indexOf("'application/pdf'"),
    );
  });
});

describe('R6-2：直调 complete 置 stored（B2 收权 + 受信参数）', () => {
  it('旧一参签名已 DROP、新五参只授 service_role，且强制校验 verified 大小/类型', () => {
    expect(M5).toMatch(/DROP FUNCTION IF EXISTS public\.complete_tenant_attachment \(uuid\)\s*;/);
    const grant =
      /GRANT EXECUTE ON FUNCTION public\.complete_tenant_attachment \([^)]*\) TO ([^;]*);/.exec(M5);
    expect(grant?.[1] ?? '').toContain('service_role');
    expect(grant?.[1] ?? '').not.toContain('authenticated');
    const body = fnBody(M5, 'complete_tenant_attachment');
    expect(body).toContain('p_verified_byte_size');
    expect(body).toContain('p_verified_content_type');
    expect(body).toContain('verification_required');
    expect(body).toContain('actor_has_permission');
  });

  it('actor_has_permission 与 has_permission 同样保留 admin 全权与租户覆盖优先', () => {
    const actor = fnBody(M5, 'actor_has_permission');
    expect(actor).toContain("member.role = 'admin'");
    expect(actor).toContain('COALESCE(override.permissions, ARRAY[grant_row.permission])');
    const grant =
      /GRANT EXECUTE ON FUNCTION public\.actor_has_permission \([^)]*\) TO ([^;]*);/.exec(M5);
    expect(grant?.[1] ?? '').not.toContain('authenticated');
  });
});

describe('R6-3：并发创建超配额（B3）', () => {
  it('配额检查前取事务级 advisory lock，键覆盖 org + entity_type + entity_id', () => {
    const body = fnBody(M5, 'create_tenant_attachment');
    const lockAt = body.indexOf('pg_advisory_xact_lock');
    const countAt = body.indexOf('select count(*) into existing_count');
    expect(lockAt).toBeGreaterThan(-1);
    expect(countAt).toBeGreaterThan(lockAt);
    expect(body).toMatch(/hashtextextended|hashtext/);
    expect(body).toMatch(
      /current_org_id::text \|\| ':' \|\| p_entity_type \|\| ':' \|\| p_entity_id::text/,
    );
  });
});

describe('R6-4：覆盖保存边界（新增天 + 删除天同一次保存，B1）', () => {
  it('保存前捕获旧 clientKey，removed = 旧 - 本次提交的 clientKey，新增天不在 removed 中', () => {
    const routes = api('modules/route-itinerary/routes.ts');
    const loadAt = routes.indexOf('await loadDayClientKeys(context, routeId)');
    const replaceAt = routes.indexOf("'rpc/replace_route_itinerary'");
    expect(loadAt).toBeGreaterThan(-1);
    expect(replaceAt).toBeGreaterThan(loadAt);
    expect(routes).toContain('previousClientKeys.filter((key) => !keptClientKeys.includes(key))');
    expect(routes).toContain('requested_removed_client_keys: [...removedClientKeys]');
  });
});

describe('R6-5：软删后恢复线路图（M1）', () => {
  it('软删只进回收站不物理删附件；恢复入口存在', () => {
    const routes = api('modules/routes/routes.ts');
    expect(routes.includes('purgeAttachments(')).toBe(false);
    expect(routes).toContain('restoreRoute');
  });
});

describe('R6-6：reorder 空列表 / 越界 / 重复（M2）', () => {
  it('空数组按 0 比较并返回 reordered，重复/越界由 matched 双向校验拦截', () => {
    const body = fnBody(M5, 'reorder_tenant_attachments');
    expect(body).toContain('coalesce(array_length(ordered, 1), 0)');
    expect(body).not.toContain('array_length(ordered, 1) is distinct from');
    expect(body).toContain('matched <> array_length(ordered, 1)');
    expect(body).toContain("jsonb_build_object('status', 'reordered', 'count', matched)");
  });
});

describe('R6-7：L2 换封面在 DB 配额下仍可用（旧封面仍被指针引用）', () => {
  it('route_cover 计数含「被引用 1 张 + 在途 pending 1 张」，阈值也必须允许 max_per_entity + 1', () => {
    const body = fnBody(M5, 'create_tenant_attachment');
    const coverBranchStart = body.indexOf("if p_entity_type = 'route_cover' then");
    const elseBranch = body.indexOf('else select count(*) into existing_count', coverBranchStart);
    expect(coverBranchStart).toBeGreaterThan(-1);
    expect(elseBranch).toBeGreaterThan(coverBranchStart);
    const coverBranch = body.slice(coverBranchStart, elseBranch);
    // 期望：封面分支的阈值允许「1 张被引用 + 1 张在途 pending」= max_per_entity + 1。
    expect(coverBranch).toContain('existing_count >= max_per_entity + 1');
  });
});

describe('R6-8：B1 purge 的 removed_keys 不得越权删除存活天/其他线路的附件', () => {
  it('purge_route_day_attachments 删除的条件必须校验 removed_keys 不属于存活天或有 route 归属限制', () => {
    const body = fnBody(M5, 'purge_route_day_attachments');
    const guardAgainstLiveDays =
      body.includes('not exists') && body.includes('route_itinerary_days');
    const scopedToRoute = /route_itinerary_days\s+as\s+days[\s\S]{0,200}requested_route_id/.test(
      body,
    );
    expect(guardAgainstLiveDays || scopedToRoute).toBe(true);
  });
});

describe('R6-9：pending 过期口径 API 预检与 DB 兜底一致', () => {
  it('API 预检不应把已过期 pending（超过 30 分钟）继续计入并永久 409', () => {
    const routes = api('modules/tenant-attachments/routes.ts');
    const precheck = routes.slice(
      routes.indexOf('const existing = await repository(context).list('),
      routes.indexOf('const result = await repository(context).create(body)'),
    );
    const excludesStalePending =
      /created_at|createdAt|pending_ttl|status\s*===\s*'stored'|expires/i.test(precheck);
    expect(excludesStalePending).toBe(true);
  });
});
