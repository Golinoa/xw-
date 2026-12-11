import { describe, expect, it } from 'vitest';
import { ROUTES, rolePermissionsResponseSchema, updateRolePermissionsRequestSchema } from './index';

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
