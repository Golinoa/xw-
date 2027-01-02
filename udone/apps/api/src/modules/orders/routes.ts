import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  canViewOrderListFinancials,
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  assignOrderOwnersRequestSchema,
  upsertResourceArrangementRequestSchema,
  orderBatchLockRequestSchema,
  createOrderRequestSchema,
  orderDeleteRequestSchema,
  orderExportQuerySchema,
  orderListQuerySchema,
  orderModifyParamsSchema,
  orderParamsSchema,
  orderReconcileRequestSchema,
  orderRecycleBinQuerySchema,
  summarizeAmountLines,
  createOrderModifyRequestSchema,
  decideOrderModifyRequestSchema,
  transitionOrderRequestSchema,
  updateOrderRequestSchema,
} from '@erp/contracts';
import type {
  OrderDetail,
  OrderExportRow,
  OrderListItem,
  OrderRecycleBinItem,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { maskEmail, maskIdNumber, maskPhone } from '../customers/customer-service';
import type { OrderMutationError, OrderRecord, OrderRepository } from './order-service';
import {
  OrderCustomerInvalidError,
  OrderGuideInvalidError,
  OrderRouteNotAvailableError,
  orderRepository,
} from './order-service';
import { orderModifyRepository } from './order-modify-service';

export const orderRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

function repository(context: ApiContext): OrderRepository {
  return orderRepository(context.env, context.get('authToken'));
}

/** 封团后修改申请的仓储。 */
function modifyRepository(context: ApiContext) {
  return (
    context.env.ORDER_MODIFY_REPOSITORY ??
    orderModifyRepository(context.env, context.get('authToken'))
  );
}

/**
 * 修改申请的 SQL 错误 → HTTP。
 *
 * 四个可预期的失败：
 * - `order_not_locked`（22023）：订单没封团，不需要申请；
 * - `modify_request_already_pending`（23505）：已经有待审申请；
 * - `request_not_pending`（22023）：已经批过/被拒过，不能再审；
 * - `request_not_found`（P0002）：找不到。
 */
function modifyError(cause: unknown): never {
  const message = cause instanceof Error ? cause.message : '';
  if (message.includes('order_not_locked')) {
    throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Order is not locked');
  }
  if (message.includes('modify_request_already_pending')) {
    throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'A pending modify request already exists');
  }
  if (message.includes('modify_request_already_approved')) {
    throw new ApiHttpError(
      409,
      ERROR_CODES.MODIFY_REQUEST_ALREADY_APPROVED,
      '已有未使用的批准，请先完成本次修改',
    );
  }
  if (message.includes('request_not_pending')) {
    throw new ApiHttpError(409, ERROR_CODES.CONFLICT, 'The modify request is not pending');
  }
  if (message.includes('request_not_found') || message.includes('order_not_found')) {
    throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'The modify request was not found');
  }
  throw cause;
}

/**
 * 复刻版列表的「供应商」列。
 *
 * 订单可能有多个供应商（地接 + 车队 + 酒店），列表只有一列宽：
 * 一个供应商给名字，多个统一给「多家供应商」，没有应付明细时省略字段。
 * 用 supplierId 而不是 supplierName 去重——同名不同 id 在同一组织里不会出现，
 * 但供应商改名后同一批应付行上的名称 snapshot 可能不一致，按 id 去重才不会
 * 把同一个供应商算成两家。
 */
function listSupplierName(record: OrderRecord): string | undefined {
  const supplierIds = new Set(record.payables.map((line) => line.supplierId));
  if (supplierIds.size === 0) return undefined;
  if (supplierIds.size > 1) return '多家供应商';
  return record.payables[0]?.supplierName ?? undefined;
}

