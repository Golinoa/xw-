/**
 * 按服务端签名结果上传文件。
 *
 * `uploadMethod` / `uploadFields` 缺省时走 Supabase 的裸 PUT；七牛后端返回
 * POST + form-data。前端不判断后端名，只看签名结果——这样切换存储后端
 * 不需要改任何页面。
 */

export interface SignedUploadResult {
  uploadUrl: string;
  uploadExpiresAt?: string;
  uploadFields?: Record<string, string>;
  uploadMethod?: 'POST' | 'PUT';
}

export async function uploadToSignedUrl(signed: SignedUploadResult, file: File): Promise<Response> {
  if (signed.uploadMethod === 'POST') {
    if (!signed.uploadFields?.token) {
      throw new Error('上传签名缺少 token，请检查服务端存储配置');
    }
    const form = new FormData();
    for (const [key, value] of Object.entries(signed.uploadFields)) form.set(key, value);
    form.set('file', file, file.name);
    return fetch(signed.uploadUrl, { body: form, method: 'POST' });
  }

  return fetch(signed.uploadUrl, {
    body: file,
    headers: { 'Content-Type': file.type },
    method: 'PUT',
  });
}
