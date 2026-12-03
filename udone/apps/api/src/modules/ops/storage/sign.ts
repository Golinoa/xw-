import type { ApiEnvironment } from '../../../middleware/auth';
import { qiniuBackend } from './qiniu';
import { supabaseBackend } from './supabase';
import {
  STORAGE_BUCKETS,
  StorageSignError,
  TENANT_STORAGE_BUCKET,
  type StorageBackend,
  type StorageBackendName,
  type StorageBindings,
  type StorageBucket,
} from './types';

/**
 * 存储后端的唯一分派点。
 *
 * 三方调用（租户附件 / 运营合同 / 运营导出）只调本文件导出的那几个函数，
 * 不认后端。后端由 `STORAGE_BACKEND` 在部署期选定：
 * - 未配 / `supabase`：既有行为，零变化；
 * - `qiniu`：走七牛 AK/SK 签名与私有空间 URL。
 *
 * CHECKLIST 切换前：建好对应物理桶、配齐凭据与域名、确认逻辑桶映射完整。
 * 少一项就显式报错，不静默回落——静默回落会让「以为传到七牛、其实传到 Supabase」
 * 这种事在几个月后才发现。
 */

export {
  DEFAULT_STORAGE_BASE,
  encodeStorageKey,
  SIGNED_URL_TTL_SECONDS,
  STORAGE_BUCKETS,
  StorageSignError,
  TENANT_STORAGE_BUCKET,
} from './types';
export type { SignedUrl, SignedUpload, StorageBackend, StorageBucket } from './types';
export { joinStorageUrl, storageBaseOf } from './supabase';

/** 按环境变量选后端。未知值直接抛，不猜、不回落。 */
export function selectBackend(environment: StorageBindings): StorageBackend {
  const configured = environment.STORAGE_BACKEND ?? 'supabase';
  if (configured === 'supabase') return supabaseBackend;
  if (configured === 'qiniu') return qiniuBackend;
  throw new StorageSignError(
    `unknown STORAGE_BACKEND "${configured}" (expected supabase or qiniu)`,
    { bucket: TENANT_STORAGE_BUCKET, key: '<config>' },
  );
}

export const STORAGE_BACKEND_NAMES: readonly StorageBackendName[] = ['qiniu', 'supabase'];

const asBindings = (environment: ApiEnvironment['Bindings']): StorageBindings => environment;

export async function createSignedUpload(
  environment: ApiEnvironment['Bindings'],
  key: string,
  bucket: StorageBucket = STORAGE_BUCKETS.contracts,
) {
  return selectBackend(asBindings(environment)).signUpload(asBindings(environment), key, bucket);
}

export async function createSignedDownload(
  environment: ApiEnvironment['Bindings'],
  key: string,
  bucket: StorageBucket = STORAGE_BUCKETS.contracts,
) {
  return selectBackend(asBindings(environment)).signDownload(asBindings(environment), key, bucket);
}

export async function headStorageObject(
  environment: ApiEnvironment['Bindings'],
  key: string,
  bucket: StorageBucket = STORAGE_BUCKETS.contracts,
) {
  return selectBackend(asBindings(environment)).headObject(asBindings(environment), key, bucket);
}

/** 删除统一走后端实现。租户附件此前在 adapter 里私藏了一份 Supabase 删除逻辑。 */
export async function deleteStorageObject(
  environment: ApiEnvironment['Bindings'],
  key: string,
  bucket: StorageBucket,
) {
  return selectBackend(asBindings(environment)).deleteObject(asBindings(environment), key, bucket);
}

export async function putStorageObject(
  environment: ApiEnvironment['Bindings'],
  uploadUrl: string,
  body: string | ArrayBuffer,
  contentType: string,
  detail: { bucket: StorageBucket; key: string; uploadFields?: Record<string, string> },
) {
  return selectBackend(asBindings(environment)).putObject(uploadUrl, body, contentType, detail);
}
