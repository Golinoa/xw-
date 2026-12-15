import { z } from 'zod';

/**
 * 资金账户与余额（R-BALANCE-01）。
 *
 * 余额口径只有一个真源：数据库函数 `public.account_balances()`。
 * 这里只定义形状，绝不写任何金额计算——前端拿到什么就显示什么，
 * 「期初 + 已确认收款 − 已确认付款 + 调整」这件事只在数据库里算一遍。
 */

/**
 * 账户身份：账号 / 开户行 / 户名。
 *
 * 这三个字段是「余额页账号列恒为 -」的根因——原来的契约里没有它们，
 * 页面上那格只能渲染占位常量。长度上限与迁移里的 CHECK 约束一一对应
 * （账号 64、开户行/户名 60），免得前端放过去、数据库 400 回来变成一句
 * 「保存失败」。
 */
export const ACCOUNT_NUMBER_MAX_LENGTH = 64;
export const ACCOUNT_TEXT_MAX_LENGTH = 60;

const accountNumberField = z
  .string()
  .trim()
  .max(ACCOUNT_NUMBER_MAX_LENGTH, 'accountNumber is too long');

const accountTextField = z
  .string()
  .trim()
  .max(ACCOUNT_TEXT_MAX_LENGTH, 'account text field is too long');

export const FUND_METHODS = ['cash', 'bank', 'alipay', 'wechat', 'other'] as const;
export const fundMethodSchema = z.enum(FUND_METHODS);
export type FundMethod = z.infer<typeof fundMethodSchema>;

export const fundAccountSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  method: fundMethodSchema,
  openingBalance: z.number(),
  remark: z.string().optional(),
  accountNumber: z.string().nullable().optional(),
  bankName: z.string().nullable().optional(),
  accountName: z.string().nullable().optional(),
});
export type FundAccount = z.infer<typeof fundAccountSchema>;

export const accountBalanceSchema = z.object({
  accountId: z.string().min(1),
  /** 账户标签（例如「建设银行」），列表首列。 */
  accountName: z.string(),
  /** 账号；没填就是 null，页面显示「-」。 */
  accountNumber: accountNumberField.nullable().default(null),
  /** 开户行。 */
  bankName: accountTextField.nullable().default(null),
  /**
   * 户名（账户持有人）。
   *
   * 注意与上面的 `accountName` 区分：`accountName` 一直是「账户标签」（库表
   * `fund_accounts.name`，例如「建设银行」），全站列表首列都靠它做 key；
   * 户名是真实开户人，库里叫 `fund_accounts.account_name`。同名会撞车，
   * 所以契约里叫 `accountHolder`。
   */
  accountHolder: accountTextField.nullable().default(null),
  method: fundMethodSchema,
  openingBalance: z.number(),
  confirmedIn: z.number(),
  confirmedOut: z.number(),
  adjustments: z.number(),
  balance: z.number(),
});
export type AccountBalance = z.infer<typeof accountBalanceSchema>;

export const accountBalanceListResponseSchema = z.object({
  items: z.array(accountBalanceSchema),
});
export type AccountBalanceListResponse = z.infer<typeof accountBalanceListResponseSchema>;

/**
 * 账户身份的写入口径（创建与保存共用）。
 *
 * `undefined` = 本次不动这一项（老调用方只发 name/method/openingBalance 也照样成立）；
 * `''` = 清空（RPC 里 btrim 成 NULL）；其余按值写入。
 */
export const fundAccountIdentityInputSchema = z.object({
  accountNumber: accountNumberField.optional(),
  bankName: accountTextField.optional(),
  accountHolder: accountTextField.optional(),
});
export type FundAccountIdentityInput = z.infer<typeof fundAccountIdentityInputSchema>;

export const createFundAccountRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  method: fundMethodSchema,
  openingBalance: z.number().min(0).default(0),
  remark: z.string().trim().max(200).optional(),
  ...fundAccountIdentityInputSchema.shape,
});
export type CreateFundAccountRequest = z.infer<typeof createFundAccountRequestSchema>;

export const createFundAccountResponseSchema = z.object({
  accountId: z.string().min(1),
});
export type CreateFundAccountResponse = z.infer<typeof createFundAccountResponseSchema>;

/**
 * 余额调整 / 账户身份保存。
 *
 * 两个诉求共用同一个 RPC：
 *   · 调期初余额：`amount` 非 0，必须写 `reason`（金额有变动就得说明）；
 *   · 只改账号 / 开户行 / 户名：`amount` 可以是 0 或省略，不写调账流水。
 * 两个都没给（0 金额又不带任何身份字段）时一律拒绝——否则会出现一条空调整。
 */
export const adjustBalanceRequestSchema = z
  .object({
    accountId: z.string().min(1),
    amount: z.number().optional(),
    reason: z.string().trim().min(1).max(200).optional(),
    ...fundAccountIdentityInputSchema.shape,
  })
  .superRefine((value, context) => {
    const hasIdentity =
      value.accountNumber !== undefined ||
      value.bankName !== undefined ||
      value.accountHolder !== undefined;
    if (value.amount === undefined) {
      if (!hasIdentity) {
        context.addIssue({
          code: 'custom',
          message: 'amount or account identity is required',
          path: ['amount'],
        });
      }
      return;
    }
    if (value.amount === 0 && !hasIdentity) {
      context.addIssue({
        code: 'custom',
        message: 'amount must not be zero',
        path: ['amount'],
      });
      return;
    }
    if (value.amount !== 0 && !value.reason) {
      context.addIssue({
        code: 'custom',
        message: 'reason is required when the amount changes',
        path: ['reason'],
      });
    }
  });
export type AdjustBalanceRequest = z.infer<typeof adjustBalanceRequestSchema>;

/**
 * 调整响应：只改身份时没有调账流水，`adjustmentId` 就是 null。
 * `accountId` 一并回给前端，回读列表时不必再猜是哪一本账。
 */
export const adjustBalanceResponseSchema = z.object({
  accountId: z.string().min(1),
  adjustmentId: z.string().min(1).nullable(),
});
export type AdjustBalanceResponse = z.infer<typeof adjustBalanceResponseSchema>;
