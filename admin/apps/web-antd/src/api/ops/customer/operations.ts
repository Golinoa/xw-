/**
 * 客户与联系人（customer 域）API 客户端。
 *
 * 契约真源：`Docs/ops-api-contract.md` §5.2（端点）、§3.1（数据模型与状态机）、
 * §6（错误码）。字段名逐字对齐契约，**不得自行改名**；契约未定义的字段不在这里虚构。
 *
 * 本文件只做「路径 + 参数 + 类型 + 调用 request 客户端」：
 * - 不处理 UI 提示、不跳转、不做业务判断；
 * - 分页/筛选/排序一律走服务端参数（`page`/`pageSize`/`sort`/`order`），
 *   禁止全量拉取后在浏览器过滤；
 * - 开发态（`VITE_OPS_MOCK=true`）走 `./mock` 的虚构数据，并在页面上显式标注。
 *
 * 请求函数：参数 → 端点 → 类型化响应；不处理提示/跳转。
 */
import type {
  Customer,
  CustomerContact,
  CustomerContactInput,
  CustomerContactList,
  CustomerCreateInput,
  CustomerCreateResult,
  CustomerDetail,
  CustomerDuplicateCheckResult,
  CustomerListQuery,
  CustomerOverview,
  CustomerPage,
  CustomerTransitionInput,
  CustomerTransitionResult,
  CustomerUpdateInput,
} from './types';

import { CUSTOMER_ENDPOINTS, requestClient } from './endpoints';

/** 客户列表（服务端分页/筛选/排序）。 */
export async function fetchCustomers(
  query: CustomerListQuery = {},
): Promise<CustomerPage> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchCustomers } = await import('./mock');
    return mockFetchCustomers(query);
  }
  return requestClient.get<CustomerPage>(CUSTOMER_ENDPOINTS.list, {
    params: query,
  });
}

/** 新建客户。409 `CONFLICT` 表示编号/唯一约束冲突，调用方必须保留用户输入。 */
export async function createCustomer(
  body: CustomerCreateInput,
): Promise<CustomerCreateResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateCustomer } = await import('./mock');
    return mockCreateCustomer(body);
  }
  return requestClient.post<CustomerCreateResult>(
    CUSTOMER_ENDPOINTS.list,
    body,
  );
}

/** 重复提示查询（名称/统一社会信用代码），PRD §6.2「用于重复提示，不自动合并」。 */
export async function checkCustomerDuplicates(body: {
  name: string;
  unifiedSocialCreditCode?: string;
}): Promise<CustomerDuplicateCheckResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCheckCustomerDuplicates } = await import('./mock');
    return mockCheckCustomerDuplicates(body);
  }
  return requestClient.post<CustomerDuplicateCheckResult>(
    CUSTOMER_ENDPOINTS.duplicateCheck,
    body,
  );
}

/** 客户详情（含联系人、关联计数）。 */
export async function fetchCustomer(
  customerId: string,
): Promise<CustomerDetail> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchCustomer } = await import('./mock');
    return mockFetchCustomer(customerId);
  }
  return requestClient.get<CustomerDetail>(
    CUSTOMER_ENDPOINTS.detail(customerId),
  );
}

/** 编辑客户。409 `CONFLICT` 表示 `version` 与库中不一致（契约 §3.0 乐观锁）。 */
export async function updateCustomer(
  customerId: string,
  body: CustomerUpdateInput,
): Promise<{ customer: Customer }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockUpdateCustomer } = await import('./mock');
    return mockUpdateCustomer(customerId, body);
  }
  return requestClient.request<{ customer: Customer }>(
    CUSTOMER_ENDPOINTS.detail(customerId),
    { data: body, method: 'PATCH' },
  );
}

/** 状态迁移。状态只能走本端点修改，禁止用 `PATCH` 改 `status`（契约 §3.1）。 */
export async function transitionCustomer(
  customerId: string,
  body: CustomerTransitionInput,
): Promise<CustomerTransitionResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockTransitionCustomer } = await import('./mock');
    return mockTransitionCustomer(customerId, body);
  }
  return requestClient.post<CustomerTransitionResult>(
    CUSTOMER_ENDPOINTS.transition(customerId),
    body,
  );
}

/** 客户关联概览（合同/应收/订阅/授权/租户/部署/工单摘要）。 */
export async function fetchCustomerOverview(
  customerId: string,
): Promise<CustomerOverview> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchCustomerOverview } = await import('./mock');
    return mockFetchCustomerOverview(customerId);
  }
  return requestClient.get<CustomerOverview>(
    CUSTOMER_ENDPOINTS.overview(customerId),
  );
}

/** 联系人列表（联系方式按权限掩码，见 `CustomerContact`）。 */
export async function fetchCustomerContacts(
  customerId: string,
): Promise<CustomerContactList> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchCustomerContacts } = await import('./mock');
    return mockFetchCustomerContacts(customerId);
  }
  return requestClient.get<CustomerContactList>(
    CUSTOMER_ENDPOINTS.contacts(customerId),
  );
}

/** 新增联系人。主要联系人冲突由服务端自动降级旧主要联系人（契约 §5.2）。 */
export async function createCustomerContact(
  customerId: string,
  body: CustomerContactInput,
): Promise<{ contact: CustomerContact }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateCustomerContact } = await import('./mock');
    return mockCreateCustomerContact(customerId, body);
  }
  return requestClient.post<{ contact: CustomerContact }>(
    CUSTOMER_ENDPOINTS.contacts(customerId),
    body,
  );
}

/** 编辑联系人。 */
export async function updateCustomerContact(
  customerId: string,
  contactId: string,
  body: CustomerContactInput & { version: number },
): Promise<{ contact: CustomerContact }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockUpdateCustomerContact } = await import('./mock');
    return mockUpdateCustomerContact(customerId, contactId, body);
  }
  return requestClient.request<{ contact: CustomerContact }>(
    CUSTOMER_ENDPOINTS.contact(customerId, contactId),
    { data: body, method: 'PATCH' },
  );
}

/** 删除联系人。409 `STATE_CONFLICT` = 唯一主要联系人且客户未终止（契约 §5.2）。 */
export async function deleteCustomerContact(
  customerId: string,
  contactId: string,
): Promise<{ deletedContactId: string }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockDeleteCustomerContact } = await import('./mock');
    return mockDeleteCustomerContact(customerId, contactId);
  }
  return requestClient.delete<{ deletedContactId: string }>(
    CUSTOMER_ENDPOINTS.contact(customerId, contactId),
  );
}
