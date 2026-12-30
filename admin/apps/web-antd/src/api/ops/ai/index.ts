import type {
  OpsAiCreditGrantPayload,
  OpsAiCreditGrantResponse,
  OpsAiCreditLedgerResponse,
  OpsAiCreditListResponse,
  OpsAiProvider,
  OpsAiProviderTestResult,
  UpdateOpsAiProviderPayload,
} from './types';

import { requestClient } from '#/api/request';

import { OPS_AI_ENDPOINTS, aiWriteConfig } from './endpoints';

export * from './endpoints';
export * from './types';

export async function fetchOpsAiProvider(): Promise<OpsAiProvider> {
  return requestClient.get<OpsAiProvider>(OPS_AI_ENDPOINTS.provider);
}

export async function updateOpsAiProvider(
  payload: UpdateOpsAiProviderPayload,
): Promise<OpsAiProvider> {
  return requestClient.put<OpsAiProvider>(OPS_AI_ENDPOINTS.provider, payload);
}

export async function testOpsAiProvider(
  payload: UpdateOpsAiProviderPayload,
): Promise<OpsAiProviderTestResult> {
  return requestClient.post<OpsAiProviderTestResult>(
    OPS_AI_ENDPOINTS.providerTest,
    payload,
  );
}

export async function fetchOpsAiCredits(query: {
  keyword?: string;
  page?: number;
  pageSize?: number;
}): Promise<OpsAiCreditListResponse> {
  const params: Record<string, number | string> = {};
  if (query.keyword) params.keyword = query.keyword;
  if (query.page) params.page = query.page;
  if (query.pageSize) params.pageSize = query.pageSize;
  return requestClient.get<OpsAiCreditListResponse>(OPS_AI_ENDPOINTS.credits, {
    params,
  });
}

export async function grantOpsAiCredits(
  organizationId: string,
  payload: OpsAiCreditGrantPayload,
  idempotencyKey: string,
): Promise<OpsAiCreditGrantResponse> {
  return requestClient.post<OpsAiCreditGrantResponse>(
    OPS_AI_ENDPOINTS.grant(organizationId),
    payload,
    aiWriteConfig(idempotencyKey),
  );
}

export async function fetchOpsAiCreditLedger(
  organizationId: string,
  query: { page?: number; pageSize?: number } = {},
): Promise<OpsAiCreditLedgerResponse> {
  const params: Record<string, number> = {};
  if (query.page) params.page = query.page;
  if (query.pageSize) params.pageSize = query.pageSize;
  return requestClient.get<OpsAiCreditLedgerResponse>(
    OPS_AI_ENDPOINTS.ledger(organizationId),
    { params },
  );
}
