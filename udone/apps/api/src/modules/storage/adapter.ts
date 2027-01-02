import type { ApiEnvironment } from '../../middleware/auth';
import {
  createSignedDownload,
  createSignedUpload,
  deleteStorageObject,
  headStorageObject,
  TENANT_STORAGE_BUCKET,
  type StorageBucket,
} from '../ops/storage/sign';

/**
 * 租户侧对象存储适配器。
 *
 * 后端由 `STORAGE_BACKEND` 在 `ops/storage/sign.ts` 统一分派；这里只固定
 * 逻辑桶名并把四个动作绑定好，调用方（附件路由）不认后端细节。
 */
export const TENANT_ATTACHMENT_BUCKET: StorageBucket = TENANT_STORAGE_BUCKET;

export interface StorageAdapter {
  signUpload(key: string): Promise<{ uploadUrl: string; uploadExpiresAt: string }>;
  signDownload(key: string): Promise<{ url: string; expiresAt: string }>;
  headObject(key: string): Promise<{ byteSize: number; contentType: null | string } | null>;
  deleteObject(key: string): Promise<void>;
}

export function createStorageAdapter(environment: ApiEnvironment['Bindings']): StorageAdapter {
  const bucket = TENANT_ATTACHMENT_BUCKET;
  return {
    signUpload: (key) => createSignedUpload(environment, key, bucket),
    signDownload: (key) => createSignedDownload(environment, key, bucket),
    headObject: (key) => headStorageObject(environment, key, bucket),
    async deleteObject(key) {
      return deleteStorageObject(environment, key, bucket);
    },
  };
}
