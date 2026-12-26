import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  listQuerySchema,
  pagedResponseSchema,
  pageNumberSchema,
  pageSizeSchema,
} from './pagination';

/**
 * 供应商契约（R-SUPPLIER-01）。
 *
 * 本切片只交付「列表 + 新建」，因为订单的应付行必须能引用一个真实供应商；
 * 编辑、停用、删除引用校验（OBJECT_REFERENCED）随后补，不在这里假装已经支持。
 */

export const SUPPLIER_SORT_FIELDS = ['createdAt', 'name'] as const;

/** 供应商类型由公司维护，这里只固化最常见的几类，其余归入 `other`。 */
// 资源类型由公司配置可编辑；这里只限制形状，不再写死枚举。
export const supplierTypeSchema = z.string().trim().min(1).max(40);
export type SupplierType = z.infer<typeof supplierTypeSchema>;

/**
 * 供应商细分（客户确认稿 §一（五）表 6）。
 *
 * **不是**「类型」的另一组取值——`type` 决定这一行落在哪个菜单视图
 * （机票/地接/酒店/门票），`subType` 是**视图内部的再分**：
 *
 * - 地接四类：车辆（个人司导）/ 车队（有境外公司的司导或大车）/ 餐饮 / 地接社
 * - 门票三渠道：官网 / 其他平台 / 公司
 *
 * 客户给的是封闭清单（点名了四类与三渠道），所以做成固定枚举而不是租户字典——
 * 与 `settlement`（月结/单团）同一处理。
 *
 * 只有 `type = 'ground'` 与 `type = 'ticket'` 这两个视图才有细分；其他类型为 null。
 */
export const supplierSubTypeSchema = z.enum([
  'ground_vehicle',
  'ground_fleet',
  'ground_catering',
  'ground_agency',
  'ticket_official',
  'ticket_platform',
  'ticket_company',
]);
export type SupplierSubType = z.infer<typeof supplierSubTypeSchema>;

/** 细分 → 展示名。分「地接四类」与「门票三渠道」两组给前端选。 */
export const SUPPLIER_SUB_TYPES: Record<
  SupplierSubType,
  { label: string; view: 'ground' | 'ticket' }
> = {
  ground_vehicle: { label: '车辆（个人司导）', view: 'ground' },
  ground_fleet: { label: '车队（境外司导或大车）', view: 'ground' },
  ground_catering: { label: '餐饮', view: 'ground' },
  ground_agency: { label: '地接社', view: 'ground' },
  ticket_official: { label: '官网', view: 'ticket' },
  ticket_platform: { label: '其他平台', view: 'ticket' },
  ticket_company: { label: '公司', view: 'ticket' },
};

/** 某个视图（type）下可选的细分数值。返回值是「值 + 展示名」的列表。 */
export function supplierSubTypesFor(view: string): { value: SupplierSubType; label: string }[] {
  return (
    Object.entries(SUPPLIER_SUB_TYPES) as [SupplierSubType, { label: string; view: string }][]
  )
    .filter(([, meta]) => meta.view === view)
    .map(([value, meta]) => ({ value, label: meta.label }));
}

/** 月结与非月结参与结算筛选（R-SUPPLIER-01）。 */
export const supplierSettlementSchema = z.enum(['monthly', 'per_trip']);
export type SupplierSettlement = z.infer<typeof supplierSettlementSchema>;

export const supplierSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  type: supplierTypeSchema,
  /** 视图内细分（地接四类 / 门票三渠道）。其他类型没有细分，为 null。 */
  subType: supplierSubTypeSchema.nullable().optional(),
  contactName: z.string().optional(),
  phone: z.string().optional(),
  settlement: supplierSettlementSchema,
  isActive: z.boolean(),
  remark: z.string().optional(),
  /**
   * 添加人显示名。历史供应商没有 created_by（本切片才加列并回填），
   * 取不到名字时为空串而不是 null，前端统一显示「-」。
   */
  createdByName: z.string().optional(),
  /** 关联订单数：未删除订单里带这家供应商应付行的去重订单数。没有关联时为 0。 */
  orderCount: z.number().int().min(0).default(0),
  /** 累计成本：该供应商应付行的已确认合计（口径见 list_supplier_metrics）。 */
  costTotal: z.number().min(0).default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Supplier = z.infer<typeof supplierSchema>;

