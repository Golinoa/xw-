import { Hono } from 'hono';
import type { Context } from 'hono';
import { PERMISSIONS, ROUTES, orderAiSuggestRequestSchema } from '@erp/contracts';
import type { OrderAiCustomerMatch, OrderAiRouteMatch } from '@erp/contracts';
import { parseJson, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { customerRepository, maskPhone } from '../customers/customer-service';
import { tourRouteRepository } from '../routes/route-service';
import { fieldStatuses, orderAiSuggester } from './order-ai-service';

/**
 * AI 辅助下单（R-ORDER-AI-01）。
 *
 * 这条路由**只读**：解析文本、查一遍同手机号的客户与同名的线路，然后返回建议。
 * 目标站的 `POST /orders/ai-parse` 会在解析时顺手建客户和线路并回填
 * `_customer_id`/`_route_id`，这里刻意不复制——理由见 `@erp/contracts` 的
 * `order-ai.ts` 头注释：一次误粘贴就在主数据里多出两条查不到来源的记录。
 *
 * 权限用 `order.write` 而不是 `order.read`：这条端点存在的唯一目的是填写新建
 * 订单表单，只有能建单的人才需要它。
 */

export const orderAiRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

/** 候选条数上限。下拉里超过 5 条候选时，用户不如自己打字搜索。 */
const MATCH_LIMIT = 5;

async function findCustomerMatches(
  context: ApiContext,
  phone: string | null,
): Promise<OrderAiCustomerMatch[]> {
  if (!phone) return [];
  const repository = customerRepository(context.env, context.get('authToken'));
  const records = await repository.findDuplicatesByPhone(
    context.get('auth').organizationId,
    phone,
  );
  return records.slice(0, MATCH_LIMIT).map((record) => ({
    id: record.id,
    name: record.name,
    // 列表里回显掩码而不是原值：这条响应会进浏览器内存与日志，原文只在请求体里。
    phoneMasked: maskPhone(record.phone ?? phone),
    createdAt: record.createdAt,
  }));
}

async function findRouteMatches(
  context: ApiContext,
  routeName: string | null,
): Promise<OrderAiRouteMatch[]> {
  if (!routeName) return [];
  const page = await tourRouteRepository(context.env, context.get('authToken')).list({
    organizationId: context.get('auth').organizationId,
    keyword: routeName,
    activeOnly: true,
    page: 1,
    pageSize: MATCH_LIMIT,
    sort: 'name',
    order: 'asc',
  });
  return page.items.map((route) => ({
    id: route.id,
    name: route.name,
    days: route.days ?? null,
  }));
}

orderAiRoutes.post(
  ROUTES.suggestOrderDraft.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, orderAiSuggestRequestSchema);
    const suggestion = await orderAiSuggester(context.env).suggest({
      rawText: body.rawText,
      organizationId: context.get('auth').organizationId,
    });
    // 两个查询互不依赖，并发即可；任一失败都不该让整条建议消失——候选是加分项，
    // 草稿才是主产物。所以用 allSettled 并在失败时退回空候选。
    const [customers, routes] = await Promise.allSettled([
      findCustomerMatches(context, suggestion.draft.customerPhone),
      findRouteMatches(context, suggestion.draft.routeName),
    ]);
    return respond(context, 'suggestOrderDraft', {
      draft: suggestion.draft,
      fields: fieldStatuses(suggestion.draft),
      customerMatches: customers.status === 'fulfilled' ? customers.value : [],
      routeMatches: routes.status === 'fulfilled' ? routes.value : [],
      notices: suggestion.notices,
    });
  },
);
