import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 角色权限保存的 400 事故回归守卫。
 *
 * 线上表现：/roles 点「保存权限」→ PATCH /api/organizations/:id/role-permissions 400
 * 「提交的内容不合法，请检查后重试」。根因是 set_role_permissions 里手写的 allowed
 * 白名单没跟上新增权限，读出来的矩阵存不回去。
 *
 * 所以这里钉死两件事：
 * 1. 最新版本的 set_role_permissions 不再有手写权限白名单；
 * 2. 白名单来自 public.organization_role_permissions（鉴权链路的唯一真相）。
 */
const MIGRATIONS = join(import.meta.dirname, '..', '..', 'supabase', 'migrations');
const GUARD_FILE = '20261216100007_role_permission_catalog.sql';

describe('role permission catalog', () => {
  const sql = readFileSync(join(MIGRATIONS, GUARD_FILE), 'utf8');

  it('从权限目录表派生 allowed，而不是手写枚举', () => {
    expect(sql).toContain('FROM public.organization_role_permissions AS catalog');
    expect(sql).toMatch(/INTO allowed\s+FROM public\.organization_role_permissions/);
  });

  it('不再保留旧的手写权限白名单', () => {
    // 旧实现是 ARRAY['organization.read','member.manage', ...] 这类字面量枚举。
    const literalWhitelist = /allowed text\[\]\s*:=\s*ARRAY\[/;
    expect(sql).not.toMatch(literalWhitelist);
    expect(sql).not.toContain("'customer.restore','order.restore'");
  });

  it('未知权限码仍然拒绝，并在报错里点名是哪个码', () => {
    expect(sql).toContain("RAISE EXCEPTION 'Invalid role permissions payload (unknown: %)',");
    expect(sql).toContain('array_to_string(rejected');
  });

  it('保持函数授权口径：public/anon 收回，authenticated 与 service_role 可执行', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.set_role_permissions (text, text[]) FROM public, anon;',
    );
    expect(sql).toContain('TO authenticated, service_role;');
  });
});
