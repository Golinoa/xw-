/**
 * 合同附件的客户端约束。
 *
 * 目标站口径：图片 / PDF / Word，单文件 ≤ 20MB。服务端 create_tenant_attachment
 * 还有 25MB 的硬上限与同样的白名单，这里先挡一次是为了让用户在选文件的瞬间就知道
 * 哪张传不上去，而不是等订单建完再收到一句后端报错。
 */
export const CONTRACT_MAX_BYTES = 20 * 1024 * 1024;

export const CONTRACT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;

export type ContractContentType = (typeof CONTRACT_CONTENT_TYPES)[number];

export const CONTRACT_ACCEPT = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.pdf',
  '.doc',
  '.docx',
  ...CONTRACT_CONTENT_TYPES,
].join(',');

const EXTENSION_CONTENT_TYPES: Record<string, ContractContentType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/**
 * 浏览器的 `file.type` 只按系统注册表猜，拖拽或 Word 未注册时会给出空串，
 * 所以拿不到可靠 MIME 时按扩展名兜底；两边都认不出来才算不支持。
 */
export function contractContentType(file: { name: string; type: string }): ContractContentType | null {
  const fromBrowser = CONTRACT_CONTENT_TYPES.find((item) => item === file.type.trim().toLowerCase());
  if (fromBrowser) return fromBrowser;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_CONTENT_TYPES[extension] ?? null;
}

export type ContractFileRejection = 'too_large' | 'unsupported';

/** 返回拒绝原因；`null` 表示可以上传。 */
export function contractFileRejection(file: {
  name: string;
  size: number;
  type: string;
}): ContractFileRejection | null {
  if (contractContentType(file) === null) return 'unsupported';
  if (file.size <= 0 || file.size > CONTRACT_MAX_BYTES) return 'too_large';
  return null;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
