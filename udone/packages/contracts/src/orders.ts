import { z } from 'zod';
import { listQuerySchema, pagedResponseSchema } from './pagination';

/**
 * 订单契约（R-ORDER-01/02/03、REQUIREMENTS.md §17）。
 *
 * 三条不可动摇的规则，写在这里而不是散落到 handler：
 * 1. 金额是 `numeric(14,2)` 语义，最多两位小数；服务端一律重算合计与利润，
 *    绝不采信前端传来的总计。
 * 2. `orderType`（正式/预订单）与 `status`（业务状态）是两个维度，不要合并：
 *    预订单确认出团后类型变 `active`，取消后状态变 `cancelled`，但类型保留。
 * 3. 状态只能通过具名动作迁移，不提供「直接改 status」的入口，否则非法跳转
 *    迟早从某个表单里漏进来。
 */

export const ORDER_TYPES = ['active', 'booking'] as const;
export const orderTypeSchema = z.enum(ORDER_TYPES);
export type OrderType = z.infer<typeof orderTypeSchema>;

export const ORDER_STATUSES = ['booking', 'active', 'completed', 'cancelled'] as const;
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

export const ORDER_ACTIONS = ['confirm', 'revert', 'lock', 'unlock', 'cancel', 'restore'] as const;
export const orderActionSchema = z.enum(ORDER_ACTIONS);
export type OrderAction = z.infer<typeof orderActionSchema>;

export const ORDER_SORT_FIELDS = ['createdAt', 'departureDate', 'orderNumber'] as const;

/** `numeric(14,2)`：12 位整数、2 位小数。 */
const MAX_MONEY = 999_999_999_999.99;

/**
 * 金额必须精确到分。用容差而不是 `multipleOf(0.01)`，因为后者在二进制浮点下
 * 会把 `0.07` 判成非法。
 */
export const moneySchema = z
  .number()
  .min(0)
  .max(MAX_MONEY)
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
    message: 'amount must not have more than two decimal places',
  });

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be an ISO date (YYYY-MM-DD)');

/** 团费类型：总团款 / 车费 / 门票 / 其他费用。空值留给历史行（未分类）。 */
export const TOUR_FEE_CATEGORIES = ['other', 'ticket', 'total', 'vehicle'] as const;
export const tourFeeCategorySchema = z.enum(TOUR_FEE_CATEGORIES);

/** 应收行：名称、金额与可选团费类型。 */
export const receivableLineInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  amount: moneySchema,
  feeCategory: tourFeeCategorySchema.nullable().optional(),
});
export type ReceivableLineInput = z.infer<typeof receivableLineInputSchema>;

/** 应付行必须指明供应商，否则无法进入结算与月结筛选（R-ORDER-01）。 */
export const payableLineInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  amount: moneySchema,
  supplierId: z.string().min(1).max(64),
});
export type PayableLineInput = z.infer<typeof payableLineInputSchema>;

/**
 * 更新请求里的金额行：`id` 是「这一行本来就存在」的凭据。
 *
 * 带 id 的行按 id 原地更新，不带 id 的行新增，数据库里有、请求里没有的行才删除。
 * 这不是为了省事：早先的「整表删掉再插入」会把 `confirmed_amount` /
 * `pending_amount` 一起清零——改一下线路名，客户已确认的收款就没了。
 *
 * id 只在这里出现，创建请求的 schema 不含 id：新建时行还不存在，
 * 允许传 id 只会得到一次「看起来生效、实际被忽略」的空操作。
 */
export const updateReceivableLineInputSchema = receivableLineInputSchema.extend({
  id: z.string().min(1).max(64).optional(),
});
export type UpdateReceivableLineInput = z.infer<typeof updateReceivableLineInputSchema>;

export const updatePayableLineInputSchema = payableLineInputSchema.extend({
  id: z.string().min(1).max(64).optional(),
});
export type UpdatePayableLineInput = z.infer<typeof updatePayableLineInputSchema>;

