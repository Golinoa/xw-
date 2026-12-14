import { z } from 'zod';
import { listQuerySchema, pagedResponseSchema } from './pagination';
import { isoDateSchema, moneySchema } from './orders';

/**
 * 收付款申请与审批契约（R-FIN-02 / R-FIN-03 / R-APPROVAL-02）。
 *
 * 这一份契约描述的是「钱怎么进来、怎么出去」的**审批过程**，不是余额本身：
 * 余额口径在 `finance.ts` 的纯函数里，两边不重叠。刻意不在这里放
 * `confirmedAmount` 之类的计算字段——申请只携带自己那一笔的金额，
 * 汇总永远由服务端和前端各自从同一份 `summarizeAmountLines` 得到。
 *
 * 三条从数据库层继承下来的规则，写在这里是为了让越界请求在边界就被挡住：
 * 1. 一笔申请只能挂在一行金额明细上，收款挂应收、付款挂应付，不存在
 *    「挂订单」的写法。跨订单或跨租户的明细 id 在库里不成立，这里先按
 *    `kind` 与 `lineId` 的必填把话说明白。
 * 2. 待审占用额度但不计入已收/已付。所以「可申请余额」必须先扣掉在途，
 *    前端提交前用 `applicableReceivable` / `applicablePayable` 做上限，
 *    服务端再用函数里的 `available_amount` 复核。
 * 3. 驳回必须写意见，撤回与撤销终审必须写原因。库函数各自返回
 *    `REASON_REQUIRED`，这里用 refine 提前拦一次——边界返回 400 比让用户
 *    点完按钮再看 409 好得多，而库里的那一道仍然保留（防御不做减法）。
 */

export const FINANCE_APPLICATION_KINDS = ['receipt', 'payment'] as const;
export const financeApplicationKindSchema = z.enum(FINANCE_APPLICATION_KINDS);
export type FinanceApplicationKind = z.infer<typeof financeApplicationKindSchema>;

/**
 * 记录里可能出现的 kind。
 *
 * `refund` 只能由退款端点产生：创建申请的端点仍然只收 `receipt` / `payment`——
 * 退款必须挂在一条已确认的收款上，只给 kind 不够（还得说清退的是哪一笔）。
 * 读侧（列表、详情、回收站）必须认得这一类，所以单开一个读取用的枚举；
 * 两者的差集就是「客户端不能自己创建的类型」。
 */
export const FINANCE_APPLICATION_RECORD_KINDS = [...FINANCE_APPLICATION_KINDS, 'refund'] as const;
export const financeApplicationRecordKindSchema = z.enum(FINANCE_APPLICATION_RECORD_KINDS);
export type FinanceApplicationRecordKind = z.infer<typeof financeApplicationRecordKindSchema>;

export const FINANCE_APPLICATION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export const financeApplicationStatusSchema = z.enum(FINANCE_APPLICATION_STATUSES);
export type FinanceApplicationStatus = z.infer<typeof financeApplicationStatusSchema>;

/** 收款方式。与 `finance_applications.method` 的 CHECK 一一对应。 */
export const PAYMENT_METHODS = ['cash', 'bank', 'alipay', 'wechat', 'other'] as const;
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

/**
 * 审批级次上限。当前写死两级（财务 → 管理员），与库函数里的 `current_step`
 * CHECK 同源。R-APPROVAL-01 的流程配置表落地后，这个常量要跟着配置走。
 */
export const FINANCE_APPLICATION_FINAL_STEP = 2;

/**
 * 审批动作。`undo` 只对已终审通过的申请有效，且要求管理员权限；
 * `resubmit` 是创建人把被驳回的申请改完再送审（轨迹里也记这一条）。
 */
export const FINANCE_APPLICATION_ACTIONS = [
  'approve',
  'reject',
  'withdraw',
  'undo',
  'resubmit',
] as const;
export const financeApplicationActionSchema = z.enum(FINANCE_APPLICATION_ACTIONS);
export type FinanceApplicationAction = z.infer<typeof financeApplicationActionSchema>;

export const FINANCE_APPLICATION_SORT_FIELDS = ['createdAt', 'amount', 'occurredOn'] as const;

/** 路径参数。与其它资源的 params schema 保持同一上限。 */
export const financeApplicationParamsSchema = z.object({
  applicationId: z.string().trim().min(1).max(64),
});

/** 备注、凭证、流水号都是可选文本：空串在库层是合法值，但空串没有信息量。 */
const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();

