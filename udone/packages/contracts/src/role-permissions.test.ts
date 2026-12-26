import { describe, expect, it } from 'vitest';
import { ROUTES, rolePermissionsResponseSchema, updateRolePermissionsRequestSchema } from './index';
import { PERMISSIONS } from './permissions';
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

  it('数据域与 ROLE_AUTHORIZATION 一致：管理/财务/计调看全量，销售与操作员只看自己', () => {
    const byRole = new Map(defaultRolePermissionEntries().map((entry) => [entry.role, entry]));
    expect(byRole.get('admin')?.dataScope).toBe('all');
    // finance 也必须是 all：对账要看全公司的收付款，只看自己录入的单永远对不上。
    expect(byRole.get('finance')?.dataScope).toBe('all');
    // departure（计调）于 2026-12-18 客户确认稿起改为 all：「计调和财务看全部销售订单」。
    // 原先与 sales 同为 own，导致「所有销售订单数」这类指标对计调只能算出自己那部分。
    expect(byRole.get('departure')?.dataScope).toBe('all');
    // 销售与操作员仍按自己看：这两类的「自己」语义不同——sales 是我负责的单，
    // operator 是通用业务员，客户口径没有把它扩到全量。
    for (const role of ['operator', 'sales'] as const) {
      expect(byRole.get(role)?.dataScope).toBe('own');
    }
  });

  it('放宽计调的可见范围没有同时放宽它的写权限', () => {
    // 这条守的是「改 dataScope 时顺手补权限码」这个错：计调能看全公司订单，
    // 但不能审批资金、不能管成员、不能改公司设置。
    const departure = defaultRolePermissionEntries().find((entry) => entry.role === 'departure');
    expect(departure).toBeDefined();
    const granted = new Set(departure?.permissions ?? []);
    for (const forbidden of [
      PERMISSIONS.FINANCE_APPROVE,
      PERMISSIONS.MEMBER_MANAGE,
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.CUSTOMER_WRITE,
    ]) {
      expect(granted.has(forbidden), `departure must not hold ${forbidden}`).toBe(false);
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
