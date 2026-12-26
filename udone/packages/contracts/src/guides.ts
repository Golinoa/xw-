import { z } from 'zod';
import { isoDateSchema, moneySchema, orderStatusSchema } from './orders';
import { listQuerySchema, pagedResponseSchema } from './pagination';

/**
 * 导游主数据与报账契约（R-GUIDE-01 / R-GUIDE-02）。
 *
 * 三条与其他实体的边界，写在这里以免后来者「顺手」改掉：
 *
 * 1. **订单引用导游，不拷贝快照**。这一点与线路（`routeName` 快照）刻意相反：
 *    线路名是价格口径的快照，改名不能污染历史；导游是「谁带这个团」的事实归属，
 *    换了导游必须在排期里立刻看到新的人。所以 `orders.guideId` 是外键。
 * 2. **垫付与报销是同一张表**。报账页要按「导游 + 日期区间」出流水，
 *    两种单据字段完全一致、只在 `kind` 上不同；拆两张表只会逼应用层做 UNION
 *    再分页。单据里 `orderId` 可空——接送机、日常开销经常没有对应团。
 * 3. **审批只能走决策接口**。`status` 不在 PATCH 里，也不能由客户端直接置为
 *    approved / rejected：结论、审批人、审批时间、审计必须同一次提交完成。
 */

export const GUIDE_SORT_FIELDS = ['createdAt', 'name', 'updatedAt'] as const;

export const GUIDE_STATUSES = ['active', 'inactive'] as const;
export const guideStatusSchema = z.enum(GUIDE_STATUSES);
export type GuideStatus = z.infer<typeof guideStatusSchema>;

/**
 * 导游两步分类（客户确认稿 §一（五）表 6）。
 *
 * 客户原话：「填信息时用下拉框分两步选：第一步，境内 / 境外；
 * 第二步，地接导游 / 地陪人员 / 领队人员。」
 *
 * **为什么是两个正交字段而不是一个合并枚举**：
 * 「属地」与「职能」是两个维度——「境外领队」与「境外地接导游」是同一属地不同职能。
 * 合成一列就要展开成 6 个值，每加一个维度再乘一次。
 */
export const guideScopeSchema = z.enum(['domestic', 'overseas']);
export type GuideScope = z.infer<typeof guideScopeSchema>;

export const GUIDE_SCOPE_LABELS: Record<GuideScope, string> = {
  domestic: '境内',
  overseas: '境外',
};

export const guideRoleSchema = z.enum(['ground_guide', 'local_guide', 'tour_leader']);
export type GuideRole = z.infer<typeof guideRoleSchema>;

export const GUIDE_ROLE_LABELS: Record<GuideRole, string> = {
  ground_guide: '地接导游',
  local_guide: '地陪人员',
  tour_leader: '领队人员',
};

/** 导游主数据一行。`idCardMasked` 只存掩码，原值不进系统。 */
export const guideSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phone: z.string().optional(),
  idCardMasked: z.string().optional(),
  languages: z.array(z.string()),
  status: guideStatusSchema,
  remark: z.string().optional(),
  /** 第一步：属地（境内 / 境外）。存量导游可能没有，所以可选。 */
  scope: guideScopeSchema.optional(),
  /** 第二步：职能（地接导游 / 地陪人员 / 领队人员）。 */
  role: guideRoleSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Guide = z.infer<typeof guideSchema>;

/** 两步分类的下拉选项（前端直接拿去用，避免两处各写一份）。 */
export const GUIDE_SCOPE_OPTIONS = (['domestic', 'overseas'] as const).map((value) => ({
  value,
  label: GUIDE_SCOPE_LABELS[value],
}));

export const GUIDE_ROLE_OPTIONS = (['ground_guide', 'local_guide', 'tour_leader'] as const).map(
  (value) => ({
    value,
    label: GUIDE_ROLE_LABELS[value],
  }),
);

export const guideFieldsShape = {
  phone: z.string().trim().min(1).max(32).nullable().optional(),
  idCardMasked: z.string().trim().min(1).max(64).nullable().optional(),
  languages: z.array(z.string().trim().min(1).max(20)).max(10).optional(),
  remark: z.string().max(1000).nullable().optional(),
  /** 第一步：属地（境内 / 境外）。 */
  scope: guideScopeSchema.nullable().optional(),
  /** 第二步：职能（地接导游 / 地陪人员 / 领队人员）。 */
  role: guideRoleSchema.nullable().optional(),
};

export const createGuideRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  ...guideFieldsShape,
});
export type CreateGuideRequest = z.infer<typeof createGuideRequestSchema>;

/**
 * 改名 / 改联系方式 / 停用。空 PATCH 直接 400：它只会变成一次改 `updatedAt` 的空写。
 *
 * 可空字段沿用「`undefined` = 不修改，`null` = 清空」的约定，
 * 否则填错的手机号永远清不掉。
 */
export const updateGuideRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    status: guideStatusSchema.optional(),
    ...guideFieldsShape,
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'at least one field is required',
  });
export type UpdateGuideRequest = z.infer<typeof updateGuideRequestSchema>;

export const guideListQuerySchema = listQuerySchema(GUIDE_SORT_FIELDS).extend({
  keyword: z.string().trim().max(100).optional(),
  status: guideStatusSchema.optional(),
  /** 按属地筛选（境内 / 境外）。 */
  scope: guideScopeSchema.optional(),
  /** 按职能筛选（地接导游 / 地陪人员 / 领队人员）。 */
  role: guideRoleSchema.optional(),
});
export type GuideListQuery = z.infer<typeof guideListQuerySchema>;

