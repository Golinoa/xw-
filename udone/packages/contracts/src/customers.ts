import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  pageNumberSchema,
  pageSizeSchema,
  pagedResponseSchema,
  listQuerySchema,
} from './pagination';

/**
 * 客户主数据契约（R-CUSTOMER-01、R-MASTER-01）。
 *
 * 字段命名遵循 `CONTRACTS.md` §4：小驼峰、缺失用 `.optional()` 而非 `null`、
 * 日期时间为 ISO 8601 字符串。数据库 `snake_case` 列名只在仓储层出现，不上浮到这里。
 *
 * 敏感字段（电话、证件号）在原值与掩码值之间分开暴露：
 * - 列表一律只给 `*Masked`，列表页从不需要原值；
 * - 详情按 `customer.sensitive.read` 权限决定是否给原值，掩码值始终可用。
 * 掩码只影响响应，数据库永远只存原值，不允许把掩码写回覆盖原值（需求 §17.2）。
 */

export const CUSTOMER_SORT_FIELDS = ['createdAt', 'updatedAt', 'name'] as const;

/** 证件类型。目标站字典未确认前只保留最常用两类，其余归入 `other`，不臆造更多枚举。 */
export const customerIdTypeSchema = z.enum(['id_card', 'passport', 'other']);
export type CustomerIdType = z.infer<typeof customerIdTypeSchema>;

/**
 * 性别。
 *
 * 用 `unknown` 而不是允许空字符串：空串在筛选、统计、导出里都是噪声，
 * 「没填」用字段缺失（undefined / NULL）表达。
 */
export const customerGenderSchema = z.enum(['male', 'female', 'unknown']);
export type CustomerGender = z.infer<typeof customerGenderSchema>;

export const customerTagSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  color: z.string().optional(),
});
export type CustomerTag = z.infer<typeof customerTagSchema>;

export const customerKindSchema = z.enum(['peer', 'retail']);
export type CustomerKind = z.infer<typeof customerKindSchema>;

export const CUSTOMER_KIND_LABELS: Record<CustomerKind, string> = {
  peer: '同业',
  retail: '直客',
};

export const customerListItemSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phoneMasked: z.string().optional(),
  emailMasked: z.string().optional(),
  sourceName: z.string().optional(),
  /**
   * 客户类型：同业 / 直客。
   *
   * 客户确认稿 §一（四）把「客户管理」与「运营客源管理」分成两类入口——
   * 同业是 B 端机构（可能月结），直客是 C 端个人（现结）。该字段决定列表
   * 落在哪个入口下。老数据默认 retail（直客），所以是可选。
   */
  customerKind: customerKindSchema.optional(),
  /** 性别。老数据没有这一列，所以是可选。 */
  gender: customerGenderSchema.optional(),
  /** 添加人显示名；账号已删或无资料时为空。 */
  createdByName: z.string().optional(),
  /** 订单数（未删除订单）。 */
  orderCount: z.number().int().min(0).default(0),
  /** 累计消费：已确认收款合计。 */
  totalSpent: z.number().min(0).default(0),
  tags: z.array(customerTagSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomerListItem = z.infer<typeof customerListItemSchema>;

export const customerDetailSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phone: z.string().optional(),
  phoneMasked: z.string().optional(),
  email: z.string().optional(),
  emailMasked: z.string().optional(),
  idType: customerIdTypeSchema.optional(),
  idNumber: z.string().optional(),
  idNumberMasked: z.string().optional(),
  birthday: z.string().optional(),
  sourceId: z.string().optional(),
  sourceName: z.string().optional(),
  /** 客户类型：同业 / 直客。 */
  customerKind: customerKindSchema.optional(),
  tags: z.array(customerTagSchema),
  remark: z.string().optional(),
  gender: customerGenderSchema.optional(),
  createdByName: z.string().optional(),
  orderCount: z.number().int().min(0).default(0),
  totalSpent: z.number().min(0).default(0),
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomerDetail = z.infer<typeof customerDetailSchema>;

/**
 * 创建与更新共用的字段形状。
 *
 * 单独抽出来是因为 `z.object(...).refine(...)` 产出的 schema 不能再 `.partial()`，
 * 更新请求必须从同一份形状派生，否则两份字段定义迟早漂移。
 *
 * 可选业务字段都允许显式 `null`：`undefined`/缺失表示「不修改」，`null` 表示「清空」。
 * 没有这个区分，用户清掉一个错误的手机号或备注就永远改不回去。
 */
const customerFieldsShape = {
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(3).max(32).nullable().optional(),
  email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional(),
  idType: customerIdTypeSchema.nullable().optional(),
  idNumber: z.string().trim().min(1).max(64).nullable().optional(),
  birthday: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'birthday must be an ISO date (YYYY-MM-DD)')
    .nullable()
    .optional(),
  sourceId: z.string().min(1).max(64).nullable().optional(),
  /** 客户类型：同业 / 直客。新建时可选（默认直客），建后不可改。 */
  customerKind: customerKindSchema.optional(),
  tagIds: z.array(z.string().min(1).max(64)).max(20).optional(),
  remark: z.string().max(2000).nullable().optional(),
  gender: customerGenderSchema.nullable().optional(),
};

