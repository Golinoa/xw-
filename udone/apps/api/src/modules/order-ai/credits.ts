import { ERROR_CODES } from '@erp/contracts';
import { createRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';

/**
 * 租户 AI 积分（R-ORDER-AI-02）。
 *
 * 解析路径采用「预扣 → 模型调用 → 结算/退回」两阶段：
 * 1. 调模型前先 reserve：余额不足直接抛 `AI_CREDITS_INSUFFICIENT`（带剩余/需要），
 *    绝不调用模型——否则用户没积分也能蹭到模型；
 * 2. 模型成功 settle(true)，流水从 reserved 变 completed；
 * 3. 模型失败 settle(false)，预扣分数退回并写一条 refund 流水；
 * 4. settle 自身失败不能把已成功的结果丢掉：记日志，交给流水状态（reserved）事后对账。
 */

export type ReserveOutcome =
  | { status: 'insufficient'; remaining: number; required: number }
  | { status: 'reserved'; ledgerId: string; cost: number; balance: number };

export interface OrderAiCreditBalanceView {
  balance: number;
  costPerParse: number;
}

export interface SettleOutcome {
  status: 'completed' | 'not_found' | 'refunded';
  balance: number;
  cost?: number;
  refunded?: number;
}

interface RawRecord {
  [key: string]: unknown;
}

function firstRow<T>(value: T | T[] | null): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export async function getOrderAiCredit(
  environment: ApiEnvironment['Bindings'],
  token: string,
): Promise<OrderAiCreditBalanceView> {
  const row = await createRestClient(environment, token).rest<RawRecord | RawRecord[] | null>(
    'rpc/get_order_ai_credit',
    { method: 'POST' },
  );
  const value = firstRow(row);
  if (!value) {
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'ai credit balance is unavailable');
  }
  return {
    balance: Number(value.balance ?? 0),
    costPerParse: Number(value.costPerParse ?? 10),
  };
}

export async function reserveOrderAiCredit(
  environment: ApiEnvironment['Bindings'],
  token: string,
  params: { requestId: string; orderId?: string | null; actorId: string },
): Promise<ReserveOutcome> {
  const row = await createRestClient(environment, token).rest<RawRecord | RawRecord[] | null>(
    'rpc/reserve_order_ai_credit',
    {
      method: 'POST',
      body: {
        requested_request_id: params.requestId,
        requested_order_id: params.orderId ?? null,
        requested_actor: params.actorId,
      },
    },
  );
  const value = firstRow(row);
  if (!value) {
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'ai credit reserve failed');
  }
  if (value.status === 'insufficient') {
    return {
      status: 'insufficient',
      remaining: Number(value.remaining ?? 0),
      required: Number(value.required ?? 0),
    };
  }
  return {
    status: 'reserved',
    ledgerId: String(value.ledgerId ?? ''),
    cost: Number(value.cost ?? 0),
    balance: Number(value.balance ?? 0),
  };
}

export async function settleOrderAiCredit(
  environment: ApiEnvironment['Bindings'],
  token: string,
  params: { ledgerId: string; success: boolean; actorId: string },
): Promise<SettleOutcome> {
  const row = await createRestClient(environment, token).rest<RawRecord | RawRecord[] | null>(
    'rpc/settle_order_ai_credit',
    {
      method: 'POST',
      body: {
        requested_ledger_id: params.ledgerId,
        requested_success: params.success,
        requested_actor: params.actorId,
      },
    },
  );
  const value = firstRow(row);
  if (!value) {
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'ai credit settle failed');
  }
  const status = value.status;
  if (status !== 'completed' && status !== 'refunded' && status !== 'not_found') {
    throw new ApiHttpError(
      500,
      ERROR_CODES.INTERNAL_ERROR,
      'ai credit settle returned unknown status',
    );
  }
  return {
    status,
    balance: Number(value.balance ?? 0),
    ...(value.cost === undefined ? {} : { cost: Number(value.cost) }),
    ...(value.refunded === undefined ? {} : { refunded: Number(value.refunded) }),
  };
}

/** 余额不足时错误响应固定带这两个字段，前端据此显示「剩余 X，需要 Y」。 */
export function insufficientCreditsError(remaining: number, required: number): ApiHttpError {
  return new ApiHttpError(
    402,
    ERROR_CODES.AI_CREDITS_INSUFFICIENT,
    `AI 积分不足：剩余 ${remaining}，需要 ${required}`,
    { remaining, required },
  );
}