export const guideParamsSchema = z.object({
  guideId: z.string().min(1).max(64),
});

export const guideListResponseSchema = pagedResponseSchema(guideSchema);
export type GuideListResponse = z.infer<typeof guideListResponseSchema>;

export const guideResponseSchema = z.object({ guide: guideSchema });
export type GuideResponse = z.infer<typeof guideResponseSchema>;

/** 删除回执。导游被软删后历史订单与单据仍引用它，因此不断链、只停用可派团性。 */
export const guideDeletedResponseSchema = z.object({
  deletedGuideId: z.string().min(1),
});
export type GuideDeletedResponse = z.infer<typeof guideDeletedResponseSchema>;

/** 报账单：垫付（`advance`）与报销（`reimburse`）。 */
export const GUIDE_EXPENSE_KINDS = ['advance', 'reimburse'] as const;
export const guideExpenseKindSchema = z.enum(GUIDE_EXPENSE_KINDS);
export type GuideExpenseKind = z.infer<typeof guideExpenseKindSchema>;

export const GUIDE_EXPENSE_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const guideExpenseStatusSchema = z.enum(GUIDE_EXPENSE_STATUSES);
export type GuideExpenseStatus = z.infer<typeof guideExpenseStatusSchema>;

export const GUIDE_EXPENSE_SORT_FIELDS = ['occurredOn', 'createdAt'] as const;

/** `numeric(14,2) CHECK (amount > 0)`：单据金额必须为正。 */
export const guideExpenseAmountSchema = moneySchema.refine((value) => value > 0, {
  message: 'amount must be greater than zero',
});

/**
 * 一张报账单。`guideName` / `orderNumber` 由服务端连表补上：
 * 列表页要显示「谁报的、哪个团」，让前端再查一次只会变成 N+1。
 */
export const guideExpenseSchema = z.object({
  id: z.string().min(1),
  guideId: z.string().min(1),
  guideName: z.string(),
  orderId: z.string().optional(),
  orderNumber: z.string().optional(),
  kind: guideExpenseKindSchema,
  amount: moneySchema,
  occurredOn: isoDateSchema,
  status: guideExpenseStatusSchema,
  remark: z.string().optional(),
  decidedAt: z.string().optional(),
  decidedBy: z.string().optional(),
  createdAt: z.string(),
});
export type GuideExpense = z.infer<typeof guideExpenseSchema>;

export const createGuideExpenseRequestSchema = z.object({
  kind: guideExpenseKindSchema,
  amount: guideExpenseAmountSchema,
  occurredOn: isoDateSchema,
  orderId: z.string().min(1).max(64).nullable().optional(),
  remark: z.string().max(1000).nullable().optional(),
});
export type CreateGuideExpenseRequest = z.infer<typeof createGuideExpenseRequestSchema>;

export const guideExpenseListQuerySchema = listQuerySchema(GUIDE_EXPENSE_SORT_FIELDS).extend({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  status: guideExpenseStatusSchema.optional(),
  kind: guideExpenseKindSchema.optional(),
});
export type GuideExpenseListQuery = z.infer<typeof guideExpenseListQuerySchema>;

export const guideExpenseParamsSchema = z.object({
  guideId: z.string().min(1).max(64),
  expenseId: z.string().min(1).max(64),
});

/** 决策接口的路径只有 `expenseId`：单据自己知道属于哪个导游。 */
export const guideExpenseDecisionParamsSchema = z.object({
  expenseId: z.string().min(1).max(64),
});

export const guideExpenseDecideRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  /** 驳回理由写进审计，不落库（单据本身没有理由列）。 */
  reason: z.string().trim().max(500).optional(),
});
export type GuideExpenseDecideRequest = z.infer<typeof guideExpenseDecideRequestSchema>;

export const guideExpenseListResponseSchema = pagedResponseSchema(guideExpenseSchema);
export type GuideExpenseListResponse = z.infer<typeof guideExpenseListResponseSchema>;

export const guideExpenseResponseSchema = z.object({ expense: guideExpenseSchema });
export type GuideExpenseResponse = z.infer<typeof guideExpenseResponseSchema>;

/**
 * 排期：一个订单一行，带它的导游（可能为空 = 还没派导游）。
 *
 * 不按导游分组返回，是因为前端既要按导游归组（冲突检测）又要按日期归组
 * （日历格子），扁平的「导游→订单」行同时够用；分组在纯函数里做，可测。
 */
export const guideScheduleQuerySchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
});
export type GuideScheduleQuery = z.infer<typeof guideScheduleQuerySchema>;

export const guideScheduleItemSchema = z.object({
  guideId: z.string().optional(),
  guideName: z.string().optional(),
  orderId: z.string().min(1),
  orderNumber: z.string(),
  customerName: z.string(),
  personCount: z.number().int().min(0),
  routeName: z.string().optional(),
  departureDate: isoDateSchema,
  returnDate: isoDateSchema.optional(),
  status: orderStatusSchema,
});
export type GuideScheduleItem = z.infer<typeof guideScheduleItemSchema>;

export const guideScheduleResponseSchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
  items: z.array(guideScheduleItemSchema),
});
export type GuideScheduleResponse = z.infer<typeof guideScheduleResponseSchema>;