const orderFieldsShape = {
  customerId: z.string().min(1).max(64),
  orderType: orderTypeSchema,
  routeName: z.string().trim().max(100).nullable().optional(),
  departureDate: isoDateSchema.nullable().optional(),
  returnDate: isoDateSchema.nullable().optional(),
  adultCount: z.number().int().min(0).max(999),
  childCount: z.number().int().min(0).max(999),
  remark: z.string().max(2000).nullable().optional(),
};

/** 回团日期不得早于出团日期；两者都缺省时不做限制。 */
function dateOrderValid(value: { departureDate?: string | null; returnDate?: string | null }) {
  if (!value.departureDate || !value.returnDate) return true;
  return value.returnDate >= value.departureDate;
}

const dateOrderIssue = {
  message: 'returnDate must not be earlier than departureDate',
  path: ['returnDate'],
};

export const createOrderRequestSchema = z
  .object({
    ...orderFieldsShape,
    receivables: z.array(receivableLineInputSchema).max(50),
    payables: z.array(payableLineInputSchema).max(50),
  })
  .refine(dateOrderValid, dateOrderIssue);

/** 同一条明细在一份请求里出现两次，更新时会写两次，最后哪个值生效取决于执行顺序。 */
function duplicateLineIds(lines: { id?: string }[]): string | null {
  const seen = new Set<string>();
  for (const line of lines) {
    if (!line.id) continue;
    if (seen.has(line.id)) return line.id;
    seen.add(line.id);
  }
  return null;
}

/**
 * 更新订单：金额行按 id 增量合并。
 *
 * 语义是「请求即最终状态」——请求里没有的行会被删除，但只允许删除尚未发生
 * 收付款的行（有确认/在途金额时服务端返回 `ORDER_LINE_LOCKED`，而不是默默清零）。
 * 想彻底删除一条已经收过款的行，得先把款项处理掉，这是业务流程，不该由一次
 * 表单提交顺手完成。
 */
export const updateOrderRequestSchema = z
  .object({
    ...orderFieldsShape,
    receivables: z.array(updateReceivableLineInputSchema).max(50),
    payables: z.array(updatePayableLineInputSchema).max(50),
    version: z.number().int().min(1),
  })
  .refine(dateOrderValid, dateOrderIssue)
  .refine((value) => duplicateLineIds(value.receivables) === null, {
    message: 'the same receivable line id must not appear twice',
    path: ['receivables'],
  })
  .refine((value) => duplicateLineIds(value.payables) === null, {
    message: 'the same payable line id must not appear twice',
    path: ['payables'],
  });

export const assignOrderOwnersRequestSchema = z.object({
  salesOwnerId: z.string().nullable(),
  departureOwnerId: z.string().nullable(),
  version: z.number().int().min(1),
});
export type AssignOrderOwnersRequest = z.infer<typeof assignOrderOwnersRequestSchema>;

export const transitionOrderRequestSchema = z
  .object({
    action: orderActionSchema,
    /** 锁团/解锁必须说明原因，取消同样建议填写；具体必填性由服务端按动作判定。 */
    reason: z.string().trim().max(500).optional(),
    version: z.number().int().min(1),
  })
  .refine(
    (value) =>
      !['lock', 'unlock', 'cancel'].includes(value.action) || Boolean(value.reason?.length),
    { message: 'a reason is required for this action', path: ['reason'] },
  );

export const orderListQuerySchema = listQuerySchema(ORDER_SORT_FIELDS).extend({
  keyword: z.string().trim().max(100).optional(),
  status: orderStatusSchema.optional(),
  orderType: orderTypeSchema.optional(),
  customerId: z.string().min(1).max(64).optional(),
  departureFrom: isoDateSchema.optional(),
  departureTo: isoDateSchema.optional(),
});
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

export const orderParamsSchema = z.object({
  orderId: z.string().min(1).max(64),
});