function toListItem(
  record: OrderRecord,
  options: { includeFinancials: boolean } = { includeFinancials: true },
): OrderListItem {
  const supplierName = listSupplierName(record);
  // 未收/未付从明细算，不拿「合计 − 已确认」再减一遍：明细是唯一真源，
  // 而且两侧的算法与财务摘要保持同一份实现（`summarizeAmountLines`）。
  const receivable = summarizeAmountLines(record.receivables);
  const payable = summarizeAmountLines(record.payables);
  return {
    id: record.id,
    orderNumber: record.orderNumber,
    customerId: record.customerId,
    customerName: record.customerName,
    orderType: record.orderType,
    status: record.status,
    ...(record.salesOwnerId ? { salesOwnerId: record.salesOwnerId } : {}),
    ...(record.departureOwnerId ? { departureOwnerId: record.departureOwnerId } : {}),
    ...(record.routeName ? { routeName: record.routeName } : {}),
    ...(record.departureDate ? { departureDate: record.departureDate } : {}),
    ...(record.returnDate ? { returnDate: record.returnDate } : {}),
    adultCount: record.adultCount,
    childCount: record.childCount,
    personCount: record.personCount,
    receivableTotal: record.receivableTotal,
    // 销售角色的列表主表不返回成本利润字段：省略而不是置 0，避免把「不可见」
    // 伪装成「金额为 0」。详情页与统计请求走完整投影。
    ...(options.includeFinancials
      ? {
          payableTotal: record.payableTotal,
          profit: record.profit,
          unpaidAmount: payable.outstanding,
        }
      : {}),
    uncollectedAmount: receivable.outstanding,
    ...(record.reconciledAt ? { reconciledAt: record.reconciledAt } : {}),
    // 三列复刻字段都不是 orders 表上的列：来源来自 customers→customer_sources，
    // 供应商来自应付明细，创建人来自成员显示名。取不到就省略，不补空字符串。
    ...(record.customerSource ? { customerSource: record.customerSource } : {}),
    ...(supplierName ? { supplierName } : {}),
    ...(record.creatorName ? { creatorName: record.creatorName } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** 回收站条目：不带明细行（多给一次金额明细就多一次泄露面），只给列表要看的字段。 */
function toRecycleBinItem(record: OrderRecord): OrderRecycleBinItem {
  return {
    id: record.id,
    orderNumber: record.orderNumber,
    customerName: record.customerName,
    orderType: record.orderType,
    status: record.status,
    ...(record.routeName ? { routeName: record.routeName } : {}),
    ...(record.departureDate ? { departureDate: record.departureDate } : {}),
    personCount: record.personCount,
    receivableTotal: record.receivableTotal,
    payableTotal: record.payableTotal,
    profit: record.profit,
    ...(record.previousStatus ? { previousStatus: record.previousStatus } : {}),
    ...(record.creatorName ? { creatorName: record.creatorName } : {}),
    createdAt: record.createdAt,
    // 能走到这里的都是已删除行，deleted_at 一定存在；契约里它是必填的，
    // 兜底用 updatedAt 而不是空串，免得导出一列空日期让人以为数据坏了。
    deletedAt: record.deletedAt ?? record.updatedAt,
  };
}

/**
 * 导出行。列序与契约 orderExportRowSchema 一致；目标站真实导出 31 列已存档在
 * Docs/replica/evidence/target-probe-2026-12-07.md，客户端按同一列序拼 CSV。
 */
function toExportRow(record: OrderRecord): OrderExportRow {
  const receivable = summarizeAmountLines(record.receivables);
  return {
    orderNumber: record.orderNumber,
    status: record.status,
    ...(record.tourCode ? { tourCode: record.tourCode } : {}),
    customerName: record.customerName,
    ...(record.customerPhone ? { contactMasked: maskPhone(record.customerPhone) } : {}),
    ...(record.customerEmail ? { customerEmail: maskEmail(record.customerEmail) } : {}),
    ...(record.customerIdNumber ? { idNumberMasked: maskIdNumber(record.customerIdNumber) } : {}),
    ...(record.customerSource ? { customerSource: record.customerSource } : {}),
    ...(record.routeName ? { routeName: record.routeName } : {}),
    ...(record.routeType ? { routeType: record.routeType } : {}),
    ...(record.departureCity ? { departureCity: record.departureCity } : {}),
    ...(record.days !== undefined ? { days: record.days } : {}),
    ...(record.departureDate ? { departureDate: record.departureDate } : {}),
    adultCount: record.adultCount,
    childCount: record.childCount,
    personCount: record.personCount,
    ...(record.productDetails ? { productDetails: record.productDetails } : {}),
    receivableTotal: record.receivableTotal,
    confirmedIn: receivable.confirmed,
    uncollectedAmount: receivable.outstanding,
    supplierPayable: 0,
    supplierPaid: 0,
    supplierUnpaid: 0,
    // 目标站的「收款笔数」按已确认金额 > 0 的明细行计；库内没有独立结算流水表，
    // 已确认行就是最接近的口径，与 supplier* 三列恒 0 的处理保持同一态度。
    receiptCount: record.receivables.filter((line) => line.confirmedAmount > 0).length,
    paymentCount: record.payables.filter((line) => line.confirmedAmount > 0).length,
    payableTotal: record.payableTotal,
    profit: record.profit,
    ...(record.creatorName ? { creatorName: record.creatorName } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.remark ? { remark: record.remark } : {}),
  };
}

function toDetail(record: OrderRecord): OrderDetail {
  const payable = summarizeAmountLines(record.payables);
  return {
    ...toListItem(record, { includeFinancials: true }),
    // 详情契约把成本/利润字段固定为必填：列表投影允许缺省，这里显式补齐。
    payableTotal: record.payableTotal,
    profit: record.profit,
    unpaidAmount: payable.outstanding,
    ...(record.previousStatus ? { previousStatus: record.previousStatus } : {}),
    ...(record.remark ? { remark: record.remark } : {}),
    ...(record.statusReason ? { statusReason: record.statusReason } : {}),
    receivables: record.receivables,
    payables: record.payables,
    version: record.version,
  };
}

/** 乐观结果 → HTTP。状态冲突与版本冲突都是 409，但错误码必须区分，前端处理方式不同。 */
function mutationError(errorCode: OrderMutationError) {
  if (errorCode === 'ORDER_STATE_CONFLICT') {
    return new ApiHttpError(
      409,
      ERROR_CODES.ORDER_STATE_CONFLICT,
      'The order status does not allow this action',
    );
  }
  if (errorCode === 'ITINERARY_REQUIRED') {
    return new ApiHttpError(
      409,
      ERROR_CODES.VALIDATION_ERROR,
      'Add at least one itinerary day and upload a travel document before confirming or locking the order',
      { reason: 'ITINERARY_REQUIRED' },
    );
  }
  if (
    errorCode === 'PAYABLE_NOT_FOUND' ||
    errorCode === 'INVALID_RESOURCE_TYPE' ||
    errorCode === 'INVALID_STATUS'
  ) {
    return new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid resource arrangement', {
      reason: errorCode,
    });
  }
  if (errorCode === 'SALES_OWNER_INVALID' || errorCode === 'DEPARTURE_OWNER_INVALID') {
    return new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      errorCode === 'SALES_OWNER_INVALID'
        ? 'The sales owner must be an active member with a sales role'
        : 'The tour operator must be an active member with a tour operations role',
      { reason: errorCode },
    );
  }
  if (errorCode === 'VERSION_CONFLICT') {
    return new ApiHttpError(409, ERROR_CODES.CONFLICT, 'The order was modified by another user');
  }
  if (errorCode === 'LINE_HAS_PAYMENTS') {
    return new ApiHttpError(
      409,
      ERROR_CODES.ORDER_LINE_HAS_PAYMENTS,
      'The amount line already has confirmed or pending payments and cannot be removed',
    );
  }
  if (errorCode === 'LINE_AMOUNT_CONFLICT') {
    return new ApiHttpError(
      409,
      ERROR_CODES.ORDER_LINE_AMOUNT_CONFLICT,
      'The amount cannot be lower than the confirmed and pending payments on this line',
    );
  }
  // 行 id 对不上是调用方的问题（表单拿了过期数据或拼错了 id），不是服务端状态冲突。
  if (errorCode === 'LINE_NOT_FOUND' || errorCode === 'LINE_DUPLICATE') {
    return new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      errorCode === 'LINE_DUPLICATE'
        ? 'The same amount line appears twice in the request'
        : 'One of the amount lines does not belong to this order',
    );
  }
  return new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
}

