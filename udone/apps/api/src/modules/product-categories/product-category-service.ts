import type { ApiEnvironment } from '../../middleware/auth';
import { RestConflictError, createRestClient } from '../../lib/rest-client';

/**
 * 产品类别的仓储层。
 *
 * ## 这一层做什么
 *
 * 拼 PostgREST 查询串、把蛇形行转成驼峰记录、把「代码重复 / 找不到」
 * 翻译成路由层认得的错误类型。
 *
 * ## 两个刻意保持的边界
 *
 * 1. **「代码不可改」不在这一层实现**：数据库触发器
 *    （`product_categories_guard_code_trigger`）才是权威。这一层只是不提供
 *    改代码的入口——契约里 `updateProductCategoryRequestSchema` 根本没有
 *    `code` 字段。两层都要有：只靠应用层挡不住直连 PostgREST 的写入。
 * 2. **停用（is_active）与删除（DELETE）是两件事**：
 *    - 停用：客户要的「旧类别停用后历史团号仍显示」，走 PATCH isActive=false；
 *    - 删除：只给「误建的、还没被团号引用」的类别，物理删。
 *      已经出现在 `orders.tour_code` 里的代码不能删——那会让历史团号指空。
 */
const CATEGORY_COLUMNS = 'id,code,name,is_active,sort_order,created_at,updated_at';

/** 一个组织的类别撑不到几十行；上限只防止某次查询写错把全表拉出来。 */
const CATEGORY_ROW_LIMIT = 500;

interface CategoryRow {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ProductCategoryRecord {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/** 同组织内类别代码已存在（撞唯一索引 23505）。 */
export class ProductCategoryCodeConflictError extends Error {
  constructor(public readonly code: string) {
    super(`product category code already exists: ${code}`);
    this.name = 'ProductCategoryCodeConflictError';
  }
}

/** 找不到该类别（改/删时）。 */
export class ProductCategoryNotFoundError extends Error {
  constructor(public readonly categoryId: string) {
    super(`product category not found: ${categoryId}`);
    this.name = 'ProductCategoryNotFoundError';
  }
}

/** 类别已被订单引用，不能删（只能停用）。 */
export class ProductCategoryReferencedError extends Error {
  constructor(public readonly categoryId: string) {
    super(`product category is referenced by orders: ${categoryId}`);
    this.name = 'ProductCategoryReferencedError';
  }
}

export interface ProductCategoryListFilter {
  organizationId: string;
  /** 是否包含停用项。缺省只返回启用项（新建下拉只该看到启用的）。 */
  includeInactive: boolean;
}

export interface CreateProductCategoryInput {
  organizationId: string;
  code: string;
  name: string;
  sortOrder?: number;
  isActive?: boolean;
}

export interface UpdateProductCategoryInput {
  organizationId: string;
  categoryId: string;
  name?: string;
  sortOrder?: number;
  isActive?: boolean;
}

export interface ProductCategoryRepository {
  list(filter: ProductCategoryListFilter): Promise<ProductCategoryRecord[]>;
  create(input: CreateProductCategoryInput): Promise<ProductCategoryRecord>;
  update(input: UpdateProductCategoryInput): Promise<ProductCategoryRecord>;
  remove(organizationId: string, categoryId: string): Promise<void>;
}

function toRecord(row: CategoryRow): ProductCategoryRecord {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: row.is_active,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createSupabaseProductCategoryRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): ProductCategoryRepository {
  // 注意：这里收的是 `ApiEnvironment['Bindings']`（即 env 的环境变量部分），
  // 与 regions / suppliers 的工厂函数同口径。写 `ApiEnvironment` 会报
  // 「Type 'ApiEnvironment' has no properties in common with ...」。
  const client = createRestClient(environment, token);

  return {
    async list(filter) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${filter.organizationId}`);
      query.set('select', CATEGORY_COLUMNS);
      // 停用项要不要一起出来，由调用方决定：管理页要看到停用项才能重新启用，
      // 新建下拉只该有启用的。
      if (!filter.includeInactive) query.set('is_active', 'eq.true');
      query.set('order', 'sort_order.asc,code.asc');
      query.set('limit', String(CATEGORY_ROW_LIMIT));

      const rows = await client.rest<CategoryRow[]>(`product_categories?${query.toString()}`, {
        organizationId: filter.organizationId,
      });
      return rows.map(toRecord);
    },

    async create(input) {
      try {
        const rows = await client.rest<CategoryRow[]>(`product_categories`, {
          method: 'POST',
          organizationId: input.organizationId,
          // PostgREST 靠这个头决定返回写入后的行；不传它 POST 回的是空体。
          headers: { Prefer: 'return=representation' },
          body: {
            organization_id: input.organizationId,
            code: input.code,
            name: input.name,
            sort_order: input.sortOrder ?? 0,
            is_active: input.isActive ?? true,
          },
        });
        const row = rows[0];
        if (!row) throw new ProductCategoryNotFoundError(input.code);
        return toRecord(row);
      } catch (cause) {
        if (cause instanceof RestConflictError) {
          throw new ProductCategoryCodeConflictError(input.code);
        }
        throw cause;
      }
    },

    async update(input) {
      const patch: Record<string, unknown> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.sortOrder !== undefined) patch.sort_order = input.sortOrder;
      if (input.isActive !== undefined) patch.is_active = input.isActive;
      // 刻意不写 code：契约里没有它，这里也不留口子。

      const rows = await client.rest<CategoryRow[]>(
        `product_categories?id=eq.${input.categoryId}&organization_id=eq.${input.organizationId}`,
        {
          method: 'PATCH',
          organizationId: input.organizationId,
          headers: { Prefer: 'return=representation' },
          body: patch,
        },
      );
      const row = rows[0];
      if (!row) throw new ProductCategoryNotFoundError(input.categoryId);
      return toRecord(row);
    },

    async remove(organizationId, categoryId) {
      /**
       * 先看这个类别有没有被订单用过。
       *
       * 注意：`orders.product_category_code` 存的是**两位类别代码**（如 01），
       * 不是这里的 categoryId（uuid）。所以要先按 id 查出 code，再按 code 查订单。
       *
       * 为什么要挡：删掉类别后，历史订单的类别代码还在，但已没有对应的类别名可显示，
       * 团号里的类别码也会指向空。客户要的「旧类别停用后历史团号继续显示」，
       * 靠的正是停用（is_active=false）而非删除。
       *
       * 所以：**被用过的类别只能停用，不能删**。与 regions 的删除保护同思路。
       */
      const found = await client.rest<Array<{ code: string }>>(
        `product_categories?id=eq.${categoryId}&organization_id=eq.${organizationId}&select=code`,
        { organizationId },
      );
      const code = found[0]?.code;
      if (!code) throw new ProductCategoryNotFoundError(categoryId);

      const used = await client.rest<Array<{ id: string }>>(
        `orders?organization_id=eq.${organizationId}&product_category_code=eq.${encodeURIComponent(code)}&select=id&limit=1`,
        { organizationId },
      );
      if (used.length > 0) throw new ProductCategoryReferencedError(categoryId);

      const rows = await client.rest<Array<{ id: string }>>(
        `product_categories?id=eq.${categoryId}&organization_id=eq.${organizationId}`,
        {
          method: 'DELETE',
          organizationId,
          headers: { Prefer: 'return=representation' },
        },
      );
      if (rows.length === 0) throw new ProductCategoryNotFoundError(categoryId);
    },
  };
}
