import { describe, expect, it, vi } from 'vitest';

import { qiniuBackend, qiniuBase64Url, qiniuHmacSha1Base64Url } from './qiniu';
import { StorageSignError, type StorageBindings } from './types';

const AK = 'test-ak';
const SK = 'test-sk';

const env = (overrides: Record<string, string | undefined> = {}) =>
  ({
    STORAGE_BACKEND: 'qiniu',
    QINIU_ACCESS_KEY: AK,
    QINIU_SECRET_KEY: SK,
    QINIU_BUCKET_MAP: JSON.stringify({
      'ops-contracts': 'udone-contracts',
      'ops-exports': 'udone-exports',
      'tenant-files': 'udone-files',
    }),
    QINIU_DOWNLOAD_BASE: 'https://files.example.com',
    ...overrides,
  }) as unknown as StorageBindings;

describe('qiniu signing primitives', () => {
  it('uses URL-safe base64 without padding', () => {
    // 标准 base64 会产生 `+` `/` `=`，七牛的签名比对会把它们判成不同的串。
    expect(qiniuBase64Url('?>)')).toBe('Pz4p');
    expect(qiniuBase64Url('abc')).not.toContain('=');
  });

  it('produces a reproducible HMAC-SHA1 signature', async () => {
    const first = await qiniuHmacSha1Base64Url(SK, '/k?e=1');
    const second = await qiniuHmacSha1Base64Url(SK, '/k?e=1');
    expect(first).toBe(second);
    expect(first).not.toContain('=');
    expect(await qiniuHmacSha1Base64Url(SK, '/k?e=2')).not.toBe(first);
  });
});

describe('qiniu signUpload', () => {
  it('returns POST form fields instead of a PUT URL', async () => {
    const signed = await qiniuBackend.signUpload(env(), 'c1/x.pdf', 'ops-contracts');

    expect(signed.uploadMethod).toBe('POST');
    expect(signed.uploadFields?.key).toBe('c1/x.pdf');
    const token = signed.uploadFields?.token ?? '';
    const parts = token.split(':');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe(AK);
    const policy = JSON.parse(Buffer.from(parts[2], 'base64url').toString('utf8')) as {
      deadline: number;
      scope: string;
    };
    // 映射的是七牛物理空间名，不是逻辑桶名。
    expect(policy.scope).toBe('udone-contracts:c1/x.pdf');
    expect(policy.deadline).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(await qiniuHmacSha1Base64Url(SK, parts[2])).toBe(parts[1]);
  });

  it('refuses a logical bucket with no physical mapping', async () => {
    const error = await qiniuBackend
      .signUpload(env({ QINIU_BUCKET_MAP: '{}' }), 'k', 'tenant-files')
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(StorageSignError);
    expect((error as StorageSignError).message).toContain('tenant-files');
  });
});

describe('qiniu signDownload', () => {
  it('binds the signature to the exact path and expiry', async () => {
    const signed = await qiniuBackend.signDownload(env(), '合同 #1.pdf', 'tenant-files');
    const url = new URL(signed.url);
    expect(url.host).toBe('files.example.com');
    expect(url.pathname).toBe('/%E5%90%88%E5%90%8C%20%231.pdf');
    const token = url.searchParams.get('token') ?? '';
    const deadline = Number(url.searchParams.get('e'));
    expect(token.startsWith(`${AK}:`)).toBe(true);
    expect(await qiniuHmacSha1Base64Url(SK, `${url.pathname}?e=${deadline}`)).toBe(
      token.slice(AK.length + 1),
    );
  });

  it('names the missing variable instead of producing a broken link', async () => {
    const error = await qiniuBackend
      .signDownload(env({ QINIU_DOWNLOAD_BASE: undefined }), 'k', 'tenant-files')
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(StorageSignError);
    expect((error as StorageSignError).message).toContain('QINIU_DOWNLOAD_BASE');
  });
});

describe('qiniu object operations', () => {
  it('treats 612 as an absent object rather than a failure', async () => {
    // Response 构造器只接受 200-599，但七牛管理 API 真会回 612（对象不存在）。
    // 直接改 status 属性来模拟真实回包。
    const missing = new Response('{}', { status: 404 });
    Object.defineProperty(missing, 'status', { value: 612 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (...args: unknown[]) => {
        expect(args[0]).toContain('/stat/');
        return missing;
      }),
    );
    expect(await qiniuBackend.headObject(env(), 'k', 'ops-contracts')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('sends the token as form data on upload', async () => {
    const fetchMock = vi.fn(async (...args: unknown[]) => {
      expect(args[0]).toBe('https://up.qiniup.com');
      return new Response(null);
    });
    vi.stubGlobal('fetch', fetchMock);
    const signed = await qiniuBackend.signUpload(env(), 'k', 'ops-contracts');
    await qiniuBackend.putObject(signed.uploadUrl, 'csv', 'text/csv', {
      bucket: 'ops-contracts',
      key: 'k',
      uploadFields: signed.uploadFields,
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('POST');
    expect((init.body as FormData).get('token')).toBe(signed.uploadFields?.token);
    vi.unstubAllGlobals();
  });
});

// 让类型检查确认七牛实现满足同一份后端契约；测试里也用它当本地桩。
const _backend: import('./types').StorageBackend = qiniuBackend;
void _backend;
