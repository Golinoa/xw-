import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  createGuideExpenseRequestSchema,
  createGuideRequestSchema,
  guideExpenseDecideRequestSchema,
  guideExpenseDecisionParamsSchema,
  guideExpenseListQuerySchema,
  guideListQuerySchema,
  guideParamsSchema,
  guideScheduleQuerySchema,
  updateGuideRequestSchema,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import type { GuideRepository, GuideScheduleRecord } from './guides-service';
import { GuideNameConflictError, guideRepository } from './guides-service';

/**
 * 导游主数据与报账的 HTTP 面。
 *
 * 两个路径顺序陷阱都在这里显式绕开：
 * 1. `/api/guides/schedule` 与 `/api/guides/:guideId` 同段数，固定路径先注册；
 * 2. 决策接口的路径只带 `expenseId`（`/api/guides/expenses/:expenseId/decide`），
 *    它比 `/api/guides/:guideId/expenses` 多一段，所以不会被当成 guideId='expenses'。
 *    契约里它同样排在 `/api/guides/:guideId` 之前，前端按 ROUTES 声明顺序发请求。
 */
export const guideRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

function repository(context: ApiContext): GuideRepository {
  return guideRepository(context.env, context.get('authToken'));
}

function guideNotFound(): never {
  throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Guide not found');
}

/** 排期：固定路径，必须早于任何 `/api/guides/:guideId` 的读取。 */
guideRoutes.get(
  ROUTES.getGuideSchedule.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_READ),
  async (context) => {
    const query = parseQuery(context, guideScheduleQuerySchema);
    const organizationId = context.get('auth').organizationId;
    const items = await repository(context).schedule(organizationId, query.from, query.to);

    return respond(context, 'getGuideSchedule', {
      from: query.from,
      to: query.to,
      items: items.map((item) => toScheduleItem(item)),
    });
  },
);

guideRoutes.get(
  ROUTES.listGuides.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_READ),
  async (context) => {
    const query = parseQuery(context, guideListQuerySchema);
    const organizationId = context.get('auth').organizationId;
    const result = await repository(context).list({
      organizationId,
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.scope ? { scope: query.scope } : {}),
      ...(query.role ? { role: query.role } : {}),
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      order: query.order,
    });

    return respond(context, 'listGuides', {
      items: result.items,
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

guideRoutes.post(
  ROUTES.createGuide.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_WRITE),
  async (context) => {
    const body = await parseJson(context, createGuideRequestSchema);
    const organizationId = context.get('auth').organizationId;

    try {
      const guide = await repository(context).create(organizationId, body);

      return respond(context, 'createGuide', { guide }, 201);
    } catch (cause) {
      if (cause instanceof GuideNameConflictError) {
        throw new ApiHttpError(
          409,
          ERROR_CODES.GUIDE_NAME_CONFLICT,
          'A guide with the same name already exists',
        );
      }

      throw cause;
    }
  },
);

guideRoutes.post(ROUTES.decideGuideExpense.path, requireAuth(), async (context) => {
  // 审批人既可以是计调/店长（guide.write），也可以是财务（finance.approve）。
  // 数据库里同一条规则写在 decide_guide_expense 里；这里只是提前给出 403，
  // 免得把一次必然失败的 RPC 打出去。
  const auth = context.get('auth');
  const canDecide =
    auth.permissions.includes(PERMISSIONS.GUIDE_WRITE) ||
    auth.permissions.includes(PERMISSIONS.FINANCE_APPROVE);

  if (!canDecide) {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'guide.write or finance.approve is required',
    );
  }

  const { expenseId } = parseParams(context, guideExpenseDecisionParamsSchema);
  const body = await parseJson(context, guideExpenseDecideRequestSchema);
  const organizationId = context.get('auth').organizationId;
  const result = await repository(context).decideExpense(
    organizationId,
    expenseId,
    body.decision,
    body.reason,
  );

  if (!result.ok) {
    if (result.errorCode === 'NOT_FOUND') {
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'Guide expense not found');
    }

    if (result.errorCode === 'STATE_CONFLICT') {
      throw new ApiHttpError(
        409,
        ERROR_CODES.GUIDE_EXPENSE_STATE_CONFLICT,
        'The expense has already been decided',
      );
    }

    throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'The decision was rejected');
  }

  return respond(context, 'decideGuideExpense', { expense: result.expense });
});

guideRoutes.get(
  ROUTES.listGuideExpenses.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_READ),
  async (context) => {
    const { guideId } = parseParams(context, guideParamsSchema);
    const query = parseQuery(context, guideExpenseListQuerySchema);
    const organizationId = context.get('auth').organizationId;
    const guides = repository(context);

    if (!(await guides.findById(organizationId, guideId))) guideNotFound();

    const result = await guides.listExpenses({
      organizationId,
      guideId,
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      order: query.order,
    });

    return respond(context, 'listGuideExpenses', {
      items: result.items,
      total: result.total,
      page: query.page,
      pageSize: query.pageSize,
    });
  },
);

guideRoutes.post(
  ROUTES.createGuideExpense.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_WRITE),
  async (context) => {
    const { guideId } = parseParams(context, guideParamsSchema);
    const body = await parseJson(context, createGuideExpenseRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const expense = await repository(context).createExpense(organizationId, guideId, body);

    if (!expense) guideNotFound();

    return respond(context, 'createGuideExpense', { expense }, 201);
  },
);

guideRoutes.patch(
  ROUTES.updateGuide.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_WRITE),
  async (context) => {
    const { guideId } = parseParams(context, guideParamsSchema);
    const body = await parseJson(context, updateGuideRequestSchema);
    const organizationId = context.get('auth').organizationId;

    try {
      const guide = await repository(context).update(organizationId, guideId, body);

      if (!guide) guideNotFound();

      return respond(context, 'updateGuide', { guide });
    } catch (cause) {
      if (cause instanceof GuideNameConflictError) {
        throw new ApiHttpError(
          409,
          ERROR_CODES.GUIDE_NAME_CONFLICT,
          'A guide with the same name already exists',
        );
      }

      throw cause;
    }
  },
);

guideRoutes.delete(
  ROUTES.deleteGuide.path,
  requireAuth(),
  requirePermission(PERMISSIONS.GUIDE_WRITE),
  async (context) => {
    const { guideId } = parseParams(context, guideParamsSchema);
    const organizationId = context.get('auth').organizationId;
    const deleted = await repository(context).softDelete(organizationId, guideId);

    if (!deleted) guideNotFound();

    return respond(context, 'deleteGuide', { deletedGuideId: guideId });
  },
);

/** 排期行的可空字段在这里统一收敛：契约允许缺省，但不允许 undefined 落进 JSON。 */
function toScheduleItem(item: GuideScheduleRecord) {
  return {
    ...(item.guideId ? { guideId: item.guideId } : {}),
    ...(item.guideName ? { guideName: item.guideName } : {}),
    orderId: item.orderId,
    orderNumber: item.orderNumber,
    customerName: item.customerName,
    personCount: item.personCount,
    ...(item.routeName ? { routeName: item.routeName } : {}),
    departureDate: item.departureDate,
    ...(item.returnDate ? { returnDate: item.returnDate } : {}),
    status: item.status,
  };
}
