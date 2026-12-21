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
 * 端点清单：路径只从这里取。
 */
import { getOpsEnv } from '#/api/adapter/env';

const OPS_API_PREFIX = getOpsEnv().opsApiPrefix;

export const CUSTOMER_ENDPOINTS = {
  list: `${OPS_API_PREFIX}/customers`,
  duplicateCheck: `${OPS_API_PREFIX}/customers/duplicate-check`,
  detail: (customerId: string) =>
    `${OPS_API_PREFIX}/customers/${encodeURIComponent(customerId)}`,
  transition: (customerId: string) =>
    `${OPS_API_PREFIX}/customers/${encodeURIComponent(customerId)}/transition`,
  overview: (customerId: string) =>
    `${OPS_API_PREFIX}/customers/${encodeURIComponent(customerId)}/overview`,
  contacts: (customerId: string) =>
    `${OPS_API_PREFIX}/customers/${encodeURIComponent(customerId)}/contacts`,
  contact: (customerId: string, contactId: string) =>
    `${OPS_API_PREFIX}/customers/${encodeURIComponent(customerId)}/contacts/${encodeURIComponent(contactId)}`,
} as const;

export { requestClient } from '#/api/request';
