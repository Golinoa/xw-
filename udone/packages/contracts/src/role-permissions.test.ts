import { describe, expect, it } from 'vitest';
import { ROUTES, rolePermissionsResponseSchema, updateRolePermissionsRequestSchema } from './index';
import { ROLE_CODES, defaultRolePermissionEntries } from './role-permissions';

describe('role permissions contracts', () => {
  const matrix = {
    roles: [
      {
        role: 'operator',
        permissions: ['organization.read', 'customer.read'],
        dataScope: 'own',
      },
      {
        role: 'admin',
        permissions: ['organization.read', 'settings.manage'],
        dataScope: 'all',
      },
    ],
  };

  it('accepts a complete tenant role permission matrix response', () => {
    expect(rolePermissionsResponseSchema.safeParse(matrix).success).toBe(true);
  });

  it('rejects an unknown permission code on write', () => {
    expect(
      updateRolePermissionsRequestSchema.safeParse({
        role: 'operator',
        permissions: ['nope.read'],
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown role on write', () => {
    expect(
      updateRolePermissionsRequestSchema.safeParse({
        role: 'root',
        permissions: ['organization.read'],
      }).success,
    ).toBe(false);
  });

  it('registers read and write routes on the organization scope', () => {
    expect(ROUTES.getRolePermissions.method).toBe('GET');
    expect(ROUTES.getRolePermissions.path).toBe('/api/organizations/:id/role-permissions');
    expect(ROUTES.updateRolePermissions.method).toBe('PATCH');
    expect(ROUTES.updateRolePermissions.path).toBe('/api/organizations/:id/role-permissions');
  });
});

/**
 * 建租户时要把五个角色的默认权限一次写进 role_permissions。
 * 这是「新租户能用」的唯一起点：漏一个角色，那个角色登录后看到的就是白屏。
 */
describe('defaultRolePermissionEntries', () => {
  it('按 ROLE_CODES 的顺序给每个角色一条默认权限', () => {
    const entries = defaultRolePermissionEntries();
    expect(ROLE_CODES).toEqual(['admin', 'operator', 'finance', 'sales', 'departure']);
    expect(entries.map((entry) => entry.role)).toEqual([...ROLE_CODES]);
    expect(entries).toHaveLength(ROLE_CODES.length);
  });

  it('每条都带非空 permissions 与合法的 dataScope', () => {
    for (const entry of defaultRolePermissionEntries()) {
      expect(entry.permissions.length).toBeGreaterThan(0);
      expect(['all', 'own']).toContain(entry.dataScope);
    }
  });

  it('数据域与 ROLE_AUTHORIZATION 一致：财务与管理员看全量，其余只看自己', () => {
    const byRole = new Map(defaultRolePermissionEntries().map((entry) => [entry.role, entry]));
    expect(byRole.get('admin')?.dataScope).toBe('all');
    // finance 也必须是 all：对账要看全公司的收付款，只看自己录入的单永远对不上。
    expect(byRole.get('finance')?.dataScope).toBe('all');
    for (const role of ['operator', 'sales', 'departure'] as const) {
      expect(byRole.get(role)?.dataScope).toBe('own');
    }
  });

  it('返回的是权限数组的副本，调用方改动不会污染下一次建租户', () => {
    const admin = defaultRolePermissionEntries().find((entry) => entry.role === 'admin');
    expect(admin).toBeDefined();
    admin?.permissions.splice(0, admin.permissions.length);

    const second = defaultRolePermissionEntries().find((entry) => entry.role === 'admin');
    expect(second?.permissions.length).toBeGreaterThan(0);
  });
});