/** 证件类型与证件号必须成对出现；`null` 与缺失同义，都算「没有」。 */
function absent(value: string | null | undefined): boolean {
  return value === undefined || value === null;
}

function idNumberPairedWithType(value: { idType?: string | null; idNumber?: string | null }) {
  return absent(value.idType) === absent(value.idNumber);
}

const idPairIssue = {
  message: 'idType and idNumber must be provided together',
  path: ['idNumber'],
};

export const createCustomerRequestSchema = z
  .object(customerFieldsShape)
  .refine(idNumberPairedWithType, idPairIssue);

/**
 * 更新是整体语义：`tagIds` 一旦提供就全量替换关联，不做增量合并——
 * 增量合并会让「清空所有标签」这个动作无法表达。
 *
 * `version` 是乐观锁：客户端回传读取到的版本号，服务端不匹配即 409，
 * 避免两人同时编辑时后写覆盖先写。
 */
export const updateCustomerRequestSchema = z
  .object(customerFieldsShape)
  .partial()
  .extend({ version: z.number().int().min(1) })
  .refine(idNumberPairedWithType, idPairIssue);

/**
 * 生日窗口。
 *
 * 只给「窗口」而不是日期区间：客户生日是每年重复的（库里只有一份 birthday），
 * 前端选「本月生日 / 30 天内生日」表达的是「生日落在未来这一段里的客户」，
 * 具体换算成跨年的月日区间由服务端做，避免每个调用方各算一遍还各算错一次。
 */
export const CUSTOMER_BIRTHDAY_WINDOWS = ['month', '30days'] as const;
export const customerBirthdayWindowSchema = z.enum(CUSTOMER_BIRTHDAY_WINDOWS);
export type CustomerBirthdayWindow = (typeof CUSTOMER_BIRTHDAY_WINDOWS)[number];

export const customerListQuerySchema = listQuerySchema(CUSTOMER_SORT_FIELDS).extend({
  keyword: z.string().trim().max(100).optional(),
  sourceId: z.string().min(1).max(64).optional(),
  tagId: z.string().min(1).max(64).optional(),
  birthday: customerBirthdayWindowSchema.optional(),
  /** 客户类型筛选：同业/直客各自的入口按它过滤。 */
  customerKind: customerKindSchema.optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

export const customerParamsSchema = z.object({
  customerId: z.string().min(1).max(64),
});

/** 标签选项列表。客户表单需要在下拉里选标签，所以标签读取与客户同属一个切片。 */
export const customerTagListResponseSchema = z.object({
  tags: z.array(customerTagSchema),
});

/**
 * 客户来源。两级结构：`parentId` 为空是根来源，否则是它下面的子来源。
 *
 * 用「扁平 + parentId」而不是嵌套树：前端按 parentId 分组即可，
 * 而契约一旦嵌套，任何一层的增删都要改递归 schema。
 */
export const customerSourceSchema = z.object({
  id: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  name: z.string(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});
export type CustomerSource = z.infer<typeof customerSourceSchema>;

export const customerSourceListResponseSchema = z.object({
  sources: z.array(customerSourceSchema),
});

/**
 * 来源列表查询。**默认只回启用项**（服务端 `includeInactive !== '1'` 时追加
 * `is_active=is.true`），所以「客户来源管理页」必须显式传 `includeInactive=1`：
 * 否则在页面上点一次「停用」，这一行就从列表里消失，再也恢复不了。
 *
 * 用 `.default({})` 而不是必填对象：客户表单只要启用项，调用方不传参数是正常用法，
 * 不能让「不传」变成契约违例（旧前端就是这么调的）。
 */
export const customerSourceListQuerySchema = z
  .object({ includeInactive: z.enum(['0', '1']).optional() })
  .default({});

export const customerSourceParamsSchema = z.object({
  sourceId: z.string().min(1).max(64),
});

export const createCustomerSourceRequestSchema = z.object({
  name: z.string().trim().min(1).max(30),
  /** 不传或 null 表示建根来源。 */
  parentId: z.string().min(1).max(64).nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});
export type CreateCustomerSourceRequest = z.infer<typeof createCustomerSourceRequestSchema>;

/**
 * 改名 / 调序 / 停用 / 移动层级。
 *
 * `parentId` 现在允许修改（页面上的「移动层级」），环检测由服务端做：
 * 目标父级不能是自己，也不能是自己的后代；同层级改名撞名仍是 409。
 * 空 PATCH 依然 400 —— 它只会变成一次改 `updated_at` 的空写。
 */
export const updateCustomerSourceRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(30).optional(),
    /** 传 null 表示移到根层级；不传表示不改层级。 */
    parentId: z.string().min(1).max(64).nullable().optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'at least one field is required',
  });
export type UpdateCustomerSourceRequest = z.infer<typeof updateCustomerSourceRequestSchema>;

export const customerSourceResponseSchema = z.object({
  source: customerSourceSchema,
});

/** 删除回执。与客户删除保持同一形状：返回被删 ID，不做空正文。 */
export const customerSourceDeletedResponseSchema = z.object({
  deletedSourceId: z.string().min(1),
});

export const createCustomerTagRequestSchema = z.object({
  name: z.string().trim().min(1).max(30),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'color must be a hex value like #1b2a4a')
    .optional(),
});
export type CreateCustomerTagRequest = z.infer<typeof createCustomerTagRequestSchema>;

