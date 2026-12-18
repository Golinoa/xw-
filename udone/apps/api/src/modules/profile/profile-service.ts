import type { AuthContext } from '@erp/contracts';
import { ERROR_CODES } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { RestRequestError, createRestClient } from '../../lib/rest-client';

type ServiceStatus = 'active' | 'expired' | 'none' | 'suspended';

/** get_my_profile() 的列；有效期来自运营侧订阅，没开通就是 null。 */
type ProfileRow = {
  display_name: null | string;
  organization_name: null | string;
  service_ends_on: null | string;
  service_status: ServiceStatus;
};

export type Profile = {
  userId: string;
  displayName: null | string;
  organizationId: string;
  organizationName: string;
  role: AuthContext['role'];
  serviceEndsOn: null | string;
  serviceStatus: ServiceStatus;
};

async function readProfileRow(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
): Promise<ProfileRow> {
  const client = createRestClient(environment, token);
  try {
    const rows = await client.rest<ProfileRow[]>('rpc/get_my_profile', {
      method: 'POST',
      body: {},
      organizationId,
    });
    const row = rows[0];
    if (!row)
      throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Profile could not be loaded');
    return row;
  } catch (cause) {
    if (cause instanceof ApiHttpError) throw cause;
    if (cause instanceof RestRequestError) {
      // 401 是令牌过期：必须回 AUTH_REQUIRED，前端才会清 token 引导重新登录，
      // 否则用户只会看到一个「加载失败」的重试按钮，按一百次也不会好。
      if (cause.status === 401) {
        throw new ApiHttpError(401, ERROR_CODES.AUTH_REQUIRED, 'Authentication is required');
      }
      if (cause.status === 403) {
        throw new ApiHttpError(403, ERROR_CODES.FORBIDDEN, 'The profile is not available');
      }
      throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Profile could not be loaded');
    }
    throw cause;
  }
}

function toProfile(row: ProfileRow, identity: AuthContext): Profile {
  return {
    userId: identity.userId,
    displayName: row.display_name,
    organizationId: identity.organizationId,
    // 组织名拿不到时退回组织 ID：契约要求非空串，而默默变成空字符串会让页面显示一片空白。
    organizationName: row.organization_name ?? identity.organizationId,
    role: identity.role,
    serviceEndsOn: row.service_ends_on,
    serviceStatus: row.service_status,
  };
}

export async function getProfile(
  environment: ApiEnvironment['Bindings'],
  token: string,
  identity: AuthContext,
): Promise<Profile> {
  const row = await readProfileRow(environment, token, identity.organizationId);
  return toProfile(row, identity);
}

/**
 * 只允许改显示名。改完重读一次而不是本地拼装：有效期与组织名来自 SQL 的联表结果，
 * 自己拼一份就等于在这里维护第二套口径。
 */
export async function updateProfile(
  environment: ApiEnvironment['Bindings'],
  token: string,
  identity: AuthContext,
  displayName: string,
): Promise<Profile> {
  const client = createRestClient(environment, token);
  try {
    await client.rest('rpc/set_self_display_name', {
      method: 'POST',
      body: { requested_display_name: displayName },
      organizationId: identity.organizationId,
    });
  } catch (cause) {
    if (cause instanceof RestRequestError) {
      if (cause.status === 401) {
        throw new ApiHttpError(401, ERROR_CODES.AUTH_REQUIRED, 'Authentication is required');
      }
      // 22023 是数据库侧的长度校验：契约已经挡过 40 字，走到这里说明两边口径漂了，
      // 按用户输入错误回，不把内部原因漏给他。
      if (cause.upstream?.code === '22023' || cause.status === 400) {
        throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'The display name is invalid');
      }
      throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'The profile could not be updated');
    }
    throw cause;
  }
  return getProfile(environment, token, identity);
}
