import type { LeadSettings, UpdateLeadSettingsRequest } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

/**
 * 线索设置（公海回收规则）仓储。
 *
 * 两个 RPC 都返回单个 jsonb：PostgREST 给对象而不是数组，所以这里两种形状都接。
 * 缺行时数据库返回默认值，本层只做形状收敛，不自己发明默认值——否则前后端会出现
 * 两套「7 天」，改一边另一边不跟着变。
 */
const FALLBACK: LeadSettings = {
  assignLimit: 20,
  autoRecycleDays: 7,
  recycleRule: 'auto',
  allowDuplicatePhone: false,
  updatedAt: null,
  updatedByName: null,
};

function toSettings(payload: unknown): LeadSettings {
  const row = (Array.isArray(payload) ? payload[0] : payload) as
    Partial<LeadSettings> | null | undefined;
  if (!row || typeof row !== 'object') return { ...FALLBACK };
  return {
    assignLimit: typeof row.assignLimit === 'number' ? row.assignLimit : FALLBACK.assignLimit,
    autoRecycleDays:
      typeof row.autoRecycleDays === 'number' ? row.autoRecycleDays : FALLBACK.autoRecycleDays,
    recycleRule: row.recycleRule === 'manual' ? 'manual' : 'auto',
    allowDuplicatePhone: row.allowDuplicatePhone === true,
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
    updatedByName: typeof row.updatedByName === 'string' ? row.updatedByName : null,
  };
}

export interface LeadSettingsRepository {
  get(organizationId: string): Promise<LeadSettings>;
  update(input: UpdateLeadSettingsRequest, organizationId: string): Promise<LeadSettings>;
}

export function leadSettingsRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): LeadSettingsRepository {
  const client = createRestClient(environment, token);

  return {
    async get(organizationId) {
      const payload = await client.rest<unknown>('rpc/get_lead_settings', {
        method: 'POST',
        organizationId,
      });
      return toSettings(payload);
    },

    async update(input, organizationId) {
      const payload = await client.rest<unknown>('rpc/update_lead_settings', {
        method: 'POST',
        organizationId,
        body: {
          requested_assign_limit: input.assignLimit,
          requested_auto_recycle_days: input.autoRecycleDays,
          requested_recycle_rule: input.recycleRule,
          requested_allow_duplicate_phone: input.allowDuplicatePhone,
        },
      });
      return toSettings(payload);
    },
  };
}
