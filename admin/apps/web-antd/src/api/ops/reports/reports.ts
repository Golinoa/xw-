/**
 * 运营报表 API（契约：OPS_ROUTES.getOps*Report）。
 *
 * 本层只做「查询对象 → 端点 → 类型化响应」，不处理错误、不弹提示、不跳转。
 * 报表不分页，后端返回统计时间 `statisticsAt` 与筛选回显 `filtersEcho`。
 */
import type {
  DeploymentVersionReportQuery,
  DeploymentVersionReportResult,
  ExpiringEntitlementReportQuery,
  ExpiringEntitlementReportResult,
  ReceivableReportQuery,
  ReceivableReportResult,
  TenantSyncFailureReportQuery,
  TenantSyncFailureReportResult,
} from './types';

import { buildReportQuery, REPORT_ENDPOINTS, requestClient } from './endpoints';

/** 应收报表：按客户/合同/到期月份分组。 */
export function fetchReceivableReport(
  query: ReceivableReportQuery = {},
): Promise<ReceivableReportResult> {
  const search = buildReportQuery({
    contractId: query.contractId,
    customerId: query.customerId,
    dueFrom: query.dueFrom,
    dueTo: query.dueTo,
    groupBy: query.groupBy,
    status: query.status,
  });
  return requestClient.get<ReceivableReportResult>(
    `${REPORT_ENDPOINTS.receivables}${search}`,
  );
}

/** 临期权益：窗口天数缺省由服务端设置决定（默认 30 天）。 */
export function fetchExpiringEntitlementReport(
  query: ExpiringEntitlementReportQuery = {},
): Promise<ExpiringEntitlementReportResult> {
  const search = buildReportQuery({
    subjectType: query.subjectType,
    windowDays: query.windowDays,
  });
  return requestClient.get<ExpiringEntitlementReportResult>(
    `${REPORT_ENDPOINTS.expiringEntitlements}${search}`,
  );
}

/** 租户同步失败：可按命令类型与创建起始日筛选。 */
export function fetchTenantSyncFailureReport(
  query: TenantSyncFailureReportQuery = {},
): Promise<TenantSyncFailureReportResult> {
  const search = buildReportQuery({
    commandType: query.commandType,
    createdFrom: query.createdFrom,
  });
  return requestClient.get<TenantSyncFailureReportResult>(
    `${REPORT_ENDPOINTS.tenantSyncFailures}${search}`,
  );
}

/** 部署版本分布：缺省 status 由服务端取 active + maintenance。 */
export function fetchDeploymentVersionReport(
  query: DeploymentVersionReportQuery = {},
): Promise<DeploymentVersionReportResult> {
  const search = buildReportQuery({
    customerId: query.customerId,
    status: query.status,
  });
  return requestClient.get<DeploymentVersionReportResult>(
    `${REPORT_ENDPOINTS.deploymentVersions}${search}`,
  );
}
