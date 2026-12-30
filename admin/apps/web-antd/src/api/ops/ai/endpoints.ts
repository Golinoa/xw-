import type { RequestClientConfig } from '@vben/request';

import { getOpsEnv } from '#/api/adapter/env';
import { createRequestId } from '#/api/adapter/request-id';

const OPS_API_PREFIX = getOpsEnv().opsApiPrefix;

/** AI 模型接入与租户积分端点（契约 OPS_ROUTES 的 ai 组）。 */
export const OPS_AI_ENDPOINTS = {
  provider: `${OPS_API_PREFIX}/ai-provider`,
  providerTest: `${OPS_API_PREFIX}/ai-provider/test`,
  credits: `${OPS_API_PREFIX}/ai-credits`,
  grant: (organizationId: string) =>
    `${OPS_API_PREFIX}/ai-credits/${encodeURIComponent(organizationId)}/grant`,
  ledger: (organizationId: string) =>
    `${OPS_API_PREFIX}/ai-credits/${encodeURIComponent(organizationId)}/ledger`,
} as const;

export function createAiIdempotencyKey(): string {
  return createRequestId();
}

export function aiWriteConfig(idempotencyKey: string): RequestClientConfig {
  return { headers: { 'Idempotency-Key': idempotencyKey } };
}