/**
 * 创建申请。
 *
 * `amount` 复用订单契约里的 `moneySchema` 再加一道 `> 0`：库上写的是
 * `CHECK (amount > 0)`，允许 0 元的申请只会在函数里撞上 `AMOUNT_INVALID`，
 * 那是一次没有必要的往返。两位小数的精度校验也来自同一个 schema，
 * 不另写一份浮点判断。
 */
export const createFinanceApplicationRequestSchema = z.object({
  kind: financeApplicationKindSchema,
  orderId: z.string().min(1).max(64),
  /** 收款对应应收明细 id，付款对应应付明细 id。 */
  lineId: z.string().min(1).max(64),
  amount: moneySchema.refine((value) => value > 0, {
    message: 'amount must be greater than zero',
  }),
  method: paymentMethodSchema,
  occurredOn: isoDateSchema,
  referenceNo: optionalText(64),
  /**
   * 凭证地址。当前没有上传能力，这里只做长度约束、不校验 URL 形态：
   * 未来接对象存储时可能存相对路径，用 `.url()` 会把它判成非法。
   */
  voucherUrl: optionalText(500),
  remark: z.string().trim().max(500).optional(),
});
export type CreateFinanceApplicationRequest = z.infer<typeof createFinanceApplicationRequestSchema>;

/**
 * 客户退款。挂在原收款申请上，不是独立的一笔收款。
 *
 * 没有 `orderId` / `lineId`：订单与明细行都由原收款决定，客户端再传一遍只会
 * 制造「两个来源不一致时听谁」的问题。也没有 `kind`——这个端点的语义就是退款。
 *
 * 金额上限（原收款 − 已退，含在途）依赖别的行，边界只校验 `> 0`；真正的上限
 * 由库函数在锁住原收款之后判断，客户端提前算一遍只是多一次往返。
 */
export const createFinanceRefundRequestSchema = z.object({
  /** 原收款申请的 id，不是订单号。 */
  receiptApplicationId: z.string().trim().min(1).max(64),
  amount: moneySchema.refine((value) => value > 0, {
    message: 'amount must be greater than zero',
  }),
  method: paymentMethodSchema,
  occurredOn: isoDateSchema,
  remark: z.string().trim().max(500).optional(),
  voucherUrl: optionalText(500),
});
export type CreateFinanceRefundRequest = z.infer<typeof createFinanceRefundRequestSchema>;

/**
 * 审批（通过或驳回）。
 *
 * 驳回必须带意见：`reject` 不给理由，创建人只能看到状态变成「已驳回」，
 * 既不知道改哪里也不知道该找谁——这是审批流最常见的无效沟通。
 */
export const decideFinanceApplicationRequestSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    opinion: z.string().trim().max(500).optional(),
    /** 乐观锁版本号。审批是并发最集中的动作，两个人同时点通过必须有一个失败。 */
    version: z.number().int().min(1),
  })
  .refine((value) => value.action !== 'reject' || (value.opinion ?? '').length > 0, {
    message: 'reject requires an opinion',
    path: ['opinion'],
  });
export type DecideFinanceApplicationRequest = z.infer<typeof decideFinanceApplicationRequestSchema>;

/** 撤回（创建人）与撤销终审（管理员）都要写原因，两者请求体形状相同。 */
export const financeApplicationReasonRequestSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  version: z.number().int().min(1),
});
export type FinanceApplicationReasonRequest = z.infer<typeof financeApplicationReasonRequestSchema>;

/**
 * 单条申请。
 *
 * 没有 `createdByName` 这种字段，不是漏了：`profiles` 只有
 * `profiles_select_self` 一条读策略，服务端拿用户令牌读不到同事的显示名。
 * 要显示姓名得先决定「是否允许同租户互看姓名」，那是权限设计问题，
 * 不该由一张列表顺手决定。在此之前前端用 `createdBy` 与当前用户比对，
 * 显示「你提交」或「其他成员提交」。
 */
