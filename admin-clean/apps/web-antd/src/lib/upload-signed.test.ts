import { afterEach, describe, expect, it, vi } from 'vitest';

import { uploadToSignedUrl } from './upload-signed';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch() {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('按签名上传', () => {
  it('缺省方法走 PUT，并带上文件类型', async () => {
    const fetchMock = stubFetch();
    const file = new File(['abc'], 'contract.pdf', { type: 'application/pdf' });
    await uploadToSignedUrl({ uploadUrl: 'https://storage.example.com/u/1' }, file);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://storage.example.com/u/1');
    expect(init!.method).toBe('PUT');
    expect((init!.headers as Record<string, string>)['Content-Type']).toBe('application/pdf');
    expect(init!.body).toBe(file);
  });

  it('显式 PUT 与缺省等价', async () => {
    const fetchMock = stubFetch();
    const file = new File(['abc'], 'a.png', { type: 'image/png' });
    await uploadToSignedUrl({ uploadMethod: 'PUT', uploadUrl: 'https://s/u' }, file);
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('PUT');
  });

  it('七牛风格走 POST + form-data，签名字段全部带进表单', async () => {
    const fetchMock = stubFetch();
    const file = new File(['abc'], 'contract.pdf', { type: 'application/pdf' });
    await uploadToSignedUrl(
      {
        uploadFields: { key: 'tenant/contract.pdf', token: 'tk-1' },
        uploadMethod: 'POST',
        uploadUrl: 'https://upload.example.com',
      },
      file,
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://upload.example.com');
    expect(init!.method).toBe('POST');
    const form = init!.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('key')).toBe('tenant/contract.pdf');
    expect(form.get('token')).toBe('tk-1');
    expect((form.get('file') as File).name).toBe('contract.pdf');
  });

  it('POST 签名缺 token 时立刻报错，不发请求', async () => {
    const fetchMock = stubFetch();
    const file = new File(['abc'], 'a.txt', { type: 'text/plain' });
    await expect(
      uploadToSignedUrl({ uploadFields: { key: 'k' }, uploadMethod: 'POST', uploadUrl: 'https://u' }, file),
    ).rejects.toThrow(/token/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
