/**
 * 七牛云后端。
 *
 * 七牛与 Supabase 的差别不只是 host：
 * - 上传：七牛要 AK/SK 签出 uptoken（policy 的 HMAC-SHA1），前端 POST form-data，
 *   不是 Supabase 那种「服务端发一个 PUT 地址、前端裸 PUT」；
 * - 下载：私有空间 URL 要 `?e=<unix>&token=AK:<HMAC-SHA1(path?e)>`，本地算，不用请求存储；
 * - HEAD/DELETE：走 `rs.qiniu.com` 的 QBox Auth（Authorization 头），不是 REST object 路径。
 *
 * 所以整个后端实现是一个独立文件，不是给 Supabase 换 base URL。
 */

import {
  encodeStorageKey,
  SIGNED_URL_TTL_SECONDS,
  StorageSignError,
  type StorageBackend,
  type StorageBindings,
  type StorageBucket,
} from './types';

const DEFAULT_UPLOAD_BASE = 'https://up.qiniup.com';
const DEFAULT_RS_BASE = 'https://rs.qiniu.com';

/** URL-safe base64：七牛所有签名都吃这个，标准 base64 的 `+` `/` `=` 会验不过。 */
export function qiniuBase64Url(input: string | ArrayBuffer): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** HMAC-SHA1 是七牛上传/下载/管理 API 统一的签名算法。 */
export async function qiniuHmacSha1Base64Url(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { hash: 'SHA-1', name: 'HMAC' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return qiniuBase64Url(signature);
}

function credsOf(environment: StorageBindings, bucket: StorageBucket, key: string) {
  const accessKey = environment.QINIU_ACCESS_KEY;
  const secretKey = environment.QINIU_SECRET_KEY;
  if (!accessKey || !secretKey) {
    throw new StorageSignError(
      'qiniu credentials are not configured (QINIU_ACCESS_KEY / QINIU_SECRET_KEY)',
      { bucket, key },
    );
  }
  return { accessKey, secretKey };
}

/** 逻辑桶 → 七牛空间名。不允许猜：猜错会把合同写进附件桶。 */
function physicalBucketOf(
  environment: StorageBindings,
  bucket: StorageBucket,
  key: string,
): string {
  const raw = environment.QINIU_BUCKET_MAP;
  if (!raw) {
    throw new StorageSignError('qiniu bucket map is not configured (QINIU_BUCKET_MAP)', {
      bucket,
      key,
    });
  }
  let map: Record<string, unknown>;
  try {
    map = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new StorageSignError('QINIU_BUCKET_MAP is not valid JSON', { bucket, key });
  }
  const physical = map[bucket];
  if (typeof physical !== 'string' || physical === '') {
    throw new StorageSignError(`qiniu bucket mapping is missing for "${bucket}"`, { bucket, key });
  }
  return physical;
}

function downloadBaseOf(environment: StorageBindings, bucket: StorageBucket, key: string): string {
  const base = environment.QINIU_DOWNLOAD_BASE;
  if (!base) {
    throw new StorageSignError('qiniu download base is not configured (QINIU_DOWNLOAD_BASE)', {
      bucket,
      key,
    });
  }
  return base.replace(/\/+$/, '');
}

/** QBox 管理 API 的 Authorization 头。signStr 必须以 `\n` 结尾。 */
async function qboxAuthorization(
  environment: StorageBindings,
  signStr: string,
  bucket: StorageBucket,
  key: string,
): Promise<string> {
  const { accessKey, secretKey } = credsOf(environment, bucket, key);
  const sign = await qiniuHmacSha1Base64Url(secretKey, signStr);
  return `QBox ${accessKey}:${sign}`;
}

export const qiniuBackend: StorageBackend = {
  name: 'qiniu',

  async signUpload(environment, key, bucket) {
    const { accessKey, secretKey } = credsOf(environment, bucket, key);
    const physical = physicalBucketOf(environment, bucket, key);
    const uploadBase = (environment.QINIU_UPLOAD_BASE ?? DEFAULT_UPLOAD_BASE).replace(/\/+$/, '');

    const deadline = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const policy = qiniuBase64Url(JSON.stringify({ deadline, scope: `${physical}:${key}` }));
    const encodedPolicySignature = await qiniuHmacSha1Base64Url(secretKey, policy);
    const token = `${accessKey}:${encodedPolicySignature}:${policy}`;

    // 前端按 uploadMethod/uploadFields 组 form-data；Supabase 后端不返回这两项，
    // 前端仍走原 PUT 路径，因此切换后端不需要前端分支判断后端名。
    return {
      uploadUrl: uploadBase,
      uploadExpiresAt: new Date(deadline * 1000).toISOString(),
      uploadMethod: 'POST',
      uploadFields: { key, token },
    };
  },

  async signDownload(environment, key, bucket) {
    const { accessKey, secretKey } = credsOf(environment, bucket, key);
    const base = downloadBaseOf(environment, bucket, key);
    const encodedPath = `/${encodeStorageKey(key)}`;
    const deadline = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const sign = await qiniuHmacSha1Base64Url(secretKey, `${encodedPath}?e=${deadline}`);
    return {
      url: `${base}${encodedPath}?e=${deadline}&token=${accessKey}:${sign}`,
      expiresAt: new Date(deadline * 1000).toISOString(),
    };
  },

  async headObject(environment, key, bucket) {
    const physical = physicalBucketOf(environment, bucket, key);
    const entry = qiniuBase64Url(`${physical}:${key}`);
    const signStr = `/stat/${entry}\n`;
    const authorization = await qboxAuthorization(environment, signStr, bucket, key);
    let response: Response;
    try {
      response = await fetch(`${DEFAULT_RS_BASE}/stat/${entry}`, {
        method: 'GET',
        headers: { Authorization: authorization },
      });
    } catch (cause) {
      throw new StorageSignError(`qiniu unreachable: ${(cause as Error).message}`, { bucket, key });
    }
    // 管理 API 用 612 = 对象不存在；普通 404 也可能是路径写错，两者都当「不在」。
    if (response.status === 612 || response.status === 404) return null;
    if (!response.ok) {
      throw new StorageSignError(`qiniu answered ${response.status}`, {
        status: response.status,
        bucket,
        key,
      });
    }
    const body = (await response.json()) as { fsize?: unknown; mimeType?: unknown };
    if (typeof body.fsize !== 'number') {
      throw new StorageSignError('qiniu stat response is missing fsize', { bucket, key });
    }
    // 七牛 stat 的 mimeType 是它对文件的判定；空字符串按「未提供」处理。
    return {
      byteSize: body.fsize,
      contentType: typeof body.mimeType === 'string' && body.mimeType !== '' ? body.mimeType : null,
    };
  },

  async deleteObject(environment, key, bucket) {
    const physical = physicalBucketOf(environment, bucket, key);
    const entry = qiniuBase64Url(`${physical}:${key}`);
    const authorization = await qboxAuthorization(environment, `/delete/${entry}\n`, bucket, key);
    let response: Response;
    try {
      response = await fetch(`${DEFAULT_RS_BASE}/delete/${entry}`, {
        method: 'POST',
        headers: { Authorization: authorization },
      });
    } catch (cause) {
      throw new StorageSignError(`qiniu unreachable: ${(cause as Error).message}`, { bucket, key });
    }
    // 612/404 = 对象本来就不在，删除是幂等的，不算失败。
    if (!response.ok && response.status !== 612 && response.status !== 404) {
      throw new StorageSignError(`qiniu answered ${response.status}`, {
        status: response.status,
        bucket,
        key,
      });
    }
  },

  async putObject(uploadUrl, body, contentType, detail) {
    const token = detail.uploadFields?.token;
    if (!token) {
      throw new StorageSignError('qiniu upload requires a token from signUpload', {
        bucket: detail.bucket,
        key: detail.key,
      });
    }
    const form = new FormData();
    form.set('token', token);
    form.set('key', detail.key);
    form.set(
      'file',
      new Blob([body], { type: contentType }),
      /* v8 ignore next 1 -- split('/') 永远至少返回一个元素，pop() 不会是 undefined */
      detail.key.split('/').pop() ?? 'file',
    );
    let response: Response;
    try {
      response = await fetch(uploadUrl, { method: 'POST', body: form });
    } catch (cause) {
      throw new StorageSignError(`qiniu upload unreachable: ${(cause as Error).message}`, {
        bucket: detail.bucket,
        key: detail.key,
      });
    }
    if (!response.ok) {
      throw new StorageSignError(`qiniu refused the upload with ${response.status}`, {
        status: response.status,
        bucket: detail.bucket,
        key: detail.key,
      });
    }
  },
};
