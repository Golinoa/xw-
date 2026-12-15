import type { AccountBalance, AccountBalanceListResponse } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

/**
 * 账户身份字段（账号 / 开户行 / 户名）。
 *
 * 三者在库里都可空，RPC 也允许这三列缺失（迁移没上线时老函数不会返回它们）。
 * 所以这里统一走 `textOrNull`：缺列、null、空串一律收敛成 null，
 * 让契约层「nullable」是真的 nullable，而不是 undefined 溜到 JSON 里被丢掉。
 */
export type AccountIdentityInput = {
  accountNumber?: string;
  bankName?: string;
  accountHolder?: string;
};

type BalanceRow = {
  account_id: string;
  account_name: string;
  // 下面三列由 20261216100002_account_identity_fields.sql 引入；老库没有时同样成立。
  account_number?: string | null;
  bank_name?: string | null;
  holder_name?: string | null;
  method: AccountBalance['method'];
  opening_balance: number;
  confirmed_in: number;
  confirmed_out: number;
  adjustments: number;
  balance: number;
};

type AccountResult = { result_account_id: string | null; error_code: string | null };
type AdjustmentResult = { result_adjustment_id: string | null; error_code: string | null };

/** 空串 / undefined / null 统一成 null；有值则原样（不 trim，trim 由数据库做）。 */
function textOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value === '' ? null : value;
}

/** 写请求体：没传的字段发 null（= 不改这一项），不发明文空串（= 清空）。 */
function identityBody(input: AccountIdentityInput) {
  return {
    requested_account_number: input.accountNumber ?? null,
    requested_bank_name: input.bankName ?? null,
    requested_account_name: input.accountHolder ?? null,
  };
}

export interface BalanceRepository {
  list(organizationId: string): Promise<AccountBalanceListResponse>;
  createAccount(
    organizationId: string,
    input: {
      name: string;
      method: string;
      openingBalance: number;
      remark?: string;
    } & AccountIdentityInput,
  ): Promise<{ accountId?: string; error?: string }>;
  adjust(
    organizationId: string,
    input: {
      accountId: string;
      amount?: number;
      reason?: string;
    } & AccountIdentityInput,
  ): Promise<{ accountId?: string; adjustmentId?: string | null; error?: string }>;
}

export function balanceRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): BalanceRepository {
  const client = createRestClient(environment, token);

  return {
    async list(organizationId) {
      // 余额是数据库函数实时算的，这里一行金额运算都不能有。
      const rows = await client.rest<BalanceRow[]>('rpc/account_balances', {
        method: 'POST',
        organizationId,
      });
      return {
        items: rows.map((row) => ({
          accountId: row.account_id,
          accountName: row.account_name,
          accountNumber: textOrNull(row.account_number),
          bankName: textOrNull(row.bank_name),
          accountHolder: textOrNull(row.holder_name),
          method: row.method,
          openingBalance: row.opening_balance,
          confirmedIn: row.confirmed_in,
          confirmedOut: row.confirmed_out,
          adjustments: row.adjustments,
          balance: row.balance,
        })),
      };
    },

    async createAccount(organizationId, input) {
      const rows = await client.rest<AccountResult[]>('rpc/create_fund_account', {
        method: 'POST',
        organizationId,
        body: {
          requested_name: input.name,
          requested_method: input.method,
          requested_opening_balance: input.openingBalance,
          requested_remark: input.remark ?? null,
          ...identityBody(input),
        },
      });
      const row = rows[0];
      if (row?.error_code) return { error: row.error_code };
      if (!row?.result_account_id) return { error: 'INVALID_ACCOUNT' };
      return { accountId: row.result_account_id };
    },

    async adjust(organizationId, input) {
      const rows = await client.rest<AdjustmentResult[]>('rpc/adjust_account_balance', {
        method: 'POST',
        organizationId,
        body: {
          requested_account_id: input.accountId,
          // 只改账号身份时金额是 null：库里据此不写调账流水。
          requested_amount: input.amount ?? null,
          requested_reason: input.reason ?? null,
          ...identityBody(input),
        },
      });
      const row = rows[0];
      if (row?.error_code) return { error: row.error_code };
      // 没有流水号也可能是成功（纯身份保存），所以只把流水号当可选值带回。
      return { accountId: input.accountId, adjustmentId: row?.result_adjustment_id ?? null };
    },
  };
}