export const financeApplicationItemSchema = z.object({
  id: z.string().min(1),
  kind: financeApplicationRecordKindSchema,
  /**
   * 退款指向的原收款申请 id；收款与付款一律 null。
   *
   * 可选是为了让「还没升级的库」返回的条目仍然解析得动：字段缺失与 null
   * 在语义上是同一件事——这笔钱不是退款。
   */
  refundOf: z.string().min(1).nullable().optional(),
  status: financeApplicationStatusSchema,
  /** 1 = 待财务审批，2 = 待管理员终审。 */
  currentStep: z.number().int().min(1).max(FINANCE_APPLICATION_FINAL_STEP),
  orderId: z.string().min(1),
  orderNumber: z.string(),
  customerName: z.string(),
  /**
   * 这笔钱挂的明细行 id。
   *
   * 退款不挂自己的明细行（库上 receivable_id / payable_id 都是 NULL）：它退的是
   * 原收款那一笔，库函数确认金额时也是回到原收款的明细行上扣。服务端能顺着
   * refundOf 找回原收款的明细行时就填它，连原收款的行也被删掉了才给 null——
   * 那是一个真实存在的状态（历史数据），不该让整个详情接口 500。
   */
  lineId: z.string().min(1).nullable(),
  /** 明细行名称的快照，不随订单编辑而漂移。行已无法追溯时是占位文案。 */
  lineName: z.string(),
  /**
   * 应付明细的供应商名。收款申请挂的是应收明细，没有供应商，写 null；
   * 字段本身可选，是为了让已经返回过条目、还没升级的调用方继续解析得动。
   */
  supplierName: z.string().nullable().optional(),
  /**
   * `orders.status` 的原值。申请表自己只有审批状态，订单走到哪一步（草稿、已确认、
   * 已完成……）在同一行里看不到，财务得挨个点开订单才知道这笔钱该不该付。原值透出
   * 而不是在这里翻译成中文：状态机的定义在订单模块，契约层再存一份就会漂移。
   */
  orderStatus: z.string().nullable().optional(),
  amount: z.number(),
  method: paymentMethodSchema,
  occurredOn: z.string(),
  referenceNo: z.string().nullable(),
  voucherUrl: z.string().nullable(),
  remark: z.string().nullable(),
  createdBy: z.string().nullable(),
  /**
   * 提交人显示名。目标站的「提交人」列写的是人名（截图里是「温」），不是「你 / 其他成员」。
   *
   * 名字来自库函数 `list_member_display_names()`——profiles 只有自读策略，
   * 直接用用户令牌查同事的 profiles 会拿到空集；那个函数是 SECURITY DEFINER，
   * 只按当前组织成员范围返回，不开放表本身。取不到时返回 null，前端显示占位符，
   * 绝不编一个名字出来。
   */
  createdByName: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().min(1),
  /**
   * 软删除时间。目标站的收付款列表有「批量删除 + 回收站」，删掉的行不是消失而是
   * 进回收站，所以「有没有被删」必须是数据的一部分，不是查询条件的一部分。
   */
  deletedAt: z.string().nullable().optional(),
});
export type FinanceApplicationItem = z.infer<typeof financeApplicationItemSchema>;

/** 审批轨迹。只追加，撤销与重审都是新的一行，不覆盖历史。 */
export const financeApplicationActionItemSchema = z.object({
  id: z.string().min(1),
  step: z.number().int().min(1).max(FINANCE_APPLICATION_FINAL_STEP),
  action: financeApplicationActionSchema,
  opinion: z.string().nullable(),
  fromStatus: financeApplicationStatusSchema,
  toStatus: financeApplicationStatusSchema,
  actorId: z.string().nullable(),
  createdAt: z.string(),
});
export type FinanceApplicationActionItem = z.infer<typeof financeApplicationActionItemSchema>;

export const financeApplicationListQuerySchema = listQuerySchema(
  FINANCE_APPLICATION_SORT_FIELDS,
).extend({
  // 过滤允许 refund：列表上要能把退款单独筛出来对账。
  kind: financeApplicationRecordKindSchema.optional(),
  status: financeApplicationStatusSchema.optional(),
  orderId: z.string().min(1).max(64).optional(),
  /** 匹配订单号、客户名或明细行名称。 */
  keyword: z.string().trim().max(100).optional(),
  /**
   * 收付款方式过滤。目标站筛选条上就有这一项——对账时问的正是
   * 「微信收的那几笔对不对」，没有它就只能自己在一屏里用眼睛找。
   */
  method: paymentMethodSchema.optional(),
  /** 提交人过滤：二级审批要单独看某个人交的单据，列表里没有姓名字段，只能按 id 筛。 */
  createdBy: z.string().trim().min(1).max(64).optional(),
  /**
   * 供应商过滤：对账时问的是「这家地接社的钱付到哪一步了」。
   *
   * 供应商只挂在应付明细上（`order_payables.supplier_id`），申请本身没有这一列，
   * 服务端要先查出该供应商的应付 id 再收窄。所以这里必须是 uuid——非法值进到
   * PostgREST 的 `eq.` 表达式不会报错，只会静默返回空列表，看起来像「这家没单据」。
   */
  supplierId: z.string().uuid().optional(),
  /**
   * 回收站视图。目标站 /customer-payments 顶栏就有「回收站」入口，点进去看的是
   * 已删除、可恢复的同一批单据——所以它不是另一个资源，而是同一个列表的另一个视图。
   */
  // optional 必须在 transform **之后**：zod 的 optional 修饰的是「键可以缺席」，
  // 放在 transform 之前只会让输入可省、输出仍是必填的 boolean | undefined，
  // 既有调用方（apps/web 的 FinanceApplicationListView）照样编译不过。
  trashed: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .transform((value) => value === true || value === 'true' || value === '1')
    .optional(),
});
export type FinanceApplicationListQuery = z.infer<typeof financeApplicationListQuerySchema>;

