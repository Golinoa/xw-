import { z } from 'zod';

/**
 * 首页岗位指标契约。
 *
 * ## 三个岗位看什么（客户确认稿 §一（一）、表 2）
 *
 * - **销售**：个人本月总订单数、已收款、未收款、已出团、未出团；
 * - **计调**：所有销售订单数、未出团、团中、已封团；
 * - **财务**：所有销售订单数、已封团、未封团、已收款、未收款、已付款、未付款
 *   （已付/未付带具体金额与占比）。
 *
 * ## 口径（已确认，见 journal 2026-12-18 的团队评审）
 *
 * 1. **订单数/收付款按创建日期；出团类指标按出团日期**。两个基准并列展示、
 *    各自标注——客户原话「本月」按自然月（1 号到月底）。
 * 2. **作废单不计入合计**（「另有 N 单已作废」单列提示）；软删除的单不进任何合计。
 * 3. 「已出团」= 出团日 <= 今天；「团中」= 出团日 <= 今天 <= 回团日；
 *    「已回团」= 回团日 < 今天。与 `order_trip_stage` 的派生口径同源。
 * 4. **已封团** = `status='completed'`（状态机的锁团）；**未封团** = 其他非作废状态。
 *    两者与「团中」正交（已封团也可能团中）。
 * 5. 「已收款/未收款」= 已确认收款 /（应收合计 − 已确认收款）；「已付款/未付款」同理。
 *    占比分母用**应付合计**（客户确认稿未定，团队裁定：与既有 paymentProgress 同源）。
 *
 * ## 为什么不复用 getDashboardOverview
 *
 * 那个端点给的是「按日收支折线 + 状态分布」——图表数据，没有岗位维度、
 * 没有出团阶段、没有按数据范围的收窄。首页岗位卡片是另一份查询，单独端点。
 * 但它**必须调用同一个口径函数**（`tenant_report` 与 `order_trip_stage`），
 * 不允许另起一套算法——这是 R-REPORT-01 的硬要求。
 */
export const dashboardRolesQuerySchema = z.object({
  /** 统计区间。默认由调用方传本月。 */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD'),
});
export type DashboardRolesQuery = z.infer<typeof dashboardRolesQuerySchema>;

/**
 * 一个岗位视角的指标。
 *
 * 全部用「整数或空」：某岗位不该看到的值就不出现（而不是给 0 或 null），
 * 避免前端把「没权限」显示成「0 个订单」。
 */
export const dashboardRoleMetricsSchema = z.object({
  /** 该视角的数据范围说明（own = 只看自己负责的；all = 全公司）。 */
  scope: z.enum(['own', 'all']),
  /** 订单数（按创建日期，作废单不计入）。 */
  orderCount: z.number().int().min(0),
  /** 已作废单数（单列显示，不进合计）。 */
  cancelledCount: z.number().int().min(0),
  /** 已收款（已确认）金额。 */
  receivedAmount: z.number(),
  /** 未收款金额（应收合计 − 已确认收款）。 */
  uncollectedAmount: z.number(),
  /** 已付款（已确认）金额。 */
  paidAmount: z.number(),
  /** 未付款金额（应付合计 − 已确认付款）。 */
  unpaidAmount: z.number(),
  /** 已封团（status=completed）的单数。 */
  sealedCount: z.number().int().min(0),
  /** 未封团（非 completed 的非作废单）的单数。 */
  unsealedCount: z.number().int().min(0),
  /** 行程阶段计数（按出团日期派生，与 order_trip_stage 同源）。 */
  notDepartedCount: z.number().int().min(0),
  inTripCount: z.number().int().min(0),
  returnedCount: z.number().int().min(0),
  /** 当周出团：本周（周一到周日）出团日落在区间内的单数。 */
  weekDepartingCount: z.number().int().min(0),
});
export type DashboardRoleMetrics = z.infer<typeof dashboardRoleMetricsSchema>;

export const dashboardRoleSchema = z.enum(['sales', 'departure', 'finance', 'admin', 'operator']);
export type DashboardRole = z.infer<typeof dashboardRoleSchema>;

export const dashboardRolesResponseSchema = z.object({
  /** 当前调用者的岗位视角（决定前端渲染哪一组卡片）。 */
  role: dashboardRoleSchema,
  /** 统计区间与基准（明示给前端标注：「订单数按创建日」「出团数按出团日」）。 */
  from: z.string(),
  to: z.string(),
  metrics: dashboardRoleMetricsSchema,
});
export type DashboardRolesResponse = z.infer<typeof dashboardRolesResponseSchema>;
