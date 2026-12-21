/**
 * 产品、套餐、价格版本与功能键（catalog 域）API 客户端。
 *
 * 契约真源：`Docs/ops-api-contract.md` §5.3（端点）、§3.2（数据模型与规则）。
 *
 * 关键不变量（前端只遵守、不重算）：
 * - 价格版本**只增不改**（`ops.package_price_versions` 仅 INSERT），页面不提供
 *   「编辑历史价格」入口；改价 = 新增版本，只影响新合同 [PRD §6.3]；
 * - 套餐编辑不回写已生效合同、订阅与授权快照；
 * - `featureKey` 不可变，`valueType` 被快照引用后不可改。
 *
 * 页面只从 `#/api/ops/catalog` 引入，不直接引用子文件。
 */
export * from './endpoints';
export * from './operations';
export * from './types';
