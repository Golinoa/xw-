import type {
  DashboardRoleMetrics,
  HomeRemindersResponse,
  ReportResponse,
  SupplierReportResponse,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

type SupplierRow = {
  supplier_id: string;
  supplier_name: string;
  order_count: number;
  payable_amount: number;
  confirmed_amount: number;
};

type DailyFlowRow = {
  day: string;
  received: number | string;
  paid: number | string;
};

export interface ReportRepository {
  /** 整段区间的每日已确认收支，一次 RPC 取完（禁止按日循环调用 tenant）。 */
  daily(
    input: {
      from: string;
      to: string;
      includeCancelled: boolean;
    },
    organizationId: string,
  ): Promise<{ date: string; received: number; paid: number }[]>;
  tenant(
    input: {
      from: string;
      to: string;
      includeCancelled: boolean;
    },
    organizationId: string,
  ): Promise<ReportResponse>;
  suppliers(
    input: {
      from: string;
      to: string;
      includeCancelled: boolean;
    },
    organizationId: string,
  ): Promise<SupplierReportResponse>;
  /** 首页岗位视图指标（按岗位数据范围由 RLS 收窄）。 */
  roleMetrics(
    input: { from: string; to: string },
    organizationId: string,
  ): Promise<DashboardRoleMetrics>;
  /** 首页提醒（当周出团/下团、已付/未付）。 */
  homeReminders(organizationId: string): Promise<HomeRemindersResponse>;
}

export function reportRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): ReportRepository {
  const client = createRestClient(environment, token);
  const body = (input: { from: string; to: string; includeCancelled: boolean }) => ({
    requested_from: input.from,
    requested_to: input.to,
    requested_include_cancelled: input.includeCancelled,
  });

  return {
    async daily(input, organizationId) {
      const rows = await client.rest<DailyFlowRow[]>('rpc/tenant_daily_report', {
        method: 'POST',
        organizationId,
        body: body(input),
      });
      return rows.map((row) => ({
        date: row.day,
        received: Number(row.received),
        paid: Number(row.paid),
      }));
    },

    async tenant(input, organizationId) {
      // 函数返回 jsonb 标量，PostgREST 给的是对象而不是数组。
      const payload = await client.rest<ReportResponse | ReportResponse[]>('rpc/tenant_report', {
        method: 'POST',
        organizationId,
        body: body(input),
      });
      return Array.isArray(payload) ? payload[0]! : payload;
    },

    async suppliers(input, organizationId) {
      const rows = await client.rest<SupplierRow[]>('rpc/tenant_supplier_report', {
        method: 'POST',
        organizationId,
        body: body(input),
      });
      return {
        items: rows.map((row) => ({
          supplierId: row.supplier_id,
          supplierName: row.supplier_name,
          orderCount: row.order_count,
          payableAmount: row.payable_amount,
          confirmedAmount: row.confirmed_amount,
        })),
      };
    },

    /**
     * 首页岗位视图指标。
     *
     * 与 `tenant` 同一份口径函数家族（都读 `orders` + `order_receivables`/`payables`
     * 的 confirmed_amount），但它是「按岗位维度」的另一组聚合——不复用
     * `tenant_report` 是因为那个没有出团阶段、没有已封团/未封团。
     *
     * 函数是 SECURITY INVOKER，靠 orders 的 RLS 按岗位数据范围自动收窄：
     * 销售（own）只看自己的单，财务/计调（all）看全部——不需要在这里再判一次。
     */
    async roleMetrics(input, organizationId) {
      const payload = await client.rest<Record<string, unknown>[]>('rpc/tenant_role_metrics', {
        method: 'POST',
        organizationId,
        body: { requested_from: input.from, requested_to: input.to },
      });
      const row = Array.isArray(payload) ? payload[0] : payload;
      return row as unknown as DashboardRoleMetrics;
    },

    /**
     * 首页提醒（当周出团/下团、已付/未付）。
     *
     * 现算不落库：`tenant_home_reminders()` 是 STABLE 函数，按当前日期算，
     * 时区 Asia/Shanghai、本周周一到周日。数据范围仍靠 orders 的 RLS 收窄
     * （函数是 SECURITY INVOKER，与 roleMetrics 同一套）。
     */
    async homeReminders(organizationId) {
      const payload = await client.rest<Record<string, unknown>[]>('rpc/tenant_home_reminders', {
        method: 'POST',
        organizationId,
        body: {},
      });
      const row = Array.isArray(payload) ? payload[0] : payload;
      return row as unknown as HomeRemindersResponse;
    },
  };
}
