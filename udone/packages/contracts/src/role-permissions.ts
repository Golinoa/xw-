import { z } from 'zod';
import {
  authorizationForRole,
  authRoleSchema,
  dataScopeSchema,
  permissionSchema,
  type AuthRole,
} from './permissions';

/**
 * 组织级角色权限矩阵。读接口返回所有角色，写接口一次改一个角色。
 * 未覆盖的角色在服务端回退 ROLE_AUTHORIZATION 全局默认。
 */
export const rolePermissionEntrySchema = z.object({
  role: authRoleSchema,
  permissions: z.array(permissionSchema),
  dataScope: dataScopeSchema,
});

export const rolePermissionsResponseSchema = z.object({
  roles: z.array(rolePermissionEntrySchema),
});

export const updateRolePermissionsRequestSchema = z.object({
  role: authRoleSchema,
  permissions: z.array(permissionSchema),
});

export const rolePermissionsParamsSchema = z.object({ id: z.string().min(1) });

export type RolePermissionEntry = z.infer<typeof rolePermissionEntrySchema>;
export type RolePermissionsResponse = z.infer<typeof rolePermissionsResponseSchema>;
export type UpdateRolePermissionsRequest = z.infer<typeof updateRolePermissionsRequestSchema>;

export const ROLE_CODES: AuthRole[] = ['admin', 'operator', 'finance', 'sales', 'departure'];

/** 全局默认矩阵：服务端读取时按角色合并租户覆盖，未被覆盖的角色用这里的默认。 */
export function defaultRolePermissionEntries(): RolePermissionEntry[] {
  return ROLE_CODES.map((role) => {
    const { permissions, dataScope } = authorizationForRole(role);
    return { role, permissions: [...permissions], dataScope };
  });
}