export const createSupplierRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: supplierTypeSchema,
  /** 视图内细分：地接四类 / 门票三渠道。其他类型不填。 */
  subType: supplierSubTypeSchema.nullable().optional(),
  contactName: z.string().trim().max(50).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  settlement: supplierSettlementSchema.default('per_trip'),
  remark: z.string().max(2000).nullable().optional(),
});
export type CreateSupplierRequest = z.infer<typeof createSupplierRequestSchema>;

export const supplierListQuerySchema = listQuerySchema(SUPPLIER_SORT_FIELDS).extend({
  keyword: z.string().trim().max(100).optional(),
  settlement: supplierSettlementSchema.optional(),
  activeOnly: z.enum(['true', 'false']).optional(),
  /**
   * 按资源类型筛选（供应商管理左侧的 机票/地接/酒店/门票 四个视图就靠它）。
   *
   * 为什么不复用 `keyword`：keyword 同时匹配名称与联系人，拿它冒充类型筛选会
   * 把「名字里带『酒店』的餐饮供应商」也筛出来。类型是精确匹配的字段。
   *
   * 值的集合不由契约枚举——`suppliers.type` 是租户可编辑的自由字符串
   * （见 `supplierTypeSchema`），枚举会随公司设置变化。
   */
  type: supplierTypeSchema.optional(),
  /** 视图内细分筛选：地接页按四类分、门票页按三渠道分。 */
  subType: supplierSubTypeSchema.optional(),
});

export const supplierListResponseSchema = z.object({
  items: z.array(supplierSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});

export const supplierResponseSchema = z.object({ supplier: supplierSchema });

/**
 * 编辑 / 停用。
 *
 * 可空字段沿用「`undefined` = 不修改，`null` = 清空」；`isActive` 单独给，
 * 停用是业务动作，不应该跟改名字混成一次隐式提交。
 */
export const updateSupplierRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    type: supplierTypeSchema.optional(),
    subType: supplierSubTypeSchema.nullable().optional(),
    contactName: z.string().trim().max(50).nullable().optional(),
    phone: z.string().trim().max(32).nullable().optional(),
    settlement: supplierSettlementSchema.optional(),
    isActive: z.boolean().optional(),
    remark: z.string().max(2000).nullable().optional(),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    'at least one field is required',
  );
export type UpdateSupplierRequest = z.infer<typeof updateSupplierRequestSchema>;

export const supplierParamsSchema = z.object({
  supplierId: z.string().min(1).max(64),
});

/**
 * 删除回执。与客户、来源保持同一形状：返回被删 ID，不做空正文。
 * 被应付行引用时不会走到这里 —— 那是 409 OBJECT_REFERENCED。
 */
export const supplierDeletedResponseSchema = z.object({
  deletedSupplierId: z.string().min(1),
});

/**
 * 回收站行（A6）。
 *
 * 只带列表要显示与恢复要用的字段：已删除供应商的名字可能已经空出来了，
 * 所以把删除时间放在最显眼的位置 —— 回收站里最有用的信息是「什么时候删的」。
 */
export const supplierRecycleBinItemSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  type: supplierTypeSchema,
  settlement: supplierSettlementSchema,
  deletedAt: z.string(),
});
export type SupplierRecycleBinItem = z.infer<typeof supplierRecycleBinItemSchema>;

export const supplierRecycleBinQuerySchema = z.object({
  page: pageNumberSchema.default(1),
  pageSize: pageSizeSchema.default(DEFAULT_PAGE_SIZE),
  keyword: z.string().trim().max(100).optional(),
});
export type SupplierRecycleBinQuery = z.infer<typeof supplierRecycleBinQuerySchema>;

export const supplierRecycleBinResponseSchema = pagedResponseSchema(supplierRecycleBinItemSchema);

/** 恢复回执，与删除回执对称。 */
export const supplierRestoredResponseSchema = z.object({
  restoredSupplierId: z.string().min(1),
});
