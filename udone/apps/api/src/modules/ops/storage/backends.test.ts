import { describe, expect, it, vi, afterEach } from 'vitest';
import { qiniuBackend, qiniuBase64Url } from './qiniu';
import { supabaseBackend } from './supabase';
import { StorageSignError, type StorageBindings } from './types';

const BASE = 'https://supabase.test';
const SERVICE_KEY = 'service-role-key';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function stubFetch(response: Response | Error) {
  const calls: Call[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      init: init ?? {},
    });
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal('fetch', mock);
  return { calls, mock };
}

function failure(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (error: unknown) => error as StorageSignError,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const QINIU_ENV: StorageBindings = {
  QINIU_ACCESS_KEY: 'ak-value',
  QINIU_SECRET_KEY: 'sk-value',
  QINIU_BUCKET_MAP: JSON.stringify({
    'ops-contracts': 'udone-contracts',
    'ops-exports': 'udone-exports',
    'tenant-files': 'udone-files',
  }),
  QINIU_DOWNLOAD_BASE: 'https://files.test/',
};

describe('qiniu 后端的配置校验', () => {
  it('names the missing AK/SK pair instead of signing with an empty secret', async () => {
    const error = await failure(
      qiniuBackend.signUpload({ QINIU_SECRET_KEY: 'sk' }, 'a/b.pdf', 'ops-contracts'),
    );

    expect(error).toBeInstanceOf(StorageSignError);
    expect(error?.message).toBe(
      'qiniu credentials are not configured (QINIU_ACCESS_KEY / QINIU_SECRET_KEY)',
    );
    expect(error?.detail).toEqual({ bucket: 'ops-contracts', key: 'a/b.pdf' });
  });

  it('refuses to sign without a bucket map at all', async () => {
    const error = await failure(
      qiniuBackend.signUpload(
        { QINIU_ACCESS_KEY: 'ak', QINIU_SECRET_KEY: 'sk' },
        'a.pdf',
        'ops-exports',
      ),
    );

    expect(error?.message).toBe('qiniu bucket map is not configured (QINIU_BUCKET_MAP)');
  });

  it('reports an unparsable bucket map instead of guessing the space', async () => {
    const error = await failure(
      qiniuBackend.headObject(
        { ...QINIU_ENV, QINIU_BUCKET_MAP: 'not-json' },
        'a.pdf',
        'ops-exports',
      ),
    );

    expect(error?.message).toBe('QINIU_BUCKET_MAP is not valid JSON');
  });

  it('reports a logical bucket that has no physical mapping', async () => {
    const error = await failure(
      qiniuBackend.headObject({ ...QINIU_ENV, QINIU_BUCKET_MAP: '{}' }, 'a.pdf', 'tenant-files'),
    );

    expect(error?.message).toBe('qiniu bucket mapping is missing for "tenant-files"');
    expect(error?.detail).toEqual({ bucket: 'tenant-files', key: 'a.pdf' });
  });

  it('names the missing download base instead of emitting a broken link', async () => {
    const error = await failure(
      qiniuBackend.signDownload(
        { ...QINIU_ENV, QINIU_DOWNLOAD_BASE: undefined },
        'a.pdf',
        'ops-contracts',
      ),
    );

    expect(error?.message).toBe('qiniu download base is not configured (QINIU_DOWNLOAD_BASE)');
  });
});

describe('qiniu 后端的上传签名', () => {
  it('honours the configured upload host and strips its trailing slash', async () => {
    const signed = await qiniuBackend.signUpload(
      { ...QINIU_ENV, QINIU_UPLOAD_BASE: 'https://upload.test//' },
      'contracts/2026/a.pdf',
      'ops-contracts',
    );

    expect(signed.uploadUrl).toBe('https://upload.test');
    expect(signed.uploadMethod).toBe('POST');
    expect(signed.uploadFields?.key).toBe('contracts/2026/a.pdf');
    // token = AK:HMAC(policy):policy，policy 是 base64url 的 {deadline,scope}
    const [accessKey, signature, policy] = String(signed.uploadFields?.token).split(':');
    expect(accessKey).toBe('ak-value');
    expect(signature).toMatch(/^[A-Za-z0-9_-]{27}$/);
    const decoded = JSON.parse(Buffer.from(String(policy), 'base64url').toString('utf8'));
    expect(decoded.scope).toBe('udone-contracts:contracts/2026/a.pdf');
    expect(Number.isInteger(decoded.deadline)).toBe(true);
  });

  it('defaults the upload host to up.qiniup.com', async () => {
    const signed = await qiniuBackend.signUpload(QINIU_ENV, 'a.pdf', 'ops-exports');

    expect(signed.uploadUrl).toBe('https://up.qiniup.com');
    expect(signed.uploadExpiresAt).toBe(
      new Date(
        JSON.parse(
          Buffer.from(String(signed.uploadFields?.token).split(':')[2], 'base64url').toString(
            'utf8',
          ),
        ).deadline * 1000,
      ).toISOString(),
    );
  });

  it('strips the trailing slash from the download base', async () => {
    const signed = await qiniuBackend.signDownload(
      QINIU_ENV,
      '合同/2026 一号.pdf',
      'ops-contracts',
    );

    // 七牛下载域名本身就绑定了空间，路径里只有 key。
    expect(signed.url.startsWith('https://files.test/')).toBe(true);
    expect(signed.url).toContain(encodeURIComponent('合同'));
    expect(signed.url).toMatch(/\?e=\d+&token=ak-value:[A-Za-z0-9_-]+$/);
  });
});

describe('qiniu 对象管理', () => {
  it('returns the byte size and mime type from the stat response', async () => {
    const { calls } = stubFetch(json({ fsize: 4096, mimeType: 'image/jpeg' }));

    const head = await qiniuBackend.headObject(QINIU_ENV, 'a.pdf', 'ops-contracts');

    expect(head).toEqual({ byteSize: 4096, contentType: 'image/jpeg' });
    const entry = qiniuBase64Url('udone-contracts:a.pdf');
    expect(calls[0]?.url).toBe(`https://rs.qiniu.com/stat/${entry}`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(String((calls[0]?.init.headers as Record<string, string>).Authorization)).toMatch(
      /^QBox ak-value:[A-Za-z0-9_-]+$/,
    );
  });

  it('reports a missing mime type as null instead of guessing one', async () => {
    stubFetch(json({ fsize: 4096 }));

    const head = await qiniuBackend.headObject(QINIU_ENV, 'a.pdf', 'ops-contracts');

    expect(head).toEqual({ byteSize: 4096, contentType: null });
  });

  it('reports an unreachable management API without a status', async () => {
    stubFetch(new Error('socket hang up'));

    const error = await failure(qiniuBackend.headObject(QINIU_ENV, 'a.pdf', 'ops-contracts'));

    expect(error?.message).toBe('qiniu unreachable: socket hang up');
    expect(error?.detail).toEqual({ bucket: 'ops-contracts', key: 'a.pdf' });
  });

  it('treats a plain 404 as an absent object as well', async () => {
    stubFetch(json({ error: 'no such file' }, 404));

    expect(await qiniuBackend.headObject(QINIU_ENV, 'a.pdf', 'ops-contracts')).toBeNull();
  });

  it('reports a management API failure with its status', async () => {
    stubFetch(new Response('boom', { status: 500 }));

    const error = await failure(qiniuBackend.headObject(QINIU_ENV, 'a.pdf', 'ops-contracts'));

    expect(error?.message).toBe('qiniu answered 500');
    expect(error?.detail).toEqual({ status: 500, bucket: 'ops-contracts', key: 'a.pdf' });
  });

  it('reports a stat response without fsize instead of a NaN size', async () => {
    stubFetch(json({ fsize: '4096' }));

    const error = await failure(qiniuBackend.headObject(QINIU_ENV, 'a.pdf', 'ops-contracts'));

    expect(error?.message).toBe('qiniu stat response is missing fsize');
  });

  it('deletes via the management API and stays quiet on success', async () => {
    const { calls } = stubFetch(json({}, 200));

    await expect(
      qiniuBackend.deleteObject(QINIU_ENV, 'a.pdf', 'ops-contracts'),
    ).resolves.toBeUndefined();

    const entry = qiniuBase64Url('udone-contracts:a.pdf');
    expect(calls[0]?.url).toBe(`https://rs.qiniu.com/delete/${entry}`);
    expect(calls[0]?.init.method).toBe('POST');
  });

  it.each([612, 404])('treats %i as an idempotent delete', async (status) => {
    // 612 是七牛自己的「对象不存在」，Response 构造器只接受 200-599，只能给探针替身。
    stubFetch({ status, ok: false } as unknown as Response);

    await expect(
      qiniuBackend.deleteObject(QINIU_ENV, 'a.pdf', 'ops-contracts'),
    ).resolves.toBeUndefined();
  });

  it('reports a refused delete with its status', async () => {
    stubFetch(json({ error: 'denied' }, 401));

    const error = await failure(qiniuBackend.deleteObject(QINIU_ENV, 'a.pdf', 'ops-contracts'));

    expect(error?.message).toBe('qiniu answered 401');
    expect(error?.detail).toEqual({ status: 401, bucket: 'ops-contracts', key: 'a.pdf' });
  });

  it('reports an unreachable delete as unreachable', async () => {
    stubFetch(new Error('dns failure'));

    const error = await failure(qiniuBackend.deleteObject(QINIU_ENV, 'a.pdf', 'ops-contracts'));

    expect(error?.message).toBe('qiniu unreachable: dns failure');
  });
});

describe('qiniu 直传', () => {
  const detail = {
    bucket: 'ops-contracts' as const,
    key: 'contracts/2026/a.pdf',
    uploadFields: { token: 'ak:sig:policy', key: 'contracts/2026/a.pdf' },
  };

  it('POSTs form-data with the token, the key and the file', async () => {
    const { calls } = stubFetch(json({}, 200));

    await qiniuBackend.putObject('https://upload.test', 'file-bytes', 'application/pdf', detail);

    expect(calls[0]?.url).toBe('https://upload.test');
    expect(calls[0]?.init.method).toBe('POST');
    const form = calls[0]?.init.body as FormData;
    expect(form.get('token')).toBe('ak:sig:policy');
    expect(form.get('key')).toBe('contracts/2026/a.pdf');
    expect((form.get('file') as File).name).toBe('a.pdf');
    expect(await (form.get('file') as File).text()).toBe('file-bytes');
  });

  it('refuses to upload when signUpload did not provide a token', async () => {
    const error = await failure(
      qiniuBackend.putObject('https://upload.test', 'bytes', 'text/plain', {
        bucket: 'ops-exports',
        key: 'export.csv',
      }),
    );

    expect(error?.message).toBe('qiniu upload requires a token from signUpload');
    expect(error?.detail).toEqual({ bucket: 'ops-exports', key: 'export.csv' });
  });

  it('reports an unreachable upload host', async () => {
    stubFetch(new Error('socket hang up'));

    const error = await failure(
      qiniuBackend.putObject('https://upload.test', 'bytes', 'text/plain', detail),
    );

    expect(error?.message).toBe('qiniu upload unreachable: socket hang up');
  });

  it('reports a refused upload with its status', async () => {
    stubFetch(json({ error: 'bad token' }, 401));

    const error = await failure(
      qiniuBackend.putObject('https://upload.test', 'bytes', 'text/plain', detail),
    );

    expect(error?.message).toBe('qiniu refused the upload with 401');
    expect(error?.detail).toEqual({
      status: 401,
      bucket: 'ops-contracts',
      key: 'contracts/2026/a.pdf',
    });
  });
});

const SUPABASE_ENV: StorageBindings = {
  SUPABASE_URL: BASE,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
};

describe('supabase 后端的签名 URL', () => {
  it('asks the upload endpoint and joins the returned path', async () => {
    const { calls } = stubFetch(json({ url: '/object/upload/sign/ops-exports/a.csv?token=t' }));

    const signed = await supabaseBackend.signUpload(SUPABASE_ENV, 'exports/a.csv', 'ops-exports');

    expect(calls[0]?.url).toBe(`${BASE}/storage/v1/object/upload/sign/ops-exports/exports/a.csv`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${SERVICE_KEY}`,
      apikey: SERVICE_KEY,
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ expiresIn: 300 });
    expect(signed.uploadUrl).toBe(
      `${BASE}/storage/v1/object/upload/sign/ops-exports/a.csv?token=t`,
    );
  });

  it('leaves an absolute URL from a proxy or CDN alone', async () => {
    stubFetch(json({ signedURL: 'https://cdn.test/object/download/a.csv' }));

    const signed = await supabaseBackend.signDownload(SUPABASE_ENV, 'a.csv', 'ops-exports');

    expect(signed.url).toBe('https://cdn.test/object/download/a.csv');
  });

  it('keeps a path that already carries the storage/v1 prefix', async () => {
    stubFetch(json({ signedURL: '/storage/v1/object/sign/ops-exports/a.csv?token=t' }));

    const signed = await supabaseBackend.signDownload(SUPABASE_ENV, 'a.csv', 'ops-exports');

    expect(signed.url).toBe(`${BASE}/storage/v1/object/sign/ops-exports/a.csv?token=t`);
  });

  it('adds the leading slash the storage omitted', async () => {
    stubFetch(json({ signedURL: 'object/sign/ops-exports/a.csv?token=t' }));

    const signed = await supabaseBackend.signDownload(SUPABASE_ENV, 'a.csv', 'ops-exports');

    expect(signed.url).toBe(`${BASE}/storage/v1/object/sign/ops-exports/a.csv?token=t`);
  });

  it('falls back to the local stack base when nothing is configured', async () => {
    const { calls } = stubFetch(json({ url: '/x' }));

    await supabaseBackend.signUpload(
      { SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY },
      'a.csv',
      'ops-exports',
    );

    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:54321/storage/v1/object/upload/sign/ops-exports/a.csv',
    );
  });

  it('accepts the signedURL alias Supabase returns over HTTP', async () => {
    stubFetch(json({ signedURL: '/object/sign/ops-exports/a.csv?token=t' }));

    const signed = await supabaseBackend.signDownload(SUPABASE_ENV, 'a.csv', 'ops-exports');

    expect(signed.url).toBe(`${BASE}/storage/v1/object/sign/ops-exports/a.csv?token=t`);
  });

  it('refuses to invent a link when the response carries no path', async () => {
    stubFetch(json({ url: '' }));

    const error = await failure(supabaseBackend.signUpload(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error?.message).toBe('storage response is missing the signed path');
    expect(error?.detail).toEqual({ bucket: 'ops-exports', key: 'a.csv' });
  });

  it('names the missing service_role key before calling out', async () => {
    const { mock } = stubFetch(json({ url: '/x' }));

    const error = await failure(
      supabaseBackend.signUpload({ SUPABASE_URL: BASE }, 'a.csv', 'ops-exports'),
    );

    expect(error?.message).toBe(
      'storage credentials are not configured (SUPABASE_SERVICE_ROLE_KEY is empty)',
    );
    expect(mock).not.toHaveBeenCalled();
  });

  it('re-throws a configuration failure raised inside the request', async () => {
    stubFetch(
      new StorageSignError('storage credentials are not configured', {
        bucket: 'ops-exports',
        key: 'a.csv',
      }),
    );

    const error = await failure(supabaseBackend.signUpload(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error?.message).toBe('storage credentials are not configured');
  });

  it('wraps a transport failure in a storage error', async () => {
    stubFetch(new Error('socket hang up'));

    const error = await failure(supabaseBackend.signUpload(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error).toBeInstanceOf(StorageSignError);
    expect(error?.message).toBe('storage unreachable: socket hang up');
    expect(error?.detail).toEqual({ bucket: 'ops-exports', key: 'a.csv' });
  });

  it('names the bucket on a 404 and the status on anything else', async () => {
    stubFetch(json({ error: 'not found' }, 404));
    const missing = await failure(
      supabaseBackend.signDownload(SUPABASE_ENV, 'a.csv', 'ops-exports'),
    );

    expect(missing?.message).toBe('storage cannot find bucket "ops-exports" or the object in it');
    expect(missing?.detail).toEqual({ status: 404, bucket: 'ops-exports', key: 'a.csv' });

    stubFetch(json({ error: 'boom' }, 500));
    const broken = await failure(
      supabaseBackend.signDownload(SUPABASE_ENV, 'a.csv', 'ops-exports'),
    );

    expect(broken?.message).toBe('storage answered 500');
  });
});

describe('supabase 后端的对象操作', () => {
  it('reads the size and content type from the response headers', async () => {
    const { calls } = stubFetch(
      new Response(null, {
        status: 200,
        headers: { 'content-length': '2048', 'content-type': 'image/webp' },
      }),
    );

    const head = await supabaseBackend.headObject(SUPABASE_ENV, 'a.csv', 'ops-exports');

    expect(head).toEqual({ byteSize: 2048, contentType: 'image/webp' });
    expect(calls[0]?.url).toBe(`${BASE}/storage/v1/object/ops-exports/a.csv`);
    expect(calls[0]?.init.method).toBe('HEAD');
    expect(calls[0]?.init.headers).toEqual({
      Authorization: `Bearer ${SERVICE_KEY}`,
      apikey: SERVICE_KEY,
    });
  });

  it('reports NaN rather than guessing a size when content-length is absent', async () => {
    stubFetch(new Response(null, { status: 200 }));

    const head = await supabaseBackend.headObject(SUPABASE_ENV, 'a.csv', 'ops-exports');

    expect(head?.byteSize).toBeNaN();
  });

  it('treats 404 as an absent object', async () => {
    stubFetch(new Response(null, { status: 404 }));

    expect(await supabaseBackend.headObject(SUPABASE_ENV, 'a.csv', 'ops-exports')).toBeNull();
  });

  it('reports a head failure with its status', async () => {
    stubFetch(new Response(null, { status: 403 }));

    const error = await failure(supabaseBackend.headObject(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error?.message).toBe('storage answered 403');
    expect(error?.detail).toEqual({ status: 403, bucket: 'ops-exports', key: 'a.csv' });
  });

  it('wraps an unreachable head request', async () => {
    stubFetch(new Error('socket hang up'));

    const error = await failure(supabaseBackend.headObject(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error?.message).toBe('storage unreachable: socket hang up');
  });

  it('re-throws the configuration failure raised by the auth headers', async () => {
    stubFetch(new Response(null, { status: 200 }));

    const error = await failure(
      supabaseBackend.headObject({ SUPABASE_URL: BASE }, 'a.csv', 'ops-exports'),
    );

    expect(error?.message).toBe(
      'storage credentials are not configured (SUPABASE_SERVICE_ROLE_KEY is empty)',
    );
  });

  it('deletes the object and stays quiet on success', async () => {
    const { calls } = stubFetch(new Response(null, { status: 200 }));

    await expect(
      supabaseBackend.deleteObject(SUPABASE_ENV, 'exports/a.csv', 'ops-exports'),
    ).resolves.toBeUndefined();

    expect(calls[0]?.url).toBe(`${BASE}/storage/v1/object/ops-exports/exports/a.csv`);
    expect(calls[0]?.init.method).toBe('DELETE');
    expect(calls[0]?.init.headers).toEqual({
      Authorization: `Bearer ${SERVICE_KEY}`,
      apikey: SERVICE_KEY,
    });
  });

  it('treats a 404 delete as already gone', async () => {
    stubFetch(new Response(null, { status: 404 }));

    await expect(
      supabaseBackend.deleteObject(SUPABASE_ENV, 'a.csv', 'ops-exports'),
    ).resolves.toBeUndefined();
  });

  it('treats a 400 not_found delete as already gone', async () => {
    stubFetch(json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400));

    await expect(
      supabaseBackend.deleteObject(SUPABASE_ENV, 'a.csv', 'ops-exports'),
    ).resolves.toBeUndefined();
  });

  it('reports a refused delete with its status', async () => {
    stubFetch(new Response(null, { status: 500 }));

    const error = await failure(supabaseBackend.deleteObject(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error?.message).toBe('storage answered 500');
  });

  it('still reports a 400 that is not an absent object', async () => {
    stubFetch(json({ statusCode: '400', error: 'InvalidKey', message: 'Invalid key' }, 400));

    const error = await failure(supabaseBackend.deleteObject(SUPABASE_ENV, 'a.csv', 'ops-exports'));

    expect(error?.message).toBe('storage answered 400');
  });

  it('refuses to delete without a service_role key', async () => {
    const { mock } = stubFetch(new Response(null, { status: 200 }));

    const error = await failure(
      supabaseBackend.deleteObject({ SUPABASE_URL: BASE }, 'a.csv', 'ops-exports'),
    );

    expect(error?.message).toBe('storage credentials are not configured');
    expect(mock).not.toHaveBeenCalled();
  });

  it('PUTs the body to the signed URL', async () => {
    const { calls } = stubFetch(new Response(null, { status: 200 }));

    await supabaseBackend.putObject(
      `${BASE}/storage/v1/object/upload/sign/ops-exports/a.csv?token=t`,
      'csv-bytes',
      'text/csv',
      { bucket: 'ops-exports', key: 'a.csv' },
    );

    expect(calls[0]?.url).toBe(`${BASE}/storage/v1/object/upload/sign/ops-exports/a.csv?token=t`);
    expect(calls[0]?.init.method).toBe('PUT');
    expect(calls[0]?.init.headers).toEqual({ 'Content-Type': 'text/csv' });
    expect(calls[0]?.init.body).toBe('csv-bytes');
  });

  it('wraps an unreachable upload', async () => {
    stubFetch(new Error('socket hang up'));

    const error = await failure(
      supabaseBackend.putObject('https://storage.test/x', 'bytes', 'text/csv', {
        bucket: 'ops-exports',
        key: 'a.csv',
      }),
    );

    expect(error?.message).toBe('storage unreachable while uploading: socket hang up');
    expect(error?.detail).toEqual({ bucket: 'ops-exports', key: 'a.csv' });
  });

  it('reports a refused upload with its status', async () => {
    stubFetch(new Response(null, { status: 413 }));

    const error = await failure(
      supabaseBackend.putObject('https://storage.test/x', 'bytes', 'text/csv', {
        bucket: 'ops-exports',
        key: 'a.csv',
      }),
    );

    expect(error?.message).toBe('storage refused the upload with 413');
    expect(error?.detail).toEqual({ status: 413, bucket: 'ops-exports', key: 'a.csv' });
  });
});