export const financeApplicationListResponseSchema = pagedResponseSchema(
  financeApplicationItemSchema,
);
export type FinanceApplicationListResponse = z.infer<typeof financeApplicationListResponseSchema>;

export const financeApplicationResponseSchema = z.object({
  application: financeApplicationItemSchema,
});
export type FinanceApplicationResponse = z.infer<typeof financeApplicationResponseSchema>;

/**
 * 批量删除 / 恢复 / 彻底删除。
 *
 * 目标站列表页的删除入口是「勾选 + 批量删除」（表单 POST /customer-payments/batch，
 * 字段只有 batch_action 与 ids[]），回收站页再给出「批量恢复 / 批量彻底删除」。
 * 三个动作共用一个批量端点：它们在库层就是同一把锁下的三种状态迁移，
 * 拆成三个 URL 只会让「哪一行处于哪一步」在三个入口之间漂移。
 */
/**
 * 重新提交（目标站详情弹窗底部的「重新提交」按钮）。
 *
 * 被驳回的申请改完款项资料再送审，是审批流里最常见的回头路：不改金额与订单，
 * 只改方式 / 日期 / 流水号 / 凭证 / 备注。库函数会把额度重新挂回在途，
 * 并按当前审批配置重新取快照——所以这里不接受金额、订单或明细行：
 * 那些字段变了就是另一笔申请，应该重新走创建。
 */
export const resubmitFinanceApplicationRequestSchema = z.object({
  version: z.number().int().min(1),
  method: paymentMethodSchema.optional(),
  occurredOn: isoDateSchema.optional(),
  referenceNo: optionalText(64),
  voucherUrl: optionalText(500),
  remark: z.string().trim().max(500).optional(),
});
export type ResubmitFinanceApplicationRequest = z.infer<
  typeof resubmitFinanceApplicationRequestSchema
>;

export const financeApplicationBatchActionSchema = z.enum(['delete', 'restore', 'purge']);
export type FinanceApplicationBatchAction = z.infer<typeof financeApplicationBatchActionSchema>;

export const financeApplicationBatchRequestSchema = z.object({
  action: financeApplicationBatchActionSchema,
  /**
   * 一次最多 100 条：与列表分页上限同量级。没有上限的 in.(...) 会随选择条数线性变长，
   * 最后变成一条超长 URL，报错却看不出去哪了。
   */
  ids: z.array(z.string().uuid()).min(1).max(100),
});
export type FinanceApplicationBatchRequest = z.infer<typeof financeApplicationBatchRequestSchema>;

/**
 * 批量动作只回受影响条数，不回整表。
 *
 * 目标站的删除是「能删的删、不能删的留」而不是全成功或全失败：已确认收付款的单据
 * 删掉会让订单金额对不上账，库层会跳过它们。前端据 affected 提示「N 条里成功 M 条」，
 * 所以这个数字必须是库真正改到的行数。
 */
export const financeApplicationBatchResponseSchema = z.object({
  affected: z.number().int().min(0),
});
export type FinanceApplicationBatchResponse = z.infer<typeof financeApplicationBatchResponseSchema>;

/** 详情比列表多一段轨迹：审批人需要看到前一级为什么通过，而不是只看当前状态。 */
export const financeApplicationDetailResponseSchema = z.object({
  application: financeApplicationItemSchema,
  actions: z.array(financeApplicationActionItemSchema),
});
export type FinanceApplicationDetailResponse = z.infer<
  typeof financeApplicationDetailResponseSchema
>;
