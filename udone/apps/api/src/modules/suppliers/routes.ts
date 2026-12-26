import { Hono } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  createSupplierRequestSchema,
  supplierListQuerySchema,
  supplierParamsSchema,
  supplierRecycleBinQuerySchema,
  updateSupplierRequestSchema,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { SupplierNameConflictError, supplierRepository } from './supplier-service';

export const supplierRoutes = new Hono<ApiEnvironment>();

supplierRoutes.get(
  ROUTES.listSuppliers.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SUPPLIER_READ),
  async (context) => {
    const query = parseQuery(context, supplierListQuerySchema);
    const page = await supplierRepository(context.env, context.get('authToken')).list({
      organizationId: context.get('auth').organizationId,
      keyword: query.keyword,
      settlement: query.settlement,
      type: query.type,
      subType: query.subType,
      activeOnly: query.activeOnly !== 'false',
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      order: query.order,
    });
    return respond(context, 'listSuppliers', {
      items: page.items,
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

/**
 * 回收站列表。挂在 /api/suppliers/:supplierId 之前注册：
 * 否则 recycle-bin 会被当成一个 supplierId，PATCH/DELETE 也永远不会匹配到这里。
 * 权限用 supplier.restore 而不是 supplier.read：能读已删除 = 能恢复。
 */
supplierRoutes.get(
  ROUTES.listSupplierRecycleBin.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SUPPLIER_RESTORE),
  async (context) => {
    const query = parseQuery(context, supplierRecycleBinQuerySchema);
    const page = await supplierRepository(context.env, context.get('authToken')).listDeleted({
      organizationId: context.get('auth').organizationId,
      keyword: query.keyword,
      page: query.page,
      pageSize: query.pageSize,
    });
    return respond(context, 'listSupplierRecycleBin', {
      items: page.items,
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

supplierRoutes.post(
  ROUTES.restoreSupplier.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SUPPLIER_RESTORE),
  async (context) => {
    const { supplierId } = parseParams(context, supplierParamsSchema);
    const restored = await supplierRepository(context.env, context.get('authToken')).restore(
      context.get('auth').organizationId,
      supplierId,
    );
    if (!restored) {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Supplier is not in the recycle bin');
    }
    return respond(context, 'restoreSupplier', { restoredSupplierId: supplierId });
  },
);

supplierRoutes.post(
  ROUTES.createSupplier.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SUPPLIER_WRITE),
  async (context) => {
    const input = await parseJson(context, createSupplierRequestSchema);
    const supplier = await supplierRepository(context.env, context.get('authToken'))
      .create(context.get('auth').organizationId, input)
      .catch((cause) => {
        if (cause instanceof SupplierNameConflictError) {
          throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'A supplier with this name exists');
        }
        throw cause;
      });
    return respond(context, 'createSupplier', { supplier }, 201);
  },
);

supplierRoutes.patch(
  ROUTES.updateSupplier.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SUPPLIER_WRITE),
  async (context) => {
    const { supplierId } = parseParams(context, supplierParamsSchema);
    const input = await parseJson(context, updateSupplierRequestSchema);
    const supplier = await supplierRepository(context.env, context.get('authToken'))
      .update(context.get('auth').organizationId, supplierId, input)
      .catch((cause) => {
        if (cause instanceof SupplierNameConflictError) {
          throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'A supplier with this name exists');
        }
        throw cause;
      });
    if (supplier === 'not_found') {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Supplier not found');
    }
    return respond(context, 'updateSupplier', { supplier });
  },
);

supplierRoutes.delete(
  ROUTES.deleteSupplier.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SUPPLIER_WRITE),
  async (context) => {
    const { supplierId } = parseParams(context, supplierParamsSchema);
    const result = await supplierRepository(context.env, context.get('authToken')).delete(
      context.get('auth').organizationId,
      supplierId,
    );
    if (result === 'not_found') {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Supplier not found');
    }
    if (result === 'in_use') {
      // 409 OBJECT_REFERENCED 而不是 CONFLICT：调用方要靠这个码区分
      // 「名字撞了」和「被引用了」，两者给人的下一步完全不同。
      throw new ApiHttpError(
        409,
        ERROR_CODES.OBJECT_REFERENCED,
        'Supplier is referenced by payable lines',
      );
    }
    return respond(context, 'deleteSupplier', { deletedSupplierId: supplierId });
  },
);
