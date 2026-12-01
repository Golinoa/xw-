import { describe, expect, it } from 'vitest';
import { call, expectStatus } from './harness';

/**
 * 租户附件四步链路，跑在真实 PostgREST + 本地 Storage 替身上。
 * 这条是「签名不是随机 UUID」的唯一证明：真把字节 PUT 上去再读回来。
 */

interface CreatedOrder {
  order: { id: string };
}

interface CustomerCreated {
  customer: { id: string };
}

interface AttachmentCreated {
  attachmentId: string;
  storagePath: string;
  uploadUrl: string;
  uploadExpiresAt: string;
}

interface AttachmentAccess {
  url: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  status: string;
}

const suffix = Date.now().toString(36);

describe('租户附件签名直传全链', () => {
  let orderId = '';

  it('准备一张订单', async () => {
    const customer = await call<CustomerCreated>('/api/customers', {
      method: 'POST',
      body: { name: `附件集成客户-${suffix}`, phone: '13800007777' },
    });
    expectStatus(customer, 201);

    const order = await call<CreatedOrder>('/api/orders', {
      method: 'POST',
      body: {
        customerId: customer.body.customer.id,
        orderType: 'booking',
        routeName: '附件集成线路',
        departureDate: '2027-06-01',
        adultCount: 1,
        childCount: 0,
        receivables: [{ name: '团费', amount: 1000 }],
        payables: [],
      },
    });
    expectStatus(order, 201);
    orderId = order.body.order.id;
  });

  it('建 pending、签名上传、HEAD 校验后 complete，最后下载回同一份字节', async () => {
    const bytes = `行程单-${suffix}`;
    const created = await call<AttachmentCreated>('/api/attachments', {
      method: 'POST',
      body: {
        entityType: 'order_itinerary',
        entityId: orderId,
        fileName: '行程单.txt',
        contentType: 'image/png',
        byteSize: Buffer.byteLength(bytes),
      },
    });
    expectStatus(created, 201);
    expect(created.body.storagePath).toContain(orderId);
    expect(created.body.uploadUrl).toContain('/storage/v1/object/upload/sign/tenant-files/');

    const beforeUpload = await call(`/api/attachments/${created.body.attachmentId}/complete`, {
      method: 'POST',
      body: { attachmentId: created.body.attachmentId },
    });
    expectStatus(beforeUpload, 409);

    const uploaded = await fetch(created.body.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: bytes,
    });
    expect(uploaded.status).toBe(200);

    const complete = await call(`/api/attachments/${created.body.attachmentId}/complete`, {
      method: 'POST',
      body: { attachmentId: created.body.attachmentId },
    });
    expectStatus(complete, 200);

    const again = await call(`/api/attachments/${created.body.attachmentId}/complete`, {
      method: 'POST',
      body: { attachmentId: created.body.attachmentId },
    });
    expectStatus(again, 200);

    const access = await call<AttachmentAccess>(
      `/api/attachments/${created.body.attachmentId}/access`,
    );
    expectStatus(access, 200);
    expect(access.body.status).toBe('stored');

    const downloaded = await fetch(access.body.url);
    expect(downloaded.status).toBe(200);
    expect(await downloaded.text()).toBe(bytes);
  });

  it('列表能读到刚上传的附件，删除后不再出现', async () => {
    const listed = await call<{ items: Array<{ attachmentId: string }> }>('/api/attachments', {
      query: { entityType: 'order_itinerary', entityId: orderId },
    });
    expectStatus(listed, 200);
    expect(listed.body.items.length).toBeGreaterThan(0);
    const target = listed.body.items[0]!.attachmentId;

    const removed = await call(`/api/attachments/${target}`, {
      method: 'DELETE',
      body: { attachmentId: target },
    });
    expectStatus(removed, 200);

    const after = await call<{ items: Array<{ attachmentId: string }> }>('/api/attachments', {
      query: { entityType: 'order_itinerary', entityId: orderId },
    });
    expectStatus(after, 200);
    expect(after.body.items.some((item) => item.attachmentId === target)).toBe(false);
  });
});
