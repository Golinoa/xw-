/**
 * 运营报表域类型（reports）。
 *
 * 真源：`udone/packages/contracts/src/ops/reports.ts`（契约 §5.9 报表）。
 * 字段名严格照抄契约；金额一律 `number`（2 位小数）。
 */

export type OpsReportGroupBy = 'contract' | 'customer' | 'dueMonth';

export type OpsReportSubjectType = 'licence' | 'subscription';

export type OpsDeploymentLiveStatus = 'active' | 'maintenance';

export interface OpsReportCustomerRef {
  customerNo: string;
  id: string;
  name: string;
}

/** 应收报表查询（status 可重复传多个）。 */
export interface ReceivableReportQuery {
  contractId?: string;
  customerId?: string;
  dueFrom?: string;
  dueTo?: string;
  groupBy?: OpsReportGroupBy;
  status?: string[];
}

export interface ReceivableReportRow {
  count: number;
  key: string;
  label: string;
  overdueAmount: number;
  outstandingAmount: number;
  settledAmount: number;
  totalAmount: number;
}

export interface ReceivableReportTotals {
  count: number;
  overdueAmount: number;
  outstandingAmount: number;
  settledAmount: number;
  totalAmount: number;
}

export interface ReceivableReportResult {
  filtersEcho: {
    contractId: null | string;
    customerId: null | string;
    dueFrom: null | string;
    dueTo: null | string;
    groupBy: OpsReportGroupBy;
    status: null | string[];
  };
  groupBy: OpsReportGroupBy;
  rows: ReceivableReportRow[];
  statisticsAt: string;
  totals: ReceivableReportTotals;
}

export interface ExpiringEntitlementReportQuery {
  subjectType?: OpsReportSubjectType;
  windowDays?: number;
}

export interface ExpiringEntitlementReportRow {
  customer: OpsReportCustomerRef;
  daysRemaining: number;
  id: string;
  product: null | { id: string; name: string };
  status: string;
  subjectType: OpsReportSubjectType;
  validTo: string;
}

export interface ExpiringEntitlementReportResult {
  rows: ExpiringEntitlementReportRow[];
  statisticsAt: string;
  windowDays: number;
}

export interface TenantSyncFailureReportQuery {
  commandType?: string;
  createdFrom?: string;
}

export interface TenantSyncFailureReportRow {
  attemptCount: number;
  commandId: string;
  commandNo: string;
  commandType: string;
  customer: OpsReportCustomerRef;
  lastAttemptAt: null | string;
  lastErrorCategory: null | string;
  lastErrorCode: null | string;
  mapping: { id: string; mappingNo: string };
}

export interface TenantSyncFailureReportResult {
  rows: TenantSyncFailureReportRow[];
  statisticsAt: string;
}

export interface DeploymentVersionReportQuery {
  customerId?: string;
  status?: OpsDeploymentLiveStatus[];
}

export interface DeploymentVersionReportRow {
  customers: OpsReportCustomerRef[];
  instanceCount: number;
  version: string;
}

export interface DeploymentVersionReportResult {
  rows: DeploymentVersionReportRow[];
  statisticsAt: string;
  unknownVersionCount: number;
}
