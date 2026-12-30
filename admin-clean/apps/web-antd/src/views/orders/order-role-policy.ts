import type { AuthRole } from '@erp/contracts';

import { moneySchema } from '@erp/contracts';

/**
 * 新建/编辑订单页「基础应收 / 基础应付」的岗位口径。
 *
 * 客户口径（2026-12-30）：
 * - 销售（sales）：基础应收费用必填，至少一行有效应收（项目名 + 金额 > 0）；
 *   基础应付成本是计调的工作，销售端不展示、不校验、不提交。
 * - 计调 / 管理员 / operator（通用业务员）：基础应付成本可见可填，但选填；
 *   留空或行内未选供应商不得阻塞提交，未填完整的行在提交时忽略。
 * - 其余角色（finance 等）无订单写权限，不进入这两个表单；口径同上按可见处理。
 *
 * 服务端契约（`payableLineInputSchema`）仍要求每条应付行带非空 `supplierId`
 * （结算与月结筛选依赖它），所以前端只提交填写完整的应付行，而不是放宽服务端。
 */

export interface ReceivableLike {
  amount: number | undefined;
  name: string;
}

export interface PayableLike extends ReceivableLike {
  supplierId?: string | undefined;
}

function isValidAmount(value: number | undefined): boolean {
  return moneySchema.safeParse(value).success;
}

/** 当前角色是否展示「基础应付成本」区块。销售不展示。 */
export function showsOrderPayables(role: AuthRole | null | undefined): boolean {
  return role !== 'sales';
}

/** 当前角色是否必须填写至少一行有效应收。仅销售必填。 */
export function requiresOrderReceivable(role: AuthRole | null | undefined): boolean {
  return role === 'sales';
}

/** 一行应收是否有效：项目名非空且金额合法且大于 0。 */
export function isValidReceivableRow(row: ReceivableLike): boolean {
  return (
    row.name.trim().length > 0 &&
    typeof row.amount === 'number' &&
    row.amount > 0 &&
    isValidAmount(row.amount)
  );
}

/**
 * 基础应收是否满足「至少一行有效应收」。
 * 非销售不强制，直接返回 true。
 */
export function hasRequiredReceivable(
  rows: readonly ReceivableLike[],
  role: AuthRole | null | undefined,
): boolean {
  if (!requiresOrderReceivable(role)) {
    return true;
  }
  return rows.some((row) => isValidReceivableRow(row));
}

/** 一行应付是否填写完整、可以提交（服务端契约要求供应商、项目名与合法金额）。 */
export function isSubmittablePayableRow(row: PayableLike): boolean {
  return (
    row.name.trim().length > 0 &&
    Boolean(row.supplierId && row.supplierId.trim()) &&
    isValidAmount(row.amount)
  );
}

/** 一行应付是否已填写了部分内容但还不完整（用于温和提示，不阻塞提交）。 */
export function isIncompletePayableRow(row: PayableLike): boolean {
  const hasAnyInput =
    row.name.trim().length > 0 ||
    Boolean(row.supplierId) ||
    (typeof row.amount === 'number' && Number.isFinite(row.amount));
  return hasAnyInput && !isSubmittablePayableRow(row);
}

/**
 * 实际提交的应付行：
 * - 销售：一行都不提交（销售端不接触成本）；
 * - 其他角色：只提交填写完整的行，空行/未选供应商等未填完整的行忽略，不阻塞提交。
 */
export function submittablePayableRows<T extends PayableLike>(
  rows: readonly T[],
  role: AuthRole | null | undefined,
): T[] {
  if (!showsOrderPayables(role)) {
    return [];
  }
  return rows.filter((row) => isSubmittablePayableRow(row));
}
