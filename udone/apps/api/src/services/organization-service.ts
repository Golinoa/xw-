import type { AuthRole } from '@erp/contracts';
import type { ApiEnvironment } from '../middleware/auth';
import { createRestClient } from '../lib/rest-client';

export interface OrganizationMembership {
  organizationId: string;
  organizationName: string;
  role: AuthRole;
}

export interface OrganizationMember {
  displayName?: string;
  userId: string;
  role: AuthRole;
  status: 'active' | 'disabled';
}

export interface OrganizationRepository {
  getMemberships(userId: string): Promise<OrganizationMembership[]>;
  findMembership(userId: string, organizationId: string): Promise<OrganizationMembership | null>;
  listMembers(organizationId: string): Promise<OrganizationMember[]>;
}

type MembershipRow = {
  organization_id: string;
  role: AuthRole;
  organizations: { name: string } | null;
};

function toMembership(row: MembershipRow): OrganizationMembership {
  if (!row.organizations) throw new Error('Organization membership has no organization');
  return {
    organizationId: row.organization_id,
    organizationName: row.organizations.name,
    role: row.role,
  };
}

export function createSupabaseOrganizationRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): OrganizationRepository {
  const client = createRestClient(environment, token);

  return {
    async getMemberships(userId) {
      const rows = await client.rest<MembershipRow[]>(
        `organization_members?user_id=eq.${encodeURIComponent(userId)}&status=eq.active&select=organization_id,role,organizations(name)`,
      );
      return rows.map(toMembership);
    },

    async findMembership(userId, organizationId) {
      const rows = await client.rest<MembershipRow[]>(
        `organization_members?user_id=eq.${encodeURIComponent(userId)}&organization_id=eq.${encodeURIComponent(organizationId)}&status=eq.active&select=organization_id,role,organizations(name)&limit=1`,
      );
      return rows[0] ? toMembership(rows[0]) : null;
    },

    async listMembers(organizationId) {
      const rows = await client.rest<
        Array<{ user_id: string; role: AuthRole; status: 'active' | 'disabled' }>
      >(
        `organization_members?organization_id=eq.${encodeURIComponent(organizationId)}&select=user_id,role,status`,
        { organizationId },
      );
      const names = await client.rest<Array<{ user_id: string; display_name: string | null }>>(
        'rpc/list_member_display_names',
        { organizationId },
      );
      const displayNames = new Map(names.map((row) => [row.user_id, row.display_name]));
      return rows.map((row) => ({
        userId: row.user_id,
        role: row.role,
        status: row.status,
        ...(displayNames.get(row.user_id)
          ? /* v8 ignore next -- displayNames 的值只有 string|null，真值分支已排除 null，?? 右侧运行期取不到 */ {
              displayName: displayNames.get(row.user_id) ?? '',
            }
          : {}),
      }));
    },
  };
}

export function organizationRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): OrganizationRepository {
  return (
    environment.ORGANIZATION_REPOSITORY ?? createSupabaseOrganizationRepository(environment, token)
  );
}
