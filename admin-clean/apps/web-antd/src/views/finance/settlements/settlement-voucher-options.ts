/**
 * 结算凭证的浏览器侧白名单/大小判定（R-SETTLE-02）。
 *
 * 结算批次与收付款申请共用同一份口径（图片 + PDF、单文件 20MB、每单 20 个），
 * 实现在 ../voucher-options.ts；这里只保留结算域用惯了的名字，避免结算页与单测大改。
 */

export {
  formatVoucherSize,
  VOUCHER_ACCEPT as SETTLEMENT_VOUCHER_ACCEPT,
  VOUCHER_CONTENT_TYPES as SETTLEMENT_VOUCHER_CONTENT_TYPES,
  VOUCHER_MAX_BYTES as SETTLEMENT_VOUCHER_MAX_BYTES,
  voucherContentType as settlementVoucherContentType,
  voucherRejection as settlementVoucherRejection,
} from '../voucher-options';

export type {
  VoucherContentType as SettlementVoucherContentType,
  VoucherRejection as SettlementVoucherRejection,
} from '../voucher-options';
