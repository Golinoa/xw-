import type { Context } from 'hono';
import { Hono } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  createProductCategoryRequestSchema,
  productCategoryListQuerySchema,
  productCategoryParamsSchema,
  updateProductCategoryRequestSchema,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import { ApiHttpError } from '../../middleware/error-handler';
import {
  ProductCategoryCodeConflictError,
  ProductCategoryNotFoundError,
  ProductCategoryReferencedError,
  createSupabaseProductCategoryRepository,
  type ProductCategoryRepository,
} from './product-category-service';

/**
 * 产品类别主数据路由。
 *
 * 权限复用 `route.read` / `route.write`：类别是线路的基础资料（团号里就带类别代码），
 * 两套权限会让「谁能改类别」与「谁能改线路」出现两个不一致的答案——
 * 迁移 20261219000007 的 RLS 策略用的也是这两个常量，路由与数据库同口径。
 */
export const productCategoryRoutes = new Hono<ApiEnvironment>();

function categoryRepository(context: Context<ApiEnvironment>): ProductCategoryRepository {
  return (
    context.env.PRODUCT_CATEGORY_REPOSITORY ??
    createSupabaseProductCategoryRepository(context.env, context.get('authToken'))
  );
}

function categoryFailure(cause: unknown): never {
  if (cause instanceof ProductCategoryCodeConflictError) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.CONFLICT,
      'A product category with this code already exists',
      { code: cause.code },
    );
  }

  if (cause instanceof ProductCategoryNotFoundError) {
    throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Product category not found', {
      categoryId: cause.categoryId,
    });
  }

  if (cause instanceof ProductCategoryReferencedError) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.CONFLICT,
      'This product category is already used by orders; deactivate it instead of deleting',
      { categoryId: cause.categoryId },
    );
  }

  throw cause;
}

productCategoryRoutes.get(
  ROUTES.listProductCategories.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_READ),
  async (context) => {
    const query = parseQuery(context, productCategoryListQuerySchema);
    const organizationId = context.get('auth').organizationId;
    const items = await categoryRepository(context).list({
      organizationId,
      includeInactive: query.includeInactive === 'true',
    });

    return respond(context, 'listProductCategories', { items });
  },
);

productCategoryRoutes.post(
  ROUTES.createProductCategory.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const body = await parseJson(context, createProductCategoryRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const category = await categoryRepository(context)
      .create({
        organizationId,
        code: body.code,
        name: body.name,
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      })
      .catch(categoryFailure);

    return respond(context, 'createProductCategory', { category }, 201);
  },
);

productCategoryRoutes.patch(
  ROUTES.updateProductCategory.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const params = parseParams(context, productCategoryParamsSchema);
    const body = await parseJson(context, updateProductCategoryRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const category = await categoryRepository(context)
      .update({
        organizationId,
        categoryId: params.categoryId,
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      })
      .catch(categoryFailure);

    return respond(context, 'updateProductCategory', { category });
  },
);

productCategoryRoutes.delete(
  ROUTES.deleteProductCategory.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ROUTE_WRITE),
  async (context) => {
    const params = parseParams(context, productCategoryParamsSchema);
    const organizationId = context.get('auth').organizationId;
    await categoryRepository(context)
      .remove(organizationId, params.categoryId)
      .catch(categoryFailure);

    return respond(context, 'deleteProductCategory', {
      deletedCategoryId: params.categoryId,
    });
  },
);
