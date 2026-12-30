import { Hono, type Context } from 'hono';
import {
  ERROR_CODES,
  OPS_ROUTES,
  opsAiCreditGrantRequestSchema,
  opsAiCreditLedgerQuerySchema,
  opsAiCreditListQuerySchema,
  updateOpsAiProviderRequestSchema,
  z,
} from '@erp/contracts';
import { parseJson, parseParams, parseQuery, respond } from '../../../lib/contract';
import { RestRequestError, createRestClient } from '../../../lib/rest-client';
import type { ApiEnvironment } from '../../../middleware/auth';
import { ApiHttpError } from '../../../middleware/error-handler';
import { requireOpsAuth } from '../../../middleware/ops-auth';
import { requireOpsPermission } from '../../../middleware/ops-permission';
import { resolvePlatformOrderAiProvider, sealApiKey, apiKeyHint } from '../../order-ai/ai-provider';
import { probeLlmConnection } from '../../order-ai/llm-suggester';

/**
 * 运营后台 AI 模型接入与租户积分（R-ORDER-AI-02）。
 *
 * 权限统一用 `settings.manage`：平台模型 key 与租户积分都是「系统级配置」，
 * 与运营设置页同一批管理员负责。写操作都落审计（RPC 内调 ops.write_audit）。
 */
export const opsAiRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

const organizationParamsSchema = z.object({ organizationId: z.uuid() });

interface RawRecord {
  [key: string]: unknown;
}

/** 调 ops schema 的 RPC，并把 PostgREST 的状态翻成稳定的 ApiHttpError。 */
async function callOpsRpc(
  context: ApiContext,
  name: string,
  body: Record<string, unknown>,
): Promise<RawRecord> {
  const client = createRestClient(context.env, context.get('opsToken'));
  try {
    const payload = await client.rest<unknown>(`rpc/${name}`, {
      method: 'POST',
      body,
      profile: 'ops',
    });
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ApiHttpError(
        503,
        ERROR_CODES.INTERNAL_ERROR,
        'The ai settings service returned an unexpected shape',
      );
    }
    return payload as RawRecord;
  } catch (cause) {
    if (cause instanceof ApiHttpError) throw cause;
    if (cause instanceof RestRequestError) {
      if (cause.status === 403) {
        throw new ApiHttpError(
          403,
          ERROR_CODES.FORBIDDEN,
          'The ai settings service refused this request',
        );
      }
      if (cause.status === 400 || cause.status === 422) {
        throw new ApiHttpError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          'The ai settings service rejected the request',
        );
      }
      if (cause.status === 404) {
        throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'The ai settings record does not exist');
      }
    }
    throw new ApiHttpError(
      503,
      ERROR_CODES.INTERNAL_ERROR,
      'The ai settings service is unavailable',
      {
        requestId: context.get('requestId'),
      },
    );
  }
}

/** 运营写端点要求 Idempotency-Key（与其它运营写操作一致）。 */
function requireIdempotencyKey(context: ApiContext): void {
  if (!context.req.header('Idempotency-Key')) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'The Idempotency-Key header is required for this endpoint',
      { field: 'Idempotency-Key' },
    );
  }
}

function rejected(reason: string, details: Record<string, unknown> = {}): ApiHttpError {
  return new ApiHttpError(
    400,
    ERROR_CODES.VALIDATION_ERROR,
    'The ai settings request was rejected',
    {
      reason,
      ...details,
    },
  );
}

opsAiRoutes.get(OPS_ROUTES.getOpsAiProvider.path, requireOpsAuth(), async (context) => {
  requireOpsPermission(context, 'settings.manage');
  const row = await callOpsRpc(context, 'get_ops_ai_provider', {});
  return respond(context, 'getOpsAiProvider', row as never);
});

