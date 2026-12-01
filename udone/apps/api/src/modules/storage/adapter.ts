import type { ApiEnvironment } from '../../middleware/auth';
import {
  createSignedDownload,
  createSignedUpload,
  headStorageObject,
  StorageSignError,
  TENANT_STORAGE_BUCKET,
  type StorageBucket,
} from '../ops/storage/sign';

/**
 * 租户侧对象存储的唯一替换点。
 *
 * 现在走 Supabase Storage；将来换七牛云时只换这个文件的实现，
 * 调用方（附件路由）不认 bucket 名以外的细节。
 * 不在这里做「多后端配置」——那是过度设计，当前只有一个后端。
 */
export const TENANT_ATTACHMENT_BUCKET: StorageBucket = TENANT_STORAGE_BUCKET;

export interface StorageAdapter {
  signUpload(key: string): Promise<{ uploadUrl: string; uploadExpiresAt: string }>;
  signDownload(key: string): Promise<{ url: string; expiresAt: string }>;
  headObject(key: string): Promise<{ byteSize: number } | null>;
  deleteObject(key: string): Promise<void>;
}

export function createStorageAdapter(environment: ApiEnvironment['Bindings']): StorageAdapter {
  const bucket = TENANT_ATTACHMENT_BUCKET;
  return {
    signUpload: (key) => createSignedUpload(environment, key, bucket),
    signDownload: (key) => createSignedDownload(environment, key, bucket),
    headObject: (key) => headStorageObject(environment, key, bucket),
    async deleteObject(key) {
      // 签名工具只暴露签发与 HEAD；删除直接与存储 REST 对话，
      // 凭据同样只在服务端使用，绝不把 service_role 交给浏览器。
      const base = (environment.OPS_STORAGE_PUBLIC_URL ?? 'http://127.0.0.1:54321').replace(
        /\/+$/,
        '',
      );
      const serviceKey = environment.SUPABASE_SERVICE_ROLE_KEY;
      if (typeof serviceKey !== 'string' || serviceKey === '') {
        throw new StorageSignError('storage credentials are not configured', { bucket, key });
      }
      const encoded = key.split('/').map(encodeURIComponent).join('/');
      const response = await fetch(`${base}/storage/v1/object/${bucket}/${encoded}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
      });
      if (!response.ok && response.status !== 404) {
        throw new StorageSignError(`storage answered ${response.status}`, {
          status: response.status,
          bucket,
          key,
        });
      }
    },
  };
}