orderRoutes.get(
  ROUTES.listOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const query = parseQuery(context, orderListQuerySchema);
    const auth = context.get('auth');
    const page = await repository(context).list({
      organizationId: auth.organizationId,
      keyword: query.keyword,
      status: query.status,
      orderType: query.orderType,
      customerId: query.customerId,
      departureFrom: query.departureFrom,
      departureTo: query.departureTo,
      dateType: query.dateType,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      supplierId: query.supplierId,
      creatorId: query.creatorId,
      customerSourceId: query.customerSourceId,
      // regionId / routeTypeId 一路带到这里只是为了形状一致：服务层的 buildFilter
      // 明确不筛它们（库内没有可反查的 id 载体），见 order-service 的注释。
      regionId: query.regionId,
      routeTypeId: query.routeTypeId,
      reconciled: query.reconciled,
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      order: query.order,
      ownerUserId: auth.dataScope === 'own' ? auth.userId : undefined,
    });
    // 列表接口按岗位裁剪成本/利润字段：销售默认拿不到，显式
    // includeFinancials 仅服务于业绩统计/经营分析等明细聚合，数据范围仍为 own。
    const includeFinancials =
      canViewOrderListFinancials(auth.role) || query.includeFinancials === true;
    return respond(context, 'listOrders', {
      items: page.items.map((record) => toListItem(record, { includeFinancials })),
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

orderRoutes.post(
  ROUTES.upsertResourceArrangement.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const body = await parseJson(context, upsertResourceArrangementRequestSchema);
    const result = await repository(context).upsertArrangement(
      context.get('auth').organizationId,
      orderId,
      body,
    );
    if (!result.ok) throw mutationError(result.errorCode);
    return respond(context, 'upsertResourceArrangement', { order: toDetail(result.order) });
  },
);

orderRoutes.post(
  ROUTES.assignOrderOwners.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const body = await parseJson(context, assignOrderOwnersRequestSchema);
    const result = await repository(context).assignOwners(
      context.get('auth').organizationId,
      orderId,
      body.salesOwnerId,
      body.departureOwnerId,
      body.version,
    );
    if (!result.ok) throw mutationError(result.errorCode);
    return respond(context, 'assignOrderOwners', { order: toDetail(result.order) });
  },
);

orderRoutes.post(
  ROUTES.createOrder.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const input = await parseJson(context, createOrderRequestSchema);
    const auth = context.get('auth');
    const order = await repository(context)
      .create(auth.organizationId, {
        customerId: input.customerId,
        orderType: input.orderType,
        guideId: input.guideId,
        routeName: input.routeName,
        routeId: input.routeId,
        departureDate: input.departureDate,
        returnDate: input.returnDate,
        // 团号来源：三者齐备时创建函数自动生成团号。
        countryCode: input.countryCode,
        productCategoryCode: input.productCategoryCode,
        adultCount: input.adultCount,
        childCount: input.childCount,
        receivables: input.receivables,
        payables: input.payables,
        remark: input.remark,
      })
      .catch((cause) => {
        if (cause instanceof OrderCustomerInvalidError) {
          throw new ApiHttpError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'The customer or supplier does not belong to this organization',
          );
        }
        if (cause instanceof OrderGuideInvalidError) {
          throw new ApiHttpError(
            409,
            ERROR_CODES.GUIDE_INVALID,
            'The guide is inactive or does not belong to this organization',
          );
        }
        if (cause instanceof OrderRouteNotAvailableError) {
          throw new ApiHttpError(
            409,
            ERROR_CODES.ROUTE_NOT_AVAILABLE,
            'The selected route is unavailable; please choose another route',
          );
        }
        throw cause;
      });
    return respond(context, 'createOrder', { order: toDetail(order) }, 201);
  },
);

