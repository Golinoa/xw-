import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationsDir = join(process.cwd(), 'supabase/migrations');
const initialSql = readFileSync(join(migrationsDir, '20270101000004_share_links.sql'), 'utf8');
const m5Sql = readFileSync(join(migrationsDir, '20270103000001_share_links_m5.sql'), 'utf8');

function functionBody(sql: string, name: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  if (start < 0) throw new Error(`function not found: ${name}`);
  const end = sql.indexOf('$$;', start);
  if (end < 0) throw new Error(`function body end not found: ${name}`);
  return sql.slice(start, end + 3);
}

describe('share links M5 migration static contract', () => {
  it('keeps token fixed at 43 characters and documents the existing 43-hex implementation', () => {
    expect(initialSql).toContain('CHECK (length(token) = 43)');
    expect(initialSql).toMatch(/generated_token := pg_catalog\.substr\(/);
    expect(m5Sql).toContain('两段 uuid 去连字符后截 43 位');
  });

  it('P2-13: share_links SELECT policy includes soft-deleted hosts and order own scope', () => {
    const policyStart = m5Sql.indexOf('CREATE POLICY share_links_select_reader');
    const policyEnd = m5Sql.indexOf('-- 公开读取 + 计数', policyStart);
    expect(policyStart).toBeGreaterThan(-1);
    expect(policyEnd).toBeGreaterThan(policyStart);
    const policy = m5Sql.slice(policyStart, policyEnd);
    expect(policy).toContain("public.share_link_host_exists ('route', entity_id, organization_id)");
    expect(policy).toContain("public.share_link_host_exists ('order', entity_id, organization_id)");
    // 软删宿主仍能列出并撤销：策略/宿主判定都不再用 host.deleted_at 过滤。
    expect(policy).not.toMatch(/deleted_at/);
    const helper = functionBody(m5Sql, 'share_link_host_exists');
    expect(helper).not.toMatch(/deleted_at/);
    expect(helper).toContain('coalesce(orders.sales_owner_id, orders.created_by)');
    expect(helper).toContain("public.current_data_scope () = 'all'");
    expect(helper).toContain('auth.uid ()');
  });

  it('resolve_share_link returns not_found for revoked, expired, deleted, inactive and cancelled hosts', () => {
    const body = functionBody(m5Sql, 'resolve_share_link');
    expect(body).toContain('target_link.revoked_at is not null');
    expect(body).toContain(
      'target_link.expires_at is not null and target_link.expires_at <= now()',
    );
    expect(body).toContain('route.deleted_at is null');
    expect(body).toContain('and route.is_active');
    expect(body).toContain('orders.deleted_at is null');
    expect(body).toContain("orders.status <> 'cancelled'");
    expect(body).toContain("return jsonb_build_object('status', 'not_found')");
  });

  it('throttles view counting to at most once per 60 seconds per token', () => {
    const body = functionBody(m5Sql, 'resolve_share_link');
    expect(body).toContain('view_count = link.view_count + 1');
    expect(body).toContain('last_viewed_at = now()');
    expect(body).toContain("interval '60 seconds'");
    expect(body).toContain('link.last_viewed_at is null');
    expect(body).toContain('link.last_viewed_at < now() - interval');
  });

  it('adds a non-counting verify_share_link with the same host validity rules and no UPDATE', () => {
    const body = functionBody(m5Sql, 'verify_share_link');
    expect(body).toContain('target_link.revoked_at is not null');
    expect(body).toContain(
      'target_link.expires_at is not null and target_link.expires_at <= now()',
    );
    expect(body).toContain('route.deleted_at is null');
    expect(body).toContain('and route.is_active');
    expect(body).toContain('orders.deleted_at is null');
    expect(body).toContain("orders.status <> 'cancelled'");
    expect(body).not.toMatch(/\bupdate\s+public\.share_links\b/i);
  });

  it('grants resolve/verify only to service_role and never to anon/authenticated/public', () => {
    const fromPublic =
      /REVOKE ALL ON FUNCTION public\.(resolve_share_link|verify_share_link) \(text\) FROM PUBLIC, anon, authenticated;/g;
    expect([...m5Sql.matchAll(fromPublic)]).toHaveLength(2);
    expect(m5Sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.resolve_share_link (text) TO service_role;',
    );
    expect(m5Sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.verify_share_link (text) TO service_role;',
    );
    // 初始迁移同样不允许 authenticated/anon 直调 resolve。
    expect(initialSql).toContain(
      'REVOKE ALL ON FUNCTION public.resolve_share_link (text) FROM PUBLIC, anon, authenticated;',
    );
    expect(initialSql).not.toMatch(
      /GRANT\s+EXECUTE ON FUNCTION public\.resolve_share_link \(text\) TO[^;]*(authenticated|anon)/,
    );
  });
});
