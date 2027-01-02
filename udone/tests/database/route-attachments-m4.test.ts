import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M4 静态取证（本机无 supabase/psql/docker）：证明迁移文本最终落成了什么，
 * 不等价于在真 PG 上跑过 RLS/ACL。运行时验证列为遗留项。
 */
const MIGRATION = '20270102000004_route_attachments_m4.sql';
const sql = readFileSync(join(__dirname, '../../supabase/migrations', MIGRATION), 'utf8');
const flat = sql.replace(/\s+/g, ' ');

/** 取某个函数的定义体（CREATE OR REPLACE FUNCTION … $$; 之间）。 */
function functionBody(name: string): string {
  const start = flat.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  expect(start, `${name} 不在迁移里`).toBeGreaterThan(-1);
  const end = flat.indexOf('$$;', start);
  return flat.slice(start, end);
}

describe('M4 迁移文件', () => {
  it('uses a 14-digit version prefix', () => {
    expect(MIGRATION).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
  });

  it('caps route attachments per entity inside the DB, not only in the API', () => {
    const body = functionBody('create_tenant_attachment');
    expect(body).toContain("when 'route_cover' then 1");
    expect(body).toContain("when 'route_itinerary_day' then 6");
    expect(body).toContain("when 'route_itinerary_item' then 6");
    expect(body).toContain('existing_count >= max_per_entity');
    expect(body).toContain("'attachment_limit_reached'");
  });

  it('checks the write permission before the stored short-circuit', () => {
    const body = functionBody('complete_tenant_attachment');
    const permission = body.indexOf('has_permission');
    const storedShortCircuit = body.indexOf("target_row.status = 'stored'");
    expect(permission).toBeGreaterThan(-1);
    expect(storedShortCircuit).toBeGreaterThan(-1);
    // 「已 stored 且有写权限 → 幂等 success」保留，但无写权限不能再因短路拿到 success。
    expect(permission).toBeLessThan(storedShortCircuit);
  });

  it('recycles orphan rows and returns the object paths for the Worker', () => {
    for (const name of ['purge_route_day_attachments', 'purge_route_attachments']) {
      const body = functionBody(name);
      expect(body).toContain('delete from public.tenant_attachments');
      expect(body).toContain("'storagePath'");
      expect(body).toContain('public.has_permission (\'route.write\')');
      expect(flat).toContain(`REVOKE ALL ON FUNCTION public.${name}`);
      expect(flat).toContain(`GRANT EXECUTE ON FUNCTION public.${name}`);
    }
  });

  it('keeps the day purge scoped to the kept client keys', () => {
    const body = functionBody('purge_route_day_attachments');
    expect(body).toContain('requested_keep_client_keys');
    // 契约升级（2027-01-02）：purge 不再反查 route_itinerary_days，改为按 removed_keys 删并扣 keep。
    expect(body).toContain('not (attachment.entity_id = any (keep_keys))');
    expect(body).toContain("attachment.entity_type = 'route_itinerary_day'");
  });

  it('purges every route image type when the route is deleted', () => {
    const body = functionBody('purge_route_attachments');
    expect(body).toContain("attachment.entity_type = 'route_cover'");
    expect(body).toContain("attachment.entity_type = 'route_itinerary_day'");
    expect(body).toContain("attachment.entity_type = 'route_itinerary_item'");
  });

  it('does not build expressions through pg_catalog.coalesce', () => {
    expect(sql).not.toContain('pg_catalog.coalesce');
  });
});