/**
 * 回收站、导出必须先于 `/api/orders/:orderId` 注册：Hono 按注册顺序匹配，
 * 反过来 recycle-bin 会被当成一个 orderId 吃掉（契约表里也按这个顺序排）。
 */
orderRoutes.get(
  ROUTES.listDeletedOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_RESTORE),
  async (context) => {
    const query = parseQuery(context, orderRecycleBinQuerySchema);
    const page = await repository(context).listDeleted(context.get('auth').organizationId, {
      keyword: query.keyword,
      page: query.page,
      pageSize: query.pageSize,
    });
    return respond(context, 'listDeletedOrders', {
      items: page.items.map(toRecycleBinItem),
      total: page.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

orderRoutes.get(
  ROUTES.exportOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const query = parseQuery(context, orderExportQuerySchema);
    const auth = context.get('auth');
    const result = await repository(context).exportRows(auth.organizationId, {
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.orderType ? { orderType: query.orderType } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.departureFrom ? { departureFrom: query.departureFrom } : {}),
      ...(query.departureTo ? { departureTo: query.departureTo } : {}),
      // 导出复用 buildFilter：这里漏一个参数，就会出现「列表筛过、导出没筛」。
      ...(query.dateType ? { dateType: query.dateType } : {}),
      ...(query.dateFrom ? { dateFrom: query.dateFrom } : {}),
      ...(query.dateTo ? { dateTo: query.dateTo } : {}),
      ...(query.supplierId ? { supplierId: query.supplierId } : {}),
      ...(query.creatorId ? { creatorId: query.creatorId } : {}),
      ...(query.customerSourceId ? { customerSourceId: query.customerSourceId } : {}),
      ...(query.regionId ? { regionId: query.regionId } : {}),
      ...(query.routeTypeId ? { routeTypeId: query.routeTypeId } : {}),
      ...(query.reconciled ? { reconciled: query.reconciled } : {}),
      // 导出也必须守 own 数据范围，否则「看不到但导得出」。
      ...(auth.dataScope === 'own' ? { ownerUserId: auth.userId } : {}),
    });
    return respond(context, 'exportOrders', {
      items: result.items.map(toExportRow),
      total: result.total,
      truncated: result.truncated,
    });
  },
);

orderRoutes.post(
  ROUTES.reconcileOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, orderReconcileRequestSchema);
    const updated = await repository(context).reconcile(
      context.get('auth').organizationId,
      body.orderIds,
      body.reconciled,
    );
    return respond(context, 'reconcileOrders', {
      reconciled: body.reconciled,
      updatedOrderIds: updated,
    });
  },
);