export const orderReceivableSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** 历史行可能为 null，界面显示「未分类」，不要把它当作某个具体类型。 */
  feeCategory: tourFeeCategorySchema.nullable().default(null),
  amount: z.number(),
  confirmedAmount: z.number(),
  pendingAmount: z.number(),
  /** 剩余可申请金额，由服务端计算，前端不要自己相减。 */
  availableAmount: z.number(),
});
export type OrderReceivable = z.infer<typeof orderReceivableSchema>;

export const RESOURCE_ARRANGEMENT_TYPES = ['driver', 'hotel', 'other', 'ticket'] as const;
export const resourceArrangementTypeSchema = z.enum(RESOURCE_ARRANGEMENT_TYPES);

export const RESOURCE_ARRANGEMENT_STATUSES = [
  'arranged',
  'cancelled',
  'contacting',
  'pending',
] as const;
export const resourceArrangementStatusSchema = z.enum(RESOURCE_ARRANGEMENT_STATUSES);

/** 安排记录挂在应付行上；没有安排时前端按 pending 显示，不额外造一条空记录。 */
export const resourceArrangementSchema = z.object({
  contactAt: z.string().optional(),
  contactNote: z.string().optional(),
  status: resourceArrangementStatusSchema,
  type: resourceArrangementTypeSchema,
});
export type ResourceArrangement = z.infer<typeof resourceArrangementSchema>;

export const orderPayableSchema = orderReceivableSchema.extend({
  arrangement: resourceArrangementSchema.nullable().default(null),
  supplierId: z.string().min(1),
  supplierName: z.string(),
});
export type OrderPayable = z.infer<typeof orderPayableSchema>;

export const upsertResourceArrangementRequestSchema = z.object({
  contactNote: z.string().trim().max(1000).nullable().optional(),
  payableId: z.string().min(1),
  status: resourceArrangementStatusSchema,
  type: resourceArrangementTypeSchema,
});
export type UpsertResourceArrangementRequest = z.infer<
  typeof upsertResourceArrangementRequestSchema
>;

export const orderListItemSchema = z.object({
  id: z.string().min(1),
  orderNumber: z.string(),
  customerId: z.string().min(1),
  customerName: z.string(),
  orderType: orderTypeSchema,
  status: orderStatusSchema,
  /** 归属与指派只存 user_id；姓名由前端从成员列表映射，避免跨用户读 profiles。 */
  salesOwnerId: z.string().optional(),
  departureOwnerId: z.string().optional(),
  routeName: z.string().optional(),
  departureDate: z.string().optional(),
  returnDate: z.string().optional(),
  adultCount: z.number().int().min(0),
  childCount: z.number().int().min(0),
  personCount: z.number().int().min(0),
  receivableTotal: z.number(),
  payableTotal: z.number(),
  profit: z.number(),
  /**
   * 未收 / 未付金额（R-ORDER-03 要求列表直接展示）。由明细行算出，
   * 不是订单表上的列——订单表只有合计，`合计 − 已确认` 必须在算完之后才知道。
   */
  uncollectedAmount: z.number(),
  unpaidAmount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrderListItem = z.infer<typeof orderListItemSchema>;

export const orderDetailSchema = orderListItemSchema.extend({
  /** 取消前的业务状态。没有它，界面上无法说明「恢复」会回到哪个状态。 */
  previousStatus: orderStatusSchema.optional(),
  remark: z.string().optional(),
  /** 锁团原因，解锁后保留最后一次说明，便于追溯。 */
  statusReason: z.string().optional(),
  receivables: z.array(orderReceivableSchema),
  payables: z.array(orderPayableSchema),
  version: z.number().int().min(1),
});
export type OrderDetail = z.infer<typeof orderDetailSchema>;

export const orderListResponseSchema = pagedResponseSchema(orderListItemSchema);
export const orderResponseSchema = z.object({ order: orderDetailSchema });

export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;
export type UpdateOrderRequest = z.infer<typeof updateOrderRequestSchema>;
export type TransitionOrderRequest = z.infer<typeof transitionOrderRequestSchema>;
export type OrderListResponse = z.infer<typeof orderListResponseSchema>;
export type OrderResponse = z.infer<typeof orderResponseSchema>;
