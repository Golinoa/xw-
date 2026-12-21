/**
 * 报表域端点清单与查询串构造。
 *
 * 契约：`udone/packages/contracts/src/routes.ts`（OPS_ROUTES.getOps*Report）。
 * 后端 `parseQuery` 用 `context.req.queries('status')` 只认重复的 `status=a&status=b`，
 * 因此这里用 `URLSearchParams` 自己拼查询串，不依赖 axios 的数组序列化。
 */
import { getOpsEnv } from '#/api/adapter/env';

const OPS_API_PREFIX = getOpsEnv().opsApiPrefix;

export const REPORT_ENDPOINTS = {
  deploymentVersions: `${OPS_API_PREFIX}/reports/deployment-versions`,
  expiringEntitlements: `${OPS_API_PREFIX}/reports/expiring-entitlements`,
  receivables: `${OPS_API_PREFIX}/reports/receivables`,
  tenantSyncFailures: `${OPS_API_PREFIX}/reports/tenant-sync-failures`,
} as const;

/** 把查询对象拼成 `?a=1&status=x&status=y`；空值（undefined/null/''）跳过。 */
export function buildReportQuery(
  params: Record<string, number | string | string[] | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== '') {
          search.append(key, item);
        }
      }
      continue;
    }
    search.append(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export { requestClient } from '#/api/request';
