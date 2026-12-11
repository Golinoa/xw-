import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const sql = readFileSync(
  resolve(root, 'supabase/migrations/20261210000001_tenant_role_permissions.sql'),
  'utf8',
);

function bodyOf(functionName: string): string {
  const start = sql.search(
    new RegExp('create or replace function public\\.' + functionName + '\\s*\\(', 'i'),
  );
  if (start < 0) return '';
  const next = sql.indexOf('$$;', start);
  return sql.slice(start, next < 0 ? sql.length : next);
}

describe('tenant role permission overrides participate in authorization', () => {
  it('redefines has_permission to read tenant overrides before global defaults', () => {
    const body = bodyOf('has_permission');
    expect(body).not.toBe('');
    expect(body).toMatch(/organization_role_permission_overrides/i);
    expect(body).toMatch(/organization_role_permissions/i);
    expect(body).toMatch(/coalesce/i);
  });

  it('redefines get_current_auth_context so the API verifier sees overridden permissions', () => {
    const body = bodyOf('get_current_auth_context');
    expect(body).not.toBe('');
    expect(body).toMatch(/organization_role_permission_overrides/i);
    expect(body).toMatch(/coalesce/i);
  });

  it('keeps the override table writable only through the audited RPC', () => {
    expect(sql).toMatch(/revoke all on public\.organization_role_permission_overrides/i);
    expect(sql).toMatch(
      /grant select on public\.organization_role_permission_overrides to service_role/i,
    );
  });
});
