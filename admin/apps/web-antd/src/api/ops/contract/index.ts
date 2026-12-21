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
 * 页面只从 `#/api/ops/contract` 引入，不直接引用子文件。
 */
export * from './endpoints';
export * from './operations';
export * from './types';
