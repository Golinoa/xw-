import { z } from 'zod';

/**
 * 封团后修改申请契约（客户确认稿 订单管理 第 101 行）。
 *
 * 「封团后如需修改，**要先提交申请，老板同意后才能改**。」
 *
 * ## 流程
 *
 * 1. 销售在已封团（`completed`）的订单上提交申请（填原因）→ `pending`；
 * 2. 老板（`settings.manage`）审批 → `approved` / `rejected`；
 * 3. `approved` 放行**一次**修改；改完即 `consumed`。
 *
 * 为什么不复用 `approvalFlow`：那套是绑在 `finance_applications` 上的
 * （receipt/payment 两条流，kind 与 lineId 都在里面），不是通用骨架；
 * 而客户只要「老板同意」一级，多级流的复杂度用不上。
 */
export const ORDER_MODIFY_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'consumed',
] as const;
export const orderModifyRequestStatusSchema = z.enum(ORDER_MODIFY_REQUEST_STATUSES);
export type OrderModifyRequestStatus = z.infer<typeof orderModifyRequestStatusSchema>;

export const ORDER_MODIFY_REQUEST_STATUS_LABELS: Record<OrderModifyRequestStatus, string> = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已驳回',
  consumed: '已使用',
};

export const orderModifyRequestSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  reason: z.string(),
  status: orderModifyRequestStatusSchema,
  requestedBy: z.string().min(1),
  requestedAt: z.string(),
  decidedBy: z.string().optional(),
  decidedAt: z.string().optional(),
});
export type OrderModifyRequest = z.infer<typeof orderModifyRequestSchema>;

/** 提交申请。只有已封团订单可申请；同一订单同时只能有一条 pending。 */
export const createOrderModifyRequestSchema = z.object({
  orderId: z.string().min(1).max(64),
  reason: z.string().trim().min(1).max(1000),
});
export type CreateOrderModifyRequest = z.infer<typeof createOrderModifyRequestSchema>;

export const createOrderModifyRequestResponseSchema = z.object({
  request: orderModifyRequestSchema,
});

/** 审批：老板（settings.manage）批。 */
export const decideOrderModifyRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  /** 驳回原因（可选）。 */
  reason: z.string().trim().max(1000).nullable().optional(),
});
export type DecideOrderModifyRequest = z.infer<typeof decideOrderModifyRequestSchema>;

export const decideOrderModifyRequestResponseSchema = z.object({
  request: orderModifyRequestSchema,
});

export const orderModifyRequestListResponseSchema = z.object({
  items: z.array(orderModifyRequestSchema),
});

export const orderModifyParamsSchema = z.object({
  orderId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(64),
});
