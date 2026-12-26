import { z } from 'zod';

/**
 * 首页提醒契约（客户确认稿 §一 表 2 的「建议提醒」列）。
 *
 * 三个岗位各看各的：
 * - 销售：当周出团（只看自己的单）
 * - 计调：当周出团、当周下团
 * - 财务：已付款 / 未付款（含金额与占比）
 *
 * 口径（客户原文）：
 * - 「当周按第一天日期算」「当周从周一到周日」→ 本周 = 周一..周日；
 * - 「提醒在首页显示的同时，还要发消息」→ 本端点给首页用（现算），
 *   定时任务另写站内通知（`notify_home_reminders`, 每天按天幂等）。
 *
 * 为什么现算而不是查表：提醒是「今天该看什么」的函数，日期一翻就变。
 * 存成列就得每天滚一次，漏一天全表错（与 `order_trip_stage` 同一理由）。
 */
export const homeRemindersResponseSchema = z.object({
  /** 今天（Asia/Shanghai）。 */
  today: z.string(),
  /** 本周区间（周一 → 周日）。 */
  weekStart: z.string(),
  weekEnd: z.string(),
  /** 当周出团（销售看自己的、计调看全公司的，服务端按数据范围收窄）。 */
  departingCount: z.number().int().min(0),
  /** 当周下团（回团日落在本周）。 */
  returningCount: z.number().int().min(0),
  /** 已付款（已确认）金额。 */
  paidAmount: z.number(),
  /** 未付款金额（应付合计 − 已确认付款）。 */
  unpaidAmount: z.number(),
  /** 应付合计（占比的分母）。 */
  payableTotal: z.number(),
  /** 已付占比（0..100，一位小数）。payableTotal 为 0 时是 0。 */
  paidPercent: z.number(),
  /** 未付占比。 */
  unpaidPercent: z.number(),
});
export type HomeRemindersResponse = z.infer<typeof homeRemindersResponseSchema>;

export const homeRemindersQuerySchema = z.object({});
export type HomeRemindersQuery = z.infer<typeof homeRemindersQuerySchema>;