export const customerTagResponseSchema = z.object({
  tag: customerTagSchema,
});

export const customerTagParamsSchema = z.object({
  tagId: z.string().min(1).max(64),
});

/**
 * 改名 / 改色。两个字段都可选，但至少给一个 —— 空 PATCH 没有语义，
 * 放过去只会变成一次改 `updated_at` 的空操作。
 *
 * `color: null` 表示清空颜色，与「不传 = 不修改」区分开。
 */
export const updateCustomerTagRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(30).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'color must be a hex value like #1b2a4a')
      .nullable()
      .optional(),
  })
  .refine((value) => value.name !== undefined || value.color !== undefined, {
    message: 'at least one of name or color is required',
  });
export type UpdateCustomerTagRequest = z.infer<typeof updateCustomerTagRequestSchema>;

export const customerTagDeletedResponseSchema = z.object({
  deletedTagId: z.string().min(1),
});

/**
 * 批量打标。`addTagIds` 与 `removeTagIds` 分别表达「加上」与「去掉」，
 * 同一个标签同时出现在两边属于歧义输入，直接拒绝而不是猜一个优先级。
 *
 * 上限 200 位客户：这个端点是给列表勾选用的，超过这个量级应当走导入而不是点选。
 */
export const batchCustomerTagsRequestSchema = z
  .object({
    customerIds: z.array(z.string().min(1).max(64)).min(1).max(200),
    addTagIds: z.array(z.string().min(1).max(64)).max(50).optional(),
    removeTagIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  })
  .refine((value) => (value.addTagIds?.length ?? 0) + (value.removeTagIds?.length ?? 0) > 0, {
    message: 'at least one tag to add or remove is required',
  })
  .refine(
    (value) => {
      const add = new Set(value.addTagIds ?? []);
      return !(value.removeTagIds ?? []).some((tagId) => add.has(tagId));
    },
    { message: 'a tag cannot be added and removed in the same request' },
  );
export type BatchCustomerTagsRequest = z.infer<typeof batchCustomerTagsRequestSchema>;

export const batchCustomerTagsResponseSchema = z.object({
  updatedCustomerIds: z.array(z.string().min(1)),
});

export const customerListResponseSchema = pagedResponseSchema(customerListItemSchema);

export const customerResponseSchema = z.object({
  customer: customerDetailSchema,
});

/** 同手机号的其他客户，仅创建响应返回。前端展示为「疑似重复」提示，不阻断保存。 */
export const customerDuplicateSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phoneMasked: z.string().optional(),
  createdAt: z.string(),
});

export const createCustomerResponseSchema = z.object({
  customer: customerDetailSchema,
  duplicates: z.array(customerDuplicateSchema),
});

/** 软删除回执。删除后实体仍可被订单引用，所以返回被删 ID 而不是空正文。 */
export const customerDeletedResponseSchema = z.object({
  deletedCustomerId: z.string().min(1),
});

/**
 * 回收站恢复回执。与删除对称：返回被恢复的 ID，
 * 调用方据此刷新列表，不必再猜「恢复的是哪一条」。
 */
export const customerRestoredResponseSchema = z.object({
  restoredCustomerId: z.string().min(1),
});

/**
 * 回收站条目。
 *
 * 不复用 `customerListItemSchema`：列表项带的是 `updatedAt`（最近编辑），
 * 回收站关心的是 `deletedAt`（什么时候删的）；混用字段会让前端以为能按编辑时间排序。
 * 敏感字段同样只给掩码——回收站不需要原值，能少暴露一次就少一次。
 */
