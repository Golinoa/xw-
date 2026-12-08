import { z } from 'zod';

/**
 * 仪表盘图表数据。
 *
 * 折线（按日收支）与饼图（订单状态分布）都来自与经营分析相同的
 * tenant_report() 口径：按日段逐日调用真实 RPC，整段调用一次取状态分布。
 * 前端不编造每日数字，缺失的日子就是 0（真实「当天没有收支」）。
 */
export const dashboardOverviewQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD'),
});
export type DashboardOverviewQuery = z.infer<typeof dashboardOverviewQuerySchema>;

export const dashboardDailyFlowSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  received: z.number(),
  paid: z.number(),
});
export type DashboardDailyFlow = z.infer<typeof dashboardDailyFlowSchema>;

export const dashboardStatusSliceSchema = z.object({
  status: z.string().min(1),
  count: z.number().int().min(0),
});
export type DashboardStatusSlice = z.infer<typeof dashboardStatusSliceSchema>;

export const dashboardOverviewResponseSchema = z.object({
  dateField: z.literal('createdAt'),
  from: z.string(),
  to: z.string(),
  daily: z.array(dashboardDailyFlowSchema),
  byStatus: z.array(dashboardStatusSliceSchema),
});
export type DashboardOverviewResponse = z.infer<typeof dashboardOverviewResponseSchema>;
