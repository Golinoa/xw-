/**
 * 存储后端的公共契约。
 *
 * 三方调用（租户附件 / 运营合同 / 运营导出）只认这一组函数与 `StorageBucket`，
 * 不认具体后端。后端由 `STORAGE_BACKEND` 环境变量在 `selectBackend()` 里选。
 *
 * 设计边界：这里只抽象「签名 URL + 存在性 + 删除 + 上传」四件事。
 * 不做多桶动态路由、不做后端热切换——配置是部署期决定的，不是每次请求决定的。
 */

/** 与 Supabase CLI 默认端口一致；仅在没有配置公开基址时兜底。 */
export const DEFAULT_STORAGE_BASE = 'http://127.0.0.1:54321';

/** §8：上传与下载链接都 ≤5 分钟。 */
export const SIGNED_URL_TTL_SECONDS = 300;

/** 逻辑桶名。后端实现负责把它映射到自己的物理桶。 */
export const STORAGE_BUCKETS = {
  contracts: 'ops-contracts',
  exports: 'ops-exports',
} as const;

export const TENANT_STORAGE_BUCKET = 'tenant-files';

export type StorageBucket =
  (typeof STORAGE_BUCKETS)[keyof typeof STORAGE_BUCKETS] | typeof TENANT_STORAGE_BUCKET;

export type StorageBackendName = 'qiniu' | 'supabase';

export interface StorageBindings {
  /** 存储网关基址。线上通常留空，由平台自己的 `SUPABASE_URL` 兜底。 */
  OPS_STORAGE_PUBLIC_URL?: string;
  /** 平台 Supabase 地址。存储走它自己的 /storage/v1，所以基址缺省就取这里。 */
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** 选后端。缺省 = supabase，保持既有部署与测试零变化。 */
  STORAGE_BACKEND?: string;
  /** 七牛 AK/SK。只在 STORAGE_BACKEND=qiniu 时要求。 */
  QINIU_ACCESS_KEY?: string;
  QINIU_SECRET_KEY?: string;
  /**
   * 逻辑桶 → 七牛空间（JSON 字符串）。例：
   * {"tenant-files":"udone-files","ops-contracts":"udone-contracts","ops-exports":"udone-exports"}
   * 每个逻辑桶必须有一项；缺项直接报错，不猜名字——猜错会把合同写进附件桶。
   */
  QINIU_BUCKET_MAP?: string;
  /** 七牛私有空间下载域名，带协议头，不带尾斜杠。例：https://files.example.com */
  QINIU_DOWNLOAD_BASE?: string;
  /** 七牛上传域名。缺省 https://up.qiniup.com。 */
  QINIU_UPLOAD_BASE?: string;
}

export interface SignedUrl {
  /** 可直接交给前端的绝对地址。 */
  url: string;
  expiresAt: string;
}

export interface SignedUpload {
  /** 可直接交给前端的上传地址。字段名沿用契约 §5.2。 */
  uploadUrl: string;
  uploadExpiresAt: string;
  /** 上传方法。Supabase 是 PUT；七牛直传是 POST + form-data。 */
  uploadMethod?: 'POST' | 'PUT';
  /** 七牛 form-data 需要的字段（token/key）。Supabase 不返回，前端走原 PUT 路径。 */
  uploadFields?: Record<string, string>;
}

/** 存储不可用。路由层统一翻成 503，而不是返回一个点不开的链接。 */
export class StorageSignError extends Error {
  constructor(
    message: string,
    readonly detail: { status?: number; bucket: string; key: string },
  ) {
    super(message);
    this.name = 'StorageSignError';
  }
}

export interface StorageBackend {
  readonly name: StorageBackendName;
  signUpload(
    environment: StorageBindings,
    key: string,
    bucket: StorageBucket,
  ): Promise<SignedUpload>;
  signDownload(
    environment: StorageBindings,
    key: string,
    bucket: StorageBucket,
  ): Promise<SignedUrl>;
  /**
   * 对象存在性与元数据。
   *
   * `contentType` 来自存储侧真实响应（Supabase 的 Content-Type 头、七牛的 mimeType），
   * 不是上传方自报——附件完成接口要用它和入库值对账，防客户端自报绕过白名单。
   * 存储不返回时给 null，绝不编造。
   */
  headObject(
    environment: StorageBindings,
    key: string,
    bucket: StorageBucket,
  ): Promise<{ byteSize: number; contentType: null | string } | null>;
  deleteObject(environment: StorageBindings, key: string, bucket: StorageBucket): Promise<void>;
  putObject(
    uploadUrl: string,
    body: string | ArrayBuffer,
    contentType: string,
    detail: { bucket: StorageBucket; key: string; uploadFields?: Record<string, string> },
  ): Promise<void>;
}

/**
 * 路径里的每一段单独编码。
 *
 * 最后一段是用户给的文件名（中文、空格、`#` 都可能有）。整段不编码，`#` 会把
 * URL 截断成「对象不存在」；整条 `encodeURIComponent` 又把 `/` 也编码掉，层级没了。
 */
export function encodeStorageKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}
