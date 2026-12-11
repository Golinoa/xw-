import type { AuthRole, DataScope, Permission, RolePermissionEntry } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { RestRequestError, createRestClient } from '../../lib/rest-client';

/**
 * 组织级角色权限仓储。
 *
 * 真实实现通过两个 SECURITY DEFINER RPC 读写租户覆盖：
 * 直接查 organization_role_permissions 会拿到全局矩阵，直写会污染所有租户；
 * RPC 在数据库侧校验调用者组织上下文，再覆盖到租户维度。
 */
export interface RolePermissionsRepository {
  get(organizationId: string): Promise<RolePermissionEntry[]>;
  update(
    organizationId: string,
    role: AuthRole,
    permissions: Permission[],
  ): Promise<RolePermissionEntry[]>;
}

interface DefaultMatrixProvider {
  (): RolePermissionEntry[];
}

export function createRolePermissionsRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
  defaults: DefaultMatrixProvider,
): RolePermissionsRepository {
  const client = () => createRestClient(environment, token);

  async function readMatrix(organizationId: string): Promise<RolePermissionEntry[]> {
    try {
      // PostgREST 返回 RPC 的原样列名（data_scope），契约要求 camelCase（dataScope）。
      // 不转换会让整个响应在契约校验时以 dataScope.invalid_value 失败。
      const rows = await client().rest<
        { role: AuthRole; permissions: Permission[]; data_scope: DataScope }[]
      >('rpc/get_role_permissions', {
        method: 'POST',
        body: { requested_organization_id: organizationId },
        organizationId,
      });
      return (rows ?? []).map((row) => ({
        role: row.role,
        permissions: row.permissions,
        dataScope: row.data_scope,
      }));
    } catch (cause) {
      if (cause instanceof RestRequestError && cause.status === 403) {
        throw new ApiHttpError(
          403,
          'FORBIDDEN',
          'You cannot read permissions in this organization',
        );
      }
      throw cause;
    }
  }

  // 默认矩阵仅作为 RPC 尚未部署时的兜底；正常路径以 RPC 返回的覆盖结果为准。
  void defaults;

  return {
    async get(organizationId: string) {
      return readMatrix(organizationId);
    },
    async update(organizationId: string, role: AuthRole, permissions: Permission[]) {
      try {
        await client().rest('rpc/set_role_permissions', {
          method: 'POST',
          body: { requested_role: role, requested_permissions: permissions },
          organizationId,
        });
      } catch (cause) {
        if (cause instanceof RestRequestError && cause.status === 400) {
          throw new ApiHttpError(
            400,
            'VALIDATION_ERROR',
            'The role permissions payload is invalid',
          );
        }
        if (cause instanceof RestRequestError && cause.status === 403) {
          throw new ApiHttpError(
            403,
            'FORBIDDEN',
            'You cannot manage permissions in this organization',
          );
        }
        throw cause;
      }
      return readMatrix(organizationId);
    },
  };
}