orderRoutes.delete(
  ROUTES.deleteOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, orderDeleteRequestSchema);
    const deleted = await repository(context).softDeleteMany(
      context.get('auth').organizationId,
      body.orderIds,
    );
    return respond(context, 'deleteOrders', { deletedOrderIds: deleted });
  },
);

orderRoutes.post(
  ROUTES.batchLockOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, orderBatchLockRequestSchema);
    const locked = await repository(context).batchLock(
      context.get('auth').organizationId,
      body.orderIds,
      body.reason,
    );
    const lockedSet = new Set(locked);
    return respond(context, 'batchLockOrders', {
      lockedOrderIds: locked,
      skippedOrderIds: body.orderIds.filter((id) => !lockedSet.has(id)),
    });
  },
);

orderRoutes.post(
  ROUTES.restoreOrder.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_RESTORE),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const restored = await repository(context).restore(context.get('auth').organizationId, orderId);
    // 恢复是个「有没有这条已删除订单」的问题：没有就是 404，不假装成功。
    if (!restored) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
    return respond(context, 'restoreOrder', { restoredOrderId: restored });
  },
);

orderRoutes.get(
  ROUTES.getOrder.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const order = await repository(context).findById(context.get('auth').organizationId, orderId);
    if (!order) throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found');
    return respond(context, 'getOrder', { order: toDetail(order) });
  },
);