export const customerRecycleBinItemSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phoneMasked: z.string().optional(),
  emailMasked: z.string().optional(),
  sourceName: z.string().optional(),
  /** 证件号（仅在有 customer.sensitive.read 时给原值）。回收站也要能核对删的是谁。 */
  idNumber: z.string().optional(),
  idNumberMasked: z.string().optional(),
  tags: z.array(customerTagSchema),
  createdAt: z.string(),
  deletedAt: z.string(),
});
export type CustomerRecycleBinItem = z.infer<typeof customerRecycleBinItemSchema>;

/**
 * 回收站查询：只有分页与关键字。
 *
 * 不给排序白名单——回收站唯一的合理顺序是「最近删的在前」（`deleted_at desc`），
 * 让调用方选排序只会多一个需要校验的入口。
 */
export const customerRecycleBinQuerySchema = z.object({
  page: pageNumberSchema.default(1),
  pageSize: pageSizeSchema.default(DEFAULT_PAGE_SIZE),
  keyword: z.string().trim().max(100).optional(),
});
export type CustomerRecycleBinQuery = z.infer<typeof customerRecycleBinQuerySchema>;

export const customerRecycleBinResponseSchema = pagedResponseSchema(customerRecycleBinItemSchema);
export type CustomerRecycleBinResponse = z.infer<typeof customerRecycleBinResponseSchema>;

/**
 * 彻底删除（回收站 purge）请求。
 *
 * 一次可以传多个 ID：前端回收站既能单条彻底删除也能批量彻底删除，
 * 分成两个端点会让「一半成功一半失败」变成两种不同的事务语义。
 * 上限与批量打标一致（200），超过这个量级应当走运维脚本而不是点选。
 */
export const customerPurgeRequestSchema = z.object({
  customerIds: z.array(z.string().min(1).max(64)).min(1).max(200),
});
export type CustomerPurgeRequest = z.infer<typeof customerPurgeRequestSchema>;

/**
 * 彻底删除回执。只回被物理删除的 ID；被业务单据引用而没删的，
 * 走 409 的 details.blockedCustomers，不在成功响应里混着说。
 */
export const customerPurgeResponseSchema = z.object({
  purgedCustomerIds: z.array(z.string().min(1)),
});
export type CustomerPurgeResponse = z.infer<typeof customerPurgeResponseSchema>;

/**
 * 导出行的形状。
 *
 * 结构化行而不是 text/csv：respond() 只做出站 zod 校验，直接回 CSV 文本会让
 * 列顺序、BOM、文件名三件事同时脱离契约（与 orders.ts 的 orderExportRowSchema 同理）。
 * 标签只给名称——CSV 要的是可读文本，颜色与 ID 是界面才需要的东西。
 */
export const customerExportRowSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phoneMasked: z.string().optional(),
  emailMasked: z.string().optional(),
  sourceName: z.string().optional(),
  tagNames: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomerExportRow = z.infer<typeof customerExportRowSchema>;

/**
 * 导出查询：与列表共用同一套筛选与排序。
 *
 * customerIds 在查询串里是逗号分隔的一串（前端把数组交给 toQueryString，
 * 数组会被 String(raw) 拼成 "a,b"），所以这里用 preprocess 还原成数组，
 * 而不是要求前端自己拼字符串——拼错一次就是静默地导出全部。
 */
export const customerExportQuerySchema = listQuerySchema(CUSTOMER_SORT_FIELDS).extend({
  keyword: z.string().trim().max(100).optional(),
  sourceId: z.string().min(1).max(64).optional(),
  tagId: z.string().min(1).max(64).optional(),
  birthday: customerBirthdayWindowSchema.optional(),
  customerIds: z.preprocess(
    (value) =>
      typeof value === 'string'
        ? value
            .split(',')
            .map((item) => item.trim())
            .filter((item) => item.length > 0)
        : value,
    z.array(z.string().min(1).max(64)).min(1).max(200).optional(),
  ),
});
export type CustomerExportQuery = z.infer<typeof customerExportQuerySchema>;

/**
 * 导出响应。
 *
 * truncated 必须由服务端判定：只有 items.length 与 total 时，也分不清
 * 「导出完了」和「到上限被截断」——total 大于 items.length 时两种都可能。
 */
export const customerExportResponseSchema = z.object({
  items: z.array(customerExportRowSchema),
  total: z.number().int().min(0),
  truncated: z.boolean(),
});
export type CustomerExportResponse = z.infer<typeof customerExportResponseSchema>;

export type CreateCustomerRequest = z.infer<typeof createCustomerRequestSchema>;
export type UpdateCustomerRequest = z.infer<typeof updateCustomerRequestSchema>;
export type CustomerResponse = z.infer<typeof customerResponseSchema>;
export type CreateCustomerResponse = z.infer<typeof createCustomerResponseSchema>;
export type CustomerDuplicate = z.infer<typeof customerDuplicateSchema>;
export type CustomerListResponse = z.infer<typeof customerListResponseSchema>;
