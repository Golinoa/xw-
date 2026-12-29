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
  /** 登录邮箱；仅拥有 member.manage 的调用方拿得到（数据库函数按权限返回 NULL）。 */
  email?: string;
  createdAt?: string;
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

type MemberAccountRow = {
  created_at: string | null;
  display_name: string | null;
  email: string | null;
  role: AuthRole;
  status: 'active' | 'disabled';
  user_id: string;
};

/** 空串/NULL 的字段用「省略」表达，契约里它们是 optional，不用 null 混语义。 */
function toMember(row: MemberAccountRow): OrganizationMember {
  return {
    userId: row.user_id,
    role: row.role,
    status: row.status,
    ...(row.email ? { email: row.email } : {}),
    ...(row.display_name ? { displayName: row.display_name } : {}),
    ...(row.created_at ? { createdAt: row.created_at } : {}),
  };
}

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
      // 一次 RPC 取齐成员、显示名、邮箱与加入时间；邮箱由数据库函数按 member.manage
      // 决定是否返回 NULL，不在前端/服务层另写一套权限判断。软删除成员在函数里已过滤。
      const rows = await client.rest<MemberAccountRow[]>('rpc/list_organization_member_accounts', {
        method: 'POST',
        body: { requested_organization_id: organizationId },
        organizationId,
      });
      return rows.map(toMember);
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
