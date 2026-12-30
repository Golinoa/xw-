export interface OpsAiProvider {
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  apiKeyHint: null | string;
  pointsPerParse: number;
  updatedAt: null | string;
}

export interface UpdateOpsAiProviderPayload {
  enabled: boolean;
  baseUrl: string;
  model: string;
  pointsPerParse: number;
  apiKey?: string;
  clearKey?: boolean;
}

export interface OpsAiProviderTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  message: string;
}

export interface OpsAiCreditTenant {
  organizationId: string;
  organizationName: string;
  balance: number;
  costPerParse: number;
  updatedAt: null | string;
}

export interface OpsAiCreditListResponse {
  items: OpsAiCreditTenant[];
  total: number;
  page: number;
  pageSize: number;
}

export interface OpsAiCreditGrantPayload {
  points: number;
  reason: string;
}

export interface OpsAiCreditGrantResponse {
  organizationId: string;
  balance: number;
  points: number;
  ledgerId: string;
}

export type OpsAiLedgerEntryType = 'adjust' | 'consume' | 'grant' | 'refund';
export type OpsAiLedgerStatus = 'completed' | 'refunded' | 'reserved';

export interface OpsAiCreditLedgerEntry {
  id: string;
  organizationId: string;
  entryType: OpsAiLedgerEntryType;
  status: OpsAiLedgerStatus;
  points: number;
  balanceAfter: number;
  actorUserId: null | string;
  orderId: null | string;
  requestId: null | string;
  note: null | string;
  createdAt: string;
}

export interface OpsAiCreditLedgerResponse {
  items: OpsAiCreditLedgerEntry[];
  total: number;
  page: number;
  pageSize: number;
}
