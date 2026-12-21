/**
 * 合同、条目、版本、附件与续约（contract 域）API 客户端。
 *
 * 契约真源：`Docs/ops-api-contract.md` §5.4（端点）、§3.3（数据模型与状态机）、§2.5（幂等）。
 *
 * 约束：
 * - 合同金额由条目复算，请求体**不提交**合计字段（契约 §2.2、§3.3）；
 * - `active`/`expired`/`terminated` 禁止 `PATCH`，只能走变更单（契约 §3.3 核心规则）；
 * - 状态只能经 `/transition` 修改；`sign`/`activate`/`terminate`/`expire` 属高风险动作
 *   `contract.approve`，写请求必须带 `Idempotency-Key`（契约 §2.5 必填范围）。
 *
 * 端点清单：路径只从这里取。
 */
import { getOpsEnv } from '#/api/adapter/env';

const OPS_API_PREFIX = getOpsEnv().opsApiPrefix;

export const CONTRACT_ENDPOINTS = {
  list: `${OPS_API_PREFIX}/contracts`,
  detail: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}`,
  transition: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/transition`,
  versions: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/versions`,
  amendments: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/amendments`,
  amendmentTransition: (contractId: string, amendmentId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/amendments/${encodeURIComponent(amendmentId)}/transition`,
  renewals: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/renewals`,
  entitlementPreview: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/entitlement-preview`,
  attachments: (contractId: string) =>
    `${OPS_API_PREFIX}/contracts/${encodeURIComponent(contractId)}/attachments`,
  attachmentComplete: (attachmentId: string) =>
    `${OPS_API_PREFIX}/contract-attachments/${encodeURIComponent(attachmentId)}/complete`,
  attachmentAccess: (attachmentId: string) =>
    `${OPS_API_PREFIX}/contract-attachments/${encodeURIComponent(attachmentId)}/access`,
} as const;

/**
 * 幂等键（契约 §2.5）。
 *
 * 一次用户动作生成一个键；适配层内部重试复用同一请求配置，因此键不变。
 * 生产环境走 `crypto.randomUUID`（需要安全上下文），非安全上下文退化为
 * 随机串（仍满足 8–128 位 `[A-Za-z0-9_-]`）。
 */
export function createIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  const random = Math.random().toString(36).slice(2, 12);
  return `ops-${Date.now().toString(36)}-${random}`;
}

export function idempotentConfig(): { headers: Record<string, string> } {
  return { headers: { 'Idempotency-Key': createIdempotencyKey() } };
}

export { requestClient } from '#/api/request';
