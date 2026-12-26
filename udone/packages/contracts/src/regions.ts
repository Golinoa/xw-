import { z } from 'zod';

/**
 * 地区主数据契约（R-REGION-01）。
 *
 * 目标站 `/regions` 是一棵「大区 → 国家 / 省份」的树（证据 pages/regions.json：
 * 广东省内 → 湛江 / 广州 / 深圳，国内 → 海南 / 四川 / …，每行是名称 / 子地区数 /
 * 关联订单 / 订单金额 / 排序 / 操作，按钮是「添加地区 / 编辑 / 子地区 / 删除」）。
 *
 * 三处刻意的设计选择：
 * 1. 列表响应是**扁平行**（带 `parentId` 与 `path`），不是嵌套树。嵌套树要递归
 *    schema，而前端本来就要按关键字过滤、按父级下拉选值——树在客户端拼一次，比在
 *    两端各拼一次更容易对齐（也少一层递归校验的运行期成本）。
 * 2. `path` 由服务端算（`亚洲/日本`）。线路的 `region` 是自由文本快照，前端拿它
 *    跟 `path` 末段对齐，才能在「所属地区」下拉里把历史数据认成同一地区。
 * 3. `routeCount` 是**按名称命中**的线路条数（含 `大区/地区` 这种带前缀写法）。
 *    线路表没有 region 外键（`route_name` / `region` 都是快照），所以引用统计只能
 *    按名称算；删除时用它决定是否回 409 `REGION_REFERENCED`。
 */

export const regionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** 顶级地区没有父级。空值一律不出现在响应里，避免前端写 `=== null || === undefined`。 */
  parentId: z.string().min(1).optional(),
  /**
   * 国家代码（两位大写字母，如 GB / FR / MU 多国占位）。
   *
   * 它进团号（`1207-GB01-1` 的 GB 段）。只有国家级节点才填，大区/省份没有——
   * 所以这是 optional 而不是必填。
   *
   * 为什么放在地区上而不是新建国家表：`regions` 已经是「大区 → 国家/省份」的树，
   * 再建一张 countries 就是同一概念两份主数据（见 20261219000008 的迁移注释）。
   */
  countryCode: z
    .string()
    .regex(/^[A-Z]{2}$/, 'countryCode must be two uppercase letters')
    .optional(),
  /** 从根到自身的名称路径，如 `亚洲/日本`。 */
  path: z.string(),
  sortOrder: z.number().int(),
  /** 直接子地区数（目标站「子地区数」列）。 */
  childCount: z.number().int().min(0),
  /** 引用本地区的线路条数（目标站「关联订单」列的数据来源）。 */
  routeCount: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Region = z.infer<typeof regionSchema>;

/**
 * 新增地区。`parentId` 传 null 或省略表示顶级。
 * 名称长度上限 50 与线路的 `region` 字段一致：地区名最终会写进线路的那一列。
 */
export const createRegionRequestSchema = z.object({
  name: z.string().trim().min(1).max(50),
  parentId: z.string().min(1).max(64).nullable().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  /**
   * 国家代码。建国家级地区时填（如 GB、FR）；大区 / 省份不填。
   * 传 null 可以清空（与其它可空字段「undefined=不改，null=清空」同一口径）。
   */
  countryCode: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/, 'countryCode must be two uppercase letters')
    .nullable()
    .optional(),
});
export type CreateRegionRequest = z.infer<typeof createRegionRequestSchema>;

/**
 * 改名 / 换父级 / 改排序。
 *
 * 可空字段沿用订单契约的口径：「`undefined` = 不修改，`null` = 移到顶级」。
 * 空 PATCH 直接 400：它只会变成一次改 `updated_at` 的空写。
 */
export const updateRegionRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(50).optional(),
    parentId: z.string().min(1).max(64).nullable().optional(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
    /** 国家代码：undefined=不改，null=清空，字符串=改为该值。 */
    countryCode: z
      .string()
      .trim()
      .regex(/^[A-Z]{2}$/, 'countryCode must be two uppercase letters')
      .nullable()
      .optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'at least one field is required',
  });
export type UpdateRegionRequest = z.infer<typeof updateRegionRequestSchema>;

export const regionParamsSchema = z.object({
  regionId: z.string().min(1).max(64),
});

/** 关键字只用于前端过滤前的服务端裁剪；不传就是整棵树。 */
export const regionListQuerySchema = z.object({
  keyword: z.string().trim().max(50).optional(),
});
export type RegionListQuery = z.infer<typeof regionListQuerySchema>;

export const regionListResponseSchema = z.object({
  items: z.array(regionSchema),
  total: z.number().int().min(0),
});

export const regionResponseSchema = z.object({ region: regionSchema });

/** 删除回执。被线路或子地区引用时不返回它，而是 409 + details 带引用数。 */
export const regionDeletedResponseSchema = z.object({
  deletedRegionId: z.string().min(1),
});
