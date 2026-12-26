import { z } from 'zod';

/**
 * 产品类别主数据契约。
 *
 * ## 它为什么存在
 *
 * 客户确认稿 §三 表 4 的团号规则是「出团日期 + 国家代码 + 类别代码 + 当天序号」，
 * 示例 `1207-GB01-1`。其中「类别代码」要在「其他分类」里维护——所以类别必须是
 * 一份主数据，不能是写死在代码里的枚举。
 *
 * ## 三个设计选择
 *
 * 1. **代码是业务标识，不是内部 id**。客户要求「两位类别代码」并示例 `01`，
 *    这个代码要写进团号，所以它本身唯一（`(organization_id, code)`）。
 * 2. **代码不可改**（服务端由触发器兜住）。客户既说「类别代码可修改」又说
 *    「旧类别停用后历史团号继续显示」——两条互斥；裁定历史优先，要换代码 =
 *    停用旧类别 + 新建新类别。
 * 3. **停用而非删除**（`isActive`）。停用的类别不进新建下拉，但历史团号仍能
 *    通过旧代码显示出来。
 */

/** 两位数字类别代码：`01`、`12`。进团号，所以形状必须固定。 */
export const productCategoryCodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{2}$/, 'category code must be two digits');

export const productCategorySchema = z.object({
  id: z.string().min(1),
  /** 两位代码，进团号。生成后不可改。 */
  code: productCategoryCodeSchema,
  name: z.string(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProductCategory = z.infer<typeof productCategorySchema>;

export const productCategoryListResponseSchema = z.object({
  items: z.array(productCategorySchema),
});
export type ProductCategoryListResponse = z.infer<typeof productCategoryListResponseSchema>;

/**
 * 新建类别。`includeInactive` 是列表查询参数，不在请求体里。
 *
 * 名称上限 40 与 `suppliers.type` 的 label 一致——两者都是「短名」；
 * 类别名会显示在团号颜色图例与下拉里，太长会被截断。
 */
export const createProductCategoryRequestSchema = z.object({
  code: productCategoryCodeSchema,
  name: z.string().trim().min(1).max(40),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  isActive: z.boolean().optional(),
});
export type CreateProductCategoryRequest = z.infer<typeof createProductCategoryRequestSchema>;

/**
 * 改名 / 改排序 / 启停用。
 *
 * **不能改代码**：请求体里刻意没有 `code` 字段。代码被团号引用，改了会让历史
 * 团号指向空。要换代码 = 停用旧类别 + 新建新类别（见上面第 2 条）。
 *
 * 空 PATCH 直接 400：它只会变成一次改 `updated_at` 的空写。
 */
export const updateProductCategoryRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    'at least one field is required',
  );
export type UpdateProductCategoryRequest = z.infer<typeof updateProductCategoryRequestSchema>;

export const productCategoryParamsSchema = z.object({
  categoryId: z.string().min(1).max(64),
});

export const productCategoryResponseSchema = z.object({
  category: productCategorySchema,
});

export const productCategoryDeletedResponseSchema = z.object({
  deletedCategoryId: z.string().min(1),
});

/**
 * 列表查询参数。
 *
 * `includeInactive` 与客户来源列表同一口径：管理页要看到停用项，
 * 新建下拉里只该有启用项。缺省（不传）= 只返回启用项。
 */
export const productCategoryListQuerySchema = z.object({
  includeInactive: z.enum(['true', 'false']).optional(),
});
export type ProductCategoryListQuery = z.infer<typeof productCategoryListQuerySchema>;
