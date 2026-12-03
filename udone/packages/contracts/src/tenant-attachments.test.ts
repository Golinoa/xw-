import { describe, expect, it } from 'vitest';

import { createTenantAttachmentResponseSchema } from './tenant-attachments';

const base = {
  attachmentId: 'd2000000-0000-4000-8000-000000000001',
  storagePath: 'org/x/order_itinerary/y/f.png',
  uploadUrl: 'https://up.qiniup.com',
  uploadExpiresAt: '2026-12-03T10:00:00.000Z',
};

describe('createTenantAttachmentResponseSchema', () => {
  it('keeps the Supabase shape unchanged (plain PUT, no extra fields)', () => {
    expect(createTenantAttachmentResponseSchema.parse(base)).toStrictEqual(base);
  });

  it('preserves qiniu POST form fields so the client can upload', () => {
    // z.object 默认 strip 未知字段：不在这里显式声明，七牛的 token 会被
    // respond() 静默剥掉，表现为前端上传 401 而服务端日志一片干净。
    const qiniu = {
      ...base,
      uploadFields: { key: base.storagePath, token: 'ak:sign:policy' },
      uploadMethod: 'POST' as const,
    };
    expect(createTenantAttachmentResponseSchema.parse(qiniu)).toStrictEqual(qiniu);
  });

  it('rejects an unknown upload method', () => {
    expect(() =>
      createTenantAttachmentResponseSchema.parse({ ...base, uploadMethod: 'PATCH' }),
    ).toThrow();
  });
});