opsAiRoutes.put(OPS_ROUTES.updateOpsAiProvider.path, requireOpsAuth(), async (context) => {
  requireOpsPermission(context, 'settings.manage');
  const body = await parseJson(context, updateOpsAiProviderRequestSchema);
  const sealed = body.apiKey ? await sealApiKey(body.apiKey, context.env) : null;
  const hint = body.apiKey ? apiKeyHint(body.apiKey) : null;
  const result = await callOpsRpc(context, 'set_ops_ai_provider', {
    requested_enabled: body.enabled,
    requested_base_url: body.baseUrl,
    requested_model: body.model,
    requested_points_per_parse: body.pointsPerParse,
    requested_api_key_ciphertext: sealed,
    requested_api_key_hint: hint,
    requested_clear_key: body.clearKey === true,
    requested_request_id: context.get('requestId'),
  });
  const status = result.status;
  if (typeof status === 'string') {
    switch (status) {
      case 'api_key_required':
        throw new ApiHttpError(
          400,
          ERROR_CODES.VALIDATION_ERROR,
          '启用 AI 智能填写前必须先保存 API Key',
        );
      case 'invalid_base_url':
        throw rejected('INVALID_BASE_URL', { field: 'baseUrl' });
      case 'invalid_model':
        throw rejected('INVALID_MODEL', { field: 'model' });
      case 'invalid_points':
        throw rejected('INVALID_POINTS', { field: 'pointsPerParse' });
      default:
        throw new ApiHttpError(
          503,
          ERROR_CODES.INTERNAL_ERROR,
          'The ai settings service returned an unexpected status',
        );
    }
  }
  return respond(context, 'updateOpsAiProvider', result as never);
});

opsAiRoutes.post(OPS_ROUTES.testOpsAiProvider.path, requireOpsAuth(), async (context) => {
  requireOpsPermission(context, 'settings.manage');
  const body = await parseJson(context, updateOpsAiProviderRequestSchema);
  let apiKey = body.apiKey ?? null;
  if (!apiKey) {
    try {
      const stored = await resolvePlatformOrderAiProvider(context.env);
      apiKey = stored.apiKey;
    } catch {
      apiKey = null;
    }
  }
  if (!apiKey) {
    return respond(context, 'testOpsAiProvider', {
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
  return respond(context, 'testOpsAiProvider', result);
});

opsAiRoutes.get(OPS_ROUTES.listOpsAiCredits.path, requireOpsAuth(), async (context) => {
  requireOpsPermission(context, 'settings.manage');
  const query = parseQuery(context, opsAiCreditListQuerySchema);
  const result = await callOpsRpc(context, 'list_ops_ai_credits', {
    p_keyword: query.keyword ?? null,
    p_page: query.page,
    p_page_size: query.pageSize,
  });
  return respond(context, 'listOpsAiCredits', result as never);
});

opsAiRoutes.post(OPS_ROUTES.grantOpsAiCredits.path, requireOpsAuth(), async (context) => {
  requireOpsPermission(context, 'settings.manage');
  requireIdempotencyKey(context);
  const body = await parseJson(context, opsAiCreditGrantRequestSchema);
  const { organizationId } = parseParams(context, organizationParamsSchema);
  const result = await callOpsRpc(context, 'grant_ops_ai_credits', {
    p_organization_id: organizationId,
    p_points: body.points,
    p_reason: body.reason,
    p_request_id: context.get('requestId'),
  });
  const status = result.status;
  if (status === 'ok') {
    return respond(context, 'grantOpsAiCredits', result as never);
  }
  switch (status) {
    case 'not_found':
      throw new ApiHttpError(404, ERROR_CODES.NOT_FOUND, 'The organization does not exist', {
        resource: 'organization',
        organizationId,
      });
    case 'insufficient_balance':
      throw new ApiHttpError(
        409,
        ERROR_CODES.CONFLICT,
        'The credit balance would become negative',
        {
          reason: 'INSUFFICIENT_BALANCE',
          balance: Number(result.balance ?? 0),
        },
      );
    case 'invalid_points':
      throw rejected('INVALID_POINTS', { field: 'points' });
    case 'invalid_reason':
      throw rejected('INVALID_REASON', { field: 'reason' });
    default:
      throw new ApiHttpError(
        503,
        ERROR_CODES.INTERNAL_ERROR,
        'The ai settings service returned an unexpected status',
      );
  }
});

opsAiRoutes.get(OPS_ROUTES.listOpsAiCreditLedger.path, requireOpsAuth(), async (context) => {
  requireOpsPermission(context, 'settings.manage');
  const { organizationId } = parseParams(context, organizationParamsSchema);
  const query = parseQuery(context, opsAiCreditLedgerQuerySchema);
  const result = await callOpsRpc(context, 'list_ops_ai_credit_ledger', {
    p_organization_id: organizationId,
    p_page: query.page,
    p_page_size: query.pageSize,
  });
  return respond(context, 'listOpsAiCreditLedger', result as never);
});