orderRoutes.patch(
  ROUTES.updateOrder.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const body = await parseJson(context, updateOrderRequestSchema);
    const result = await repository(context)
      .update(context.get('auth').organizationId, orderId, body.version, {
        customerId: body.customerId,
        orderType: body.orderType,
        guideId: body.guideId,
        routeName: body.routeName,
        departureDate: body.departureDate,
        returnDate: body.returnDate,
        countryCode: body.countryCode,
        productCategoryCode: body.productCategoryCode,
        adultCount: body.adultCount,
        childCount: body.childCount,
        receivables: body.receivables,
        payables: body.payables,
        remark: body.remark,
      })
      .catch((cause) => {
        if (cause instanceof OrderCustomerInvalidError) {
          throw new ApiHttpError(
            400,
            ERROR_CODES.VALIDATION_ERROR,
            'The customer or supplier does not belong to this organization',
          );
        }
        if (cause instanceof OrderGuideInvalidError) {
          throw new ApiHttpError(
            409,
            ERROR_CODES.GUIDE_INVALID,
            'The guide is inactive or does not belong to this organization',
          );
        }
        throw cause;
      });
    if (!result.ok) throw mutationError(result.errorCode);
    return respond(context, 'updateOrder', { order: toDetail(result.order) });
  },
);

orderRoutes.post(
  ROUTES.transitionOrder.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const body = await parseJson(context, transitionOrderRequestSchema);
    if (['confirm', 'lock'].includes(body.action)) {
      const ready = await repository(context).itineraryReady(
        context.get('auth').organizationId,
        orderId,
      );
      if (!ready) throw mutationError('ITINERARY_REQUIRED');
    }
    const result = await repository(context).transition(
      context.get('auth').organizationId,
      orderId,
      body.version,
      body.action,
      body.reason,
    );
    if (!result.ok) throw mutationError(result.errorCode);
    return respond(context, 'transitionOrder', { order: toDetail(result.order) });
  },
);

/**
 * 封团后修改申请（客户确认稿 订单管理 第 101 行）。
 *
 * 销售提交申请（order.write）→ 老板审批（settings.manage，在仓储里的
 * `decide_order_modify` 判）。批准后放行一次修改（update_order_with_items
 * 的封团判定会查 `order_modify_approved`）。
 */
orderRoutes.post(
  ROUTES.createOrderModifyRequest.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const body = await parseJson(context, createOrderModifyRequestSchema);
    const request = await modifyRepository(context)
      .request(context.get('auth').organizationId, orderId, body.reason)
      .catch((cause) => modifyError(cause));
    return respond(context, 'createOrderModifyRequest', { request }, 201);
  },
);

orderRoutes.get(
  ROUTES.listOrderModifyRequests.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context) => {
    const { orderId } = parseParams(context, orderParamsSchema);
    const items = await modifyRepository(context).list(context.get('auth').organizationId, orderId);
    return respond(context, 'listOrderModifyRequests', { items });
  },
);

orderRoutes.post(
  ROUTES.decideOrderModifyRequest.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const { requestId } = parseParams(context, orderModifyParamsSchema);
    const body = await parseJson(context, decideOrderModifyRequestSchema);
    const request = await modifyRepository(context)
      .decide(context.get('auth').organizationId, requestId, body.decision)
      .catch((cause) => modifyError(cause));
    return respond(context, 'decideOrderModifyRequest', { request });
  },
);
