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
 * 请求函数：参数 → 端点 → 类型化响应；不处理提示/跳转。
 */
import type {
  ContractAttachment,
  ContractCreateInput,
  ContractCreateResult,
  ContractDetail,
  ContractEntitlementPreview,
  ContractEntity,
  ContractListQuery,
  ContractPage,
  ContractRenewalInput,
  ContractRenewalResult,
  ContractTransitionInput,
  ContractTransitionResult,
  ContractUpdateInput,
  ContractVersionList,
} from './types';

import {
  CONTRACT_ENDPOINTS,
  idempotentConfig,
  requestClient,
} from './endpoints';

export async function fetchContracts(
  query: ContractListQuery = {},
): Promise<ContractPage> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchContracts } = await import('./mock');
    return mockFetchContracts(query);
  }
  return requestClient.get<ContractPage>(CONTRACT_ENDPOINTS.list, {
    params: query,
  });
}

/** 草拟合同。409 `CONFLICT` = 合同编号冲突，调用方必须保留用户输入。 */
export async function createContract(
  body: ContractCreateInput,
): Promise<ContractCreateResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateContract } = await import('./mock');
    return mockCreateContract(body);
  }
  return requestClient.post<ContractCreateResult>(
    CONTRACT_ENDPOINTS.list,
    body,
    idempotentConfig(),
  );
}

export async function fetchContract(
  contractId: string,
): Promise<ContractDetail> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchContract } = await import('./mock');
    return mockFetchContract(contractId);
  }
  return requestClient.get<ContractDetail>(
    CONTRACT_ENDPOINTS.detail(contractId),
  );
}

/** 编辑合同头/条目（仅 `draft`/`reviewing`；否则 409 `CONTRACT_IMMUTABLE`）。 */
export async function updateContract(
  contractId: string,
  body: ContractUpdateInput,
): Promise<{ contract: ContractEntity }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockUpdateContract } = await import('./mock');
    return mockUpdateContract(contractId, body);
  }
  return requestClient.request<{ contract: ContractEntity }>(
    CONTRACT_ENDPOINTS.detail(contractId),
    { data: body, method: 'PATCH', headers: idempotentConfig().headers },
  );
}

/**
 * 状态迁移。
 *
 * `sign`/`activate`/`terminate`/`expire` 需要 `contract.approve`；
 * 终止请求应带 `confirmImpact=true`（契约 §3.3），原因由调用方在确认弹窗中收集。
 */
export async function transitionContract(
  contractId: string,
  body: ContractTransitionInput,
): Promise<ContractTransitionResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockTransitionContract } = await import('./mock');
    return mockTransitionContract(contractId, body);
  }
  return requestClient.post<ContractTransitionResult>(
    CONTRACT_ENDPOINTS.transition(contractId),
    body,
    idempotentConfig(),
  );
}

export async function fetchContractVersions(
  contractId: string,
): Promise<ContractVersionList> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchContractVersions } = await import('./mock');
    return mockFetchContractVersions(contractId);
  }
  return requestClient.get<ContractVersionList>(
    CONTRACT_ENDPOINTS.versions(contractId),
  );
}

export async function fetchContractEntitlementPreview(
  contractId: string,
): Promise<ContractEntitlementPreview> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchContractEntitlementPreview } = await import('./mock');
    return mockFetchContractEntitlementPreview(contractId);
  }
  return requestClient.get<ContractEntitlementPreview>(
    CONTRACT_ENDPOINTS.entitlementPreview(contractId),
  );
}

/** 续约：新建合同并写 `renewedFromContractId`，不改写原合同（契约 §3.3）。 */
export async function createContractRenewal(
  contractId: string,
  body: ContractRenewalInput,
): Promise<ContractRenewalResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateContractRenewal } = await import('./mock');
    return mockCreateContractRenewal(contractId, body);
  }
  return requestClient.post<ContractRenewalResult>(
    CONTRACT_ENDPOINTS.renewals(contractId),
    body,
    idempotentConfig(),
  );
}

export async function fetchContractAttachments(
  contractId: string,
): Promise<{ items: ContractAttachment[] }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchContractAttachments } = await import('./mock');
    return mockFetchContractAttachments(contractId);
  }
  return requestClient.get<{ items: ContractAttachment[] }>(
    CONTRACT_ENDPOINTS.attachments(contractId),
  );
}

/**
 * 申请附件上传（两段式：先签发 ≤5 分钟上传 URL，再 `complete`）。
 *
 * 首期页面只读取附件列表；上传入口在存储契约（契约 §11 U-13）落地前不开放，
 * 这里保留请求函数供后续接入，避免页面自行拼 URL。
 */
export async function createContractAttachment(
  contractId: string,
  body: { byteSize: number; contentType: string; fileName: string },
): Promise<{
  attachment: ContractAttachment;
  uploadExpiresAt: string;
  uploadUrl: string;
}> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateContractAttachment } = await import('./mock');
    return mockCreateContractAttachment(contractId, body);
  }
  return requestClient.post<{
    attachment: ContractAttachment;
    uploadExpiresAt: string;
    uploadUrl: string;
  }>(CONTRACT_ENDPOINTS.attachments(contractId), body, idempotentConfig());
}

/** 附件下载地址（≤5 分钟签名 URL，禁止在前端缓存）。 */
export async function fetchContractAttachmentAccess(
  attachmentId: string,
): Promise<{ expiresAt: string; url: string }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchContractAttachmentAccess } = await import('./mock');
    return mockFetchContractAttachmentAccess(attachmentId);
  }
  return requestClient.get<{ expiresAt: string; url: string }>(
    CONTRACT_ENDPOINTS.attachmentAccess(attachmentId),
  );
}
