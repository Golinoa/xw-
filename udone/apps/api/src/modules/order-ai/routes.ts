import type { OrderAiCustomerMatch, OrderAiRouteMatch } from '@erp/contracts';
import {
  PERMISSIONS,
  ROUTES,
  orderAiSuggestRequestSchema,
  updateOrderAiProviderRequestSchema,
} from '@erp/contracts';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { parseJson, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { customerRepository, maskPhone } from '../customers/customer-service';
import { tourRouteRepository } from '../routes/route-service';
import { readOrderAiProvider, resolveOrderAiProvider, saveOrderAiProvider } from './ai-provider';
import { LlmProviderError, probeLlmConnection, suggestOrderDraftWithLlm } from './llm-suggester';
import { fieldStatuses, parseOrderText } from './order-ai-service';
import type { OrderAiSuggester, ParsedOrderText } from './order-ai-service';

/**
 * AI 辅助下单（R-ORDER-AI-01）。
 *
 * 解析这条路由**只读**：解析文本、查一遍同手机号的客户与同名的线路，然后返回建议。
 * 目标站的 `POST /orders/ai-parse` 会在解析时顺手建客户和线路并回填
 * `_customer_id`/`_route_id`，这里刻意不复制——一次误粘贴就在主数据里多出两条
 * 查不到来源的记录。
 *
 * 引擎选择有三级，优先级从高到低：
 *   1. `ORDER_AI_SUGGESTER` 绑定（测试与将来接第三方网关用）；
 *   2. 租户自己配的模型（设置页填 baseUrl/model/key，库里只存密文）；
 *   3. 本地正则。
 * 第 2 级失败时退回第 3 级并带 `ai_rule_fallback` 提醒：让用户知道「这次是谁解析的」
 * 比假装模型在跑更重要——否则他会以为模型能力就这么差。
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
  const records = await repository.findDuplicatesByPhone(context.get('auth').organizationId, phone);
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

interface SuggestOutcome {
  parsed: ParsedOrderText;
  engine: 'llm' | 'heuristic';
  model: string | null;
}

/** 本地正则 + 兜底提醒：模型调不通时走这里。 */
function heuristicOutcome(
  rawText: string,
  extraNotices: ParsedOrderText['notices'],
): SuggestOutcome {
  const parsed = parseOrderText(rawText);
  return {
    parsed: {
      draft: parsed.draft,
      notices: [...parsed.notices, ...extraNotices],
    },
    engine: 'heuristic',
    model: null,
  };
}

async function suggestForContext(context: ApiContext, rawText: string): Promise<SuggestOutcome> {
  const injected: OrderAiSuggester | undefined = context.env.ORDER_AI_SUGGESTER;
  if (injected) {
    return {
      parsed: await injected.suggest({
        rawText,
        organizationId: context.get('auth').organizationId,
      }),
      engine: 'heuristic',
      model: null,
    };
  }

  let provider;
  try {
    provider = await resolveOrderAiProvider(context.env, context.get('auth').organizationId);
  } catch {
    // 迁移没应用或 service_role 没配：整条 AI 路由不该因此 500，退回正则即可。
    // 这里**不打** ai_rule_fallback：用户根本没配模型，报「模型失败了」只会制造疑问。
    return heuristicOutcome(rawText, []);
  }
  if (!provider.enabled || !provider.apiKey) {
    return heuristicOutcome(rawText, []);
  }

  try {
    const parsed = await suggestOrderDraftWithLlm(rawText, {
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: provider.apiKey,
    });
    return { parsed, engine: 'llm', model: provider.model };
  } catch (error) {
    /* v8 ignore start -- suggestOrderDraftWithLlm 只抛 LlmProviderError，非 Error 的右臂取不到 */
    const detail = error instanceof LlmProviderError ? error.message : '模型调用失败';
    /* v8 ignore stop */
    console.warn('order-ai: llm failed, falling back to heuristic', detail);
    return heuristicOutcome(rawText, ['ai_rule_fallback']);
  }
}

orderAiRoutes.get(
  ROUTES.getOrderAiProvider.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const provider = await readOrderAiProvider(
      context.env,
      context.get('authToken'),
      context.get('auth').organizationId,
    );
    return respond(context, 'getOrderAiProvider', provider);
  },
);

orderAiRoutes.put(
  ROUTES.updateOrderAiProvider.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const body = await parseJson(context, updateOrderAiProviderRequestSchema);
    const provider = await saveOrderAiProvider(context.env, {
      token: context.get('authToken'),
      organizationId: context.get('auth').organizationId,
      actorId: context.get('auth').userId,
      input: body,
    });
    return respond(context, 'updateOrderAiProvider', provider);
  },
);

orderAiRoutes.post(
  ROUTES.testOrderAiProvider.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const body = await parseJson(context, updateOrderAiProviderRequestSchema);
    // 测的是「表单里这一组参数」，不是库里已存的那份：用户改完 baseUrl 就要能立刻验，
    // 否则「先保存再测试」会把一次错的配置写进库。
    const stored = body.apiKey
      ? null
      : await resolveOrderAiProvider(context.env, context.get('auth').organizationId);
    const apiKey = body.apiKey ?? stored?.apiKey ?? null;
    if (!apiKey) {
      return respond(context, 'testOrderAiProvider', {
        ok: false,
        model: body.model,
        latencyMs: 0,
        message: '还没有可用的 API Key，请先填写再测试',
      });
    }
    const result = await probeLlmConnection({
      baseUrl: body.baseUrl,
      model: body.model,
      apiKey,
    });
    return respond(context, 'testOrderAiProvider', result);
  },
);

orderAiRoutes.post(
  ROUTES.suggestOrderDraft.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_WRITE),
  async (context) => {
    const body = await parseJson(context, orderAiSuggestRequestSchema);
    const outcome = await suggestForContext(context, body.rawText);
    // 两个查询互不依赖，并发即可；任一失败都不该让整条建议消失——候选是加分项，
    // 草稿才是主产物。所以用 allSettled 并在失败时退回空候选。
    const [customers, routes] = await Promise.allSettled([
      findCustomerMatches(context, outcome.parsed.draft.customerPhone),
      findRouteMatches(context, outcome.parsed.draft.routeName),
    ]);
    return respond(context, 'suggestOrderDraft', {
      draft: outcome.parsed.draft,
      fields: fieldStatuses(outcome.parsed.draft),
      customerMatches: customers.status === 'fulfilled' ? customers.value : [],
      routeMatches: routes.status === 'fulfilled' ? routes.value : [],
      notices: outcome.parsed.notices,
      engine: outcome.engine,
      model: outcome.model,
    });
  },
);
