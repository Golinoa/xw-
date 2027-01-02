import {
  DEFAULT_STORAGE_BASE,
  encodeStorageKey,
  SIGNED_URL_TTL_SECONDS,
  StorageSignError,
  type SignedUrl,
  type StorageBackend,
  type StorageBindings,
  type StorageBucket,
} from './types';

export function joinStorageUrl(base: string, relative: string): string {
  // 自建实现（MinIO 前置代理、CDN）可能直接回绝对地址，这时候不能再拼 host。
  if (/^https?:\/\//i.test(relative)) return relative;

  const path = relative.startsWith('/') ? relative : `/${relative}`;
  if (path === '/storage/v1' || path.startsWith('/storage/v1/')) return `${base}${path}`;
  return `${base}/storage/v1${path}`;
}

/**
 * 存储网关基址。
 *
 * 三级兜底顺序是硬要求：`OPS_STORAGE_PUBLIC_URL` 是「自己前置了一层代理/CDN」的
 * 显式配置，没配就该走平台自带的 `SUPABASE_URL`。跳过第二级直接落到
 * `127.0.0.1:54321` 的后果线上真实发生过：Cloudflare 对回环地址的 fetch 直接回
 * 403，接口报 "Object storage is unavailable"，看着像凭据问题，其实是基址是本机。
 */
export function storageBaseOf(environment: StorageBindings): string {
  const configured =
    environment.OPS_STORAGE_PUBLIC_URL ?? environment.SUPABASE_URL ?? DEFAULT_STORAGE_BASE;
  return configured.replace(/\/+$/, '');
}

function storageAuthHeaders(
  environment: StorageBindings,
  bucket: StorageBucket,
  objectKey: string,
): Record<string, string> {
  const serviceKey = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (typeof serviceKey !== 'string' || serviceKey === '') {
    throw new StorageSignError(
      'storage credentials are not configured (SUPABASE_SERVICE_ROLE_KEY is empty)',
      { bucket, key: objectKey },
    );
  }

  // `apikey` 与 `Authorization` 都要：Supabase 的网关先校验前者再看后者，
  // 只带一个的请求在真机上会被拦在网关，而错误是 401，看不出少的是哪个。
  return { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };
}

async function createSignedUrl(
  environment: StorageBindings,
  bucket: StorageBucket,
  key: string,
  mode: 'upload' | 'download',
): Promise<SignedUrl> {
  const base = storageBaseOf(environment);
  const path =
    mode === 'upload'
      ? `/storage/v1/object/upload/sign/${bucket}/${encodeStorageKey(key)}`
      : `/storage/v1/object/sign/${bucket}/${encodeStorageKey(key)}`;

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...storageAuthHeaders(environment, bucket, key),
      },
      body: JSON.stringify({ expiresIn: SIGNED_URL_TTL_SECONDS }),
    });
  } catch (cause) {
    if (cause instanceof StorageSignError) throw cause;
    throw new StorageSignError(`storage unreachable: ${(cause as Error).message}`, {
      bucket,
      key,
    });
  }

  if (!response.ok) {
    // 404 单独说一句：它几乎总是「bucket 没建」（`ops-exports` 是新建的，
    // 部署时漏建过一次就会是这里），而 `storage answered 404` 这句话让运维
    // 去查对象路径，查半天才发现少了整个 bucket。
    const message =
      response.status === 404
        ? `storage cannot find bucket "${bucket}" or the object in it`
        : `storage answered ${response.status}`;
    throw new StorageSignError(message, { status: response.status, bucket, key });
  }

  const body = (await response.json()) as {
    url?: unknown;
    signedURL?: unknown;
    signedUrl?: unknown;
  };
  // 字段名按 mode 取主线，只在主线缺失时看已知别名：`signedURL` 是 Supabase
  // HTTP 直调的写法，`signedUrl` 是少数代理改写过的写法。两个都认，但都要求
  // 是字符串——「有哪个用哪个」的危险在于取到 undefined 后静默拼出 `undefined`
  // 这种字符串，所以这里先取再验类型，验不过一律抛。
  const candidates = mode === 'upload' ? [body.url] : [body.signedURL, body.signedUrl];
  const relative = candidates.find((value): value is string => typeof value === 'string');

  if (typeof relative !== 'string' || relative === '') {
    throw new StorageSignError('storage response is missing the signed path', { bucket, key });
  }

  return {
    url: joinStorageUrl(base, relative),
    expiresAt: new Date(Date.now() + SIGNED_URL_TTL_SECONDS * 1000).toISOString(),
  };
}

async function putToSignedUrl(
  uploadUrl: string,
  body: string | ArrayBuffer,
  contentType: string,
  detail: { bucket: StorageBucket; key: string },
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body,
    });
  } catch (cause) {
    throw new StorageSignError(`storage unreachable while uploading: ${(cause as Error).message}`, {
      bucket: detail.bucket,
      key: detail.key,
    });
  }

  if (!response.ok) {
    throw new StorageSignError(`storage refused the upload with ${response.status}`, {
      status: response.status,
      bucket: detail.bucket,
      key: detail.key,
    });
  }
}

/** Supabase Storage 后端。所有请求都带 service_role，凭据绝不下发浏览器。 */
export const supabaseBackend: StorageBackend = {
  name: 'supabase',
  async signUpload(environment, key, bucket) {
    const signed = await createSignedUrl(environment, bucket, key, 'upload');
    return { uploadUrl: signed.url, uploadExpiresAt: signed.expiresAt };
  },
  async signDownload(environment, key, bucket) {
    return createSignedUrl(environment, bucket, key, 'download');
  },
  async headObject(environment, key, bucket) {
    const base = storageBaseOf(environment);
    const path = `/storage/v1/object/${bucket}/${encodeStorageKey(key)}`;
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method: 'HEAD',
        headers: storageAuthHeaders(environment, bucket, key),
      });
    } catch (cause) {
      if (cause instanceof StorageSignError) throw cause;
      throw new StorageSignError(`storage unreachable: ${(cause as Error).message}`, {
        bucket,
        key,
      });
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new StorageSignError(`storage answered ${response.status}`, {
        status: response.status,
        bucket,
        key,
      });
    }
    const length = response.headers.get('content-length');
    // content-type 一起带回来：附件完成时要和入库值对账，不能只信上传方自报。
    return {
      byteSize: length === null ? Number.NaN : Number(length),
      contentType: response.headers.get('content-type'),
    };
  },
  async deleteObject(environment, key, bucket) {
    const base = storageBaseOf(environment);
    const serviceKey = environment.SUPABASE_SERVICE_ROLE_KEY;
    if (typeof serviceKey !== 'string' || serviceKey === '') {
      throw new StorageSignError('storage credentials are not configured', { bucket, key });
    }
    const response = await fetch(`${base}/storage/v1/object/${bucket}/${encodeStorageKey(key)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
    });
    if (!response.ok && response.status !== 404) {
      // Supabase Storage 对不存在的对象返回 400 + { statusCode: '404', error: 'not_found' }，
      // 与 404 同义：对象本来就不在，删除是幂等的。其他 400（鉴权、路径非法）照常抛错。
      const absent =
        response.status === 400 && /not[ _-]?found/i.test(await response.text().catch(() => ''));
      if (!absent) {
        throw new StorageSignError(`storage answered ${response.status}`, {
          status: response.status,
          bucket,
          key,
        });
      }
    }
  },
  putObject(uploadUrl, body, contentType, detail) {
    return putToSignedUrl(uploadUrl, body, contentType, detail);
  },
};
