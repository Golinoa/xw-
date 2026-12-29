import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  defaultRolePermissionEntries,
  updateRolePermissionsRequestSchema,
  rolePermissionsParamsSchema,
} from '@erp/contracts';
import { parseJson, parseParams, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { createRolePermissionsRepository } from './role-permissions-service';
import type { RolePermissionsRepository } from './role-permissions-service';

export const rolePermissionsRoutes = new Hono<ApiEnvironment>();
rolePermissionsRoutes.use('/api/organizations/*', requireAuth());

type ApiContext = Context<ApiEnvironment>;

function repository(context: ApiContext): RolePermissionsRepository {
  return (
    context.env.ROLE_PERMISSIONS_REPOSITORY ??
    createRolePermissionsRepository(
      context.env,
      context.get('authToken'),
      defaultRolePermissionEntries,
    )
  );
}

function selectedOrganization(context: ApiContext, organizationId: string) {
  const selected = context.req.header('X-Organization-ID');
  if (
    !selected ||
    selected !== organizationId ||
    organizationId !== context.get('auth').organizationId
  ) {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'You cannot manage permissions in this organization',
    );
  }
}

rolePermissionsRoutes.get(
  ROUTES.getRolePermissions.path,
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, rolePermissionsParamsSchema);
    selectedOrganization(context, organizationId);
    const roles = await repository(context).get(organizationId);
    return respond(context, 'getRolePermissions', { roles });
  },
);

rolePermissionsRoutes.patch(
  ROUTES.updateRolePermissions.path,
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const { id: organizationId } = parseParams(context, rolePermissionsParamsSchema);
    selectedOrganization(context, organizationId);
    const { role, permissions } = await parseJson(context, updateRolePermissionsRequestSchema);
    const roles = await repository(context).update(organizationId, role, permissions);
    return respond(context, 'updateRolePermissions', { roles });
  },
);
