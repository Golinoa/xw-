/**
 * 结算凭证的浏览器侧白名单/大小判定（R-SETTLE-02）。
 *
 * 与后端 SETTLEMENT_VOUCHER_ATTACHMENT_POLICY 同一口径：图片 + PDF、单文件 20MB。
 * 前端先拦一次是为了让用户在选文件的瞬间就知道不行，而不是等四步上传的第一步才 400。
 */

export const SETTLEMENT_VOUCHER_MAX_BYTES = 20 * 1024 * 1024;

export const SETTLEMENT_VOUCHER_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
] as const;

export type SettlementVoucherContentType = (typeof SETTLEMENT_VOUCHER_CONTENT_TYPES)[number];

export const SETTLEMENT_VOUCHER_ACCEPT = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.pdf',
  ...SETTLEMENT_VOUCHER_CONTENT_TYPES,
].join(',');

const EXTENSION_TYPE: Record<string, SettlementVoucherContentType> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  pdf: 'application/pdf',
  png: 'image/png',
  webp: 'image/webp',
};

/** 浏览器没给 mime（Windows 拖拽常见）时按扩展名兜底；认不出来回空串，交给白名单拒。 */
export function settlementVoucherContentType(file: { name: string; type: string }): string {
  const declared = file.type.trim().toLowerCase();
  if (declared) return declared;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_TYPE[extension] ?? '';
}

export type SettlementVoucherRejection = 'too_large' | 'unsupported' | null;

export function settlementVoucherRejection(file: {
  name: string;
  size: number;
  type: string;
}): SettlementVoucherRejection {
  if (file.size > SETTLEMENT_VOUCHER_MAX_BYTES) return 'too_large';
  const contentType = settlementVoucherContentType(file);
  if (!(SETTLEMENT_VOUCHER_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    return 'unsupported';
  }
  return null;
}

export function formatVoucherSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return '0 KB';
}
