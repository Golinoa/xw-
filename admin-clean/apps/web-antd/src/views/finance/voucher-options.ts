/**
 * 收付款凭证的浏览器侧白名单/大小判定。
 *
 * 与后端 FINANCE_VOUCHER_ATTACHMENT_POLICY / SETTLEMENT_VOUCHER_ATTACHMENT_POLICY 同一口径：
 * 图片 + PDF、单文件 20MB、每单 20 个。前端先拦一次是为了让用户在选文件的瞬间就知道不行，
 * 而不是等四步上传的第一步才 400。
 */

export const VOUCHER_MAX_BYTES = 20 * 1024 * 1024;

export const VOUCHER_MAX_PER_ENTITY = 20;

export const VOUCHER_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
] as const;

export type VoucherContentType = (typeof VOUCHER_CONTENT_TYPES)[number];

export const VOUCHER_ACCEPT = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.pdf',
  ...VOUCHER_CONTENT_TYPES,
].join(',');

const EXTENSION_TYPE: Record<string, VoucherContentType> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  pdf: 'application/pdf',
  png: 'image/png',
  webp: 'image/webp',
};

/** 浏览器没给 mime（Windows 拖拽常见）时按扩展名兜底；认不出来回空串，交给白名单拒。 */
export function voucherContentType(file: { name: string; type: string }): string {
  const declared = file.type.trim().toLowerCase();
  if (declared) return declared;
  /* v8 ignore next 1 -- file.name 是 string，split('.') 至少返回一个元素，pop() 不可能为 undefined；`?? ''` 的右分支语言层面不可达 */
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_TYPE[extension] ?? '';
}

const IMAGE_EXTENSIONS = new Set(['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'webp']);

/**
 * 凭证能否直接用浏览器预览。
 * 已选凭证还在本地，只有图片能靠 URL.createObjectURL 出缩略图；PDF 等仍按文件行展示。
 * mime 优先，浏览器没给 mime 时按扩展名兜底（与 voucherContentType 同一口径）。
 */
export function isImageVoucher(file: { name: string; type: string }): boolean {
  const declared = file.type.trim().toLowerCase();
  if (declared) return declared.startsWith('image/');
  const dot = file.name.lastIndexOf('.');
  if (dot === -1) return false;
  return IMAGE_EXTENSIONS.has(file.name.slice(dot + 1).toLowerCase());
}

export type VoucherRejection = 'too_large' | 'unsupported' | null;

export function voucherRejection(file: {
  name: string;
  size: number;
  type: string;
}): VoucherRejection {
  if (file.size > VOUCHER_MAX_BYTES) return 'too_large';
  const contentType = voucherContentType(file);
  if (!(VOUCHER_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    return 'unsupported';
  }
  return null;
}

export function formatVoucherSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return '0 KB';
}
