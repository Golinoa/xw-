import type { CompanySettings, CompanySettingsData } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

/** 公司配置仓储：读走 RPC，写只走 RPC，应用不直接碰表。 */
export interface CompanySettingsRepository {
  get(organizationId: string): Promise<CompanySettings>;
  update(
    organizationId: string,
    data: CompanySettingsData,
    expectedVersion: number,
  ): Promise<{ settings?: CompanySettings; error?: 'VERSION_CONFLICT' | 'INVALID_DATA' }>;
  /**
   * 手动补跑「收付款均达 100% 后自动锁团」，返回本次真正锁掉的订单数。
   *
   * 幂等：函数只动 status = 'active' 的行，重复调用不会重复计数。
   */
  autoLock(organizationId: string): Promise<number>;
}

type SettingsRow = {
  organizationId: string;
  data: CompanySettingsData;
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
  /** 只读派生字段（附件用量汇总）。老环境迁移没部署时可能缺，读出后补 0。 */
  storageUsedBytes?: number | null;
  /** 只读派生字段（线路数按线路类型分组）。 */
  routeTypeCounts?: Record<string, number> | null;
};

/**
 * 把 RPC 返回的一行补齐成契约形状。
 *
 * storageUsedBytes / routeTypeCounts 是 get_company_settings() 现算的派生字段：
 * 迁移还没部署到某个环境时它们会缺，缺了就当 0 与空表——前端据此显示 0 B，
 * 而不是把 undefined 渲染成 NaN。
 */
function normalizeRow(row: SettingsRow): CompanySettings {
  const used = row.storageUsedBytes;
  return {
    data: (row.data ?? {}) as CompanySettingsData,
    organizationId: row.organizationId,
    routeTypeCounts: row.routeTypeCounts ?? {},
    storageUsedBytes: typeof used === 'number' && used >= 0 ? used : 0,
    updatedAt: row.updatedAt ?? null,
    updatedBy: row.updatedBy ?? null,
    version: row.version ?? 0,
  };
}

export function companySettingsRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): CompanySettingsRepository {
  const client = createRestClient(environment, token);

  async function fetchSettings(organizationId: string): Promise<CompanySettings> {
    // 这个函数返回单个 jsonb，PostgREST 给的是对象而不是数组。
    const payload = await client.rest<SettingsRow | SettingsRow[]>('rpc/get_company_settings', {
      method: 'POST',
      organizationId,
    });
    const row = Array.isArray(payload) ? payload[0] : payload;
    if (!row) {
      return {
        data: {},
        organizationId,
        routeTypeCounts: {},
        storageUsedBytes: 0,
        updatedAt: null,
        updatedBy: null,
        version: 0,
      };
    }
    return normalizeRow(row);
  }

  return {
    get: fetchSettings,

    async update(organizationId, data, expectedVersion) {
      const rows = await client.rest<
        Array<{ result: SettingsRow | null; error_code: string | null }>
      >('rpc/update_company_settings', {
        method: 'POST',
        organizationId,
        body: {
          requested_data: data,
          requested_expected_version: expectedVersion,
        },
      });
      const row = rows[0];
      if (row?.error_code === 'VERSION_CONFLICT') return { error: 'VERSION_CONFLICT' };
      if (row?.error_code === 'INVALID_DATA' || !row?.result) return { error: 'INVALID_DATA' };
      // 写入函数只回配置本体；派生字段（存储用量、线路数）在写完之后重新读一次，
      // 否则保存成功后页面的「已用 X」会退回到保存前的值或 undefined。
      return { settings: await fetchSettings(organizationId) };
    },

    async autoLock(organizationId) {
      // 返回标量 integer：PostgREST 给的是裸数字，但不同版本可能包一层单元素数组。
      const payload = await client.rest<number | number[] | null>(
        'rpc/auto_lock_completed_orders',
        {
          method: 'POST',
          organizationId,
          body: { target_organization_id: organizationId },
        },
      );
      const value = Array.isArray(payload) ? payload[0] : payload;
      return typeof value === 'number' ? value : 0;
    },
  };
}
