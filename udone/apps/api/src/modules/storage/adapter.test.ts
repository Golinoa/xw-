import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnvironment } from '../../middleware/auth';

/**
 * 适配器只做一件事：把租户动作绑到固定的逻辑桶上再转派。
 *
 * 这个文件此前完全没有测试：四个方法只在下游附件路由的用例里被顺带走到，
 * 于是「传给 sign.ts 的 bucket 到底是哪个」这件事，只有人肉读代码才知道。
 * 如果哪天有人把 bucket 参数写死成合同桶，租户附件会被写进保留期不同的桶里，
 * 而所有接口依旧 200。
 */
vi.mock('../ops/storage/sign', () => ({
  TENANT_STORAGE_BUCKET: 'tenant-attachments',
  createSignedUpload: vi.fn(async () => ({
    uploadUrl: 'https://storage.test/upload',
    uploadExpiresAt: '2026-12-17T01:00:00.000Z',
  })),
  createSignedDownload: vi.fn(async () => ({
    url: 'https://storage.test/download',
    expiresAt: '2026-12-17T01:00:00.000Z',
  })),
  headStorageObject: vi.fn(async () => ({ byteSize: 42, contentType: 'image/jpeg' })),
  deleteStorageObject: vi.fn(async () => undefined),
}));

import {
  createSignedDownload,
  createSignedUpload,
  deleteStorageObject,
  headStorageObject,
} from '../ops/storage/sign';
import { TENANT_ATTACHMENT_BUCKET, createStorageAdapter } from './adapter';

const env = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable-key',
} as ApiEnvironment['Bindings'];

describe('tenant storage adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('pins the tenant bucket constant to the shared storage bucket', () => {
    expect(TENANT_ATTACHMENT_BUCKET).toBe('tenant-attachments');
  });

  it('forwards every action with the environment, the key and the tenant bucket', async () => {
    const adapter = createStorageAdapter(env);

    await expect(adapter.signUpload('c1/a1/x.pdf')).resolves.toEqual({
      uploadUrl: 'https://storage.test/upload',
      uploadExpiresAt: '2026-12-17T01:00:00.000Z',
    });
    await expect(adapter.signDownload('c1/a1/x.pdf')).resolves.toEqual({
      url: 'https://storage.test/download',
      expiresAt: '2026-12-17T01:00:00.000Z',
    });
    await expect(adapter.headObject('c1/a1/x.pdf')).resolves.toEqual({
      byteSize: 42,
      contentType: 'image/jpeg',
    });
    await expect(adapter.deleteObject('c1/a1/x.pdf')).resolves.toBeUndefined();

    expect(createSignedUpload).toHaveBeenCalledWith(env, 'c1/a1/x.pdf', 'tenant-attachments');
    expect(createSignedDownload).toHaveBeenCalledWith(env, 'c1/a1/x.pdf', 'tenant-attachments');
    expect(headStorageObject).toHaveBeenCalledWith(env, 'c1/a1/x.pdf', 'tenant-attachments');
    expect(deleteStorageObject).toHaveBeenCalledWith(env, 'c1/a1/x.pdf', 'tenant-attachments');
  });

  it('passes a missing object through as null instead of inventing a size', async () => {
    vi.mocked(headStorageObject).mockResolvedValueOnce(null);
    const adapter = createStorageAdapter(env);

    await expect(adapter.headObject('c1/a1/missing.pdf')).resolves.toBeNull();
  });
});
