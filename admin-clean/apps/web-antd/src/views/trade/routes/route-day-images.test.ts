import { flushPromises, mount } from '@vue/test-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 每日配图（M4）组件测试。
 *
 * 重点是上传时机（P3-20）：未保存的天不开放上传，只提示「先保存再传图」，
 * 否则附件会挂在库中不存在的 client_key 上（entity_not_found）。
 */
const CLIENT_KEY = '44444444-4444-4444-8444-444444444444';
const FIRST = '55555555-5555-4555-8555-555555555551';
const SECOND = '55555555-5555-4555-8555-555555555552';

const hoisted = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock('#/store', () => ({
  useAuthStore: () => ({ api: { call: hoisted.call } }),
}));

vi.mock('#/locales', () => ({
  $t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

vi.mock('#/lib/image-compress', () => ({
  compressImage: vi.fn(async (file: File) => file),
}));

vi.mock('#/lib/upload-signed', () => ({
  uploadToSignedUrl: vi.fn(async () => ({ ok: true, status: 200 })),
}));

function query(selector: string): Element | null {
  return document.querySelector(selector);
}

function imageItems(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    attachmentId: index === 0 ? FIRST : SECOND,
    fileName: `image-${index}.webp`,
    contentType: 'image/webp',
    byteSize: 1024,
    status: 'stored' as const,
    createdAt: `2027-01-02T00:00:0${index}Z`,
  }));
}

async function mountImages(input: {
  canWrite?: boolean;
  count?: number;
  persisted: boolean;
}) {
  hoisted.call.mockImplementation(async (key: string) => {
    if (key === 'listTenantAttachments') return { items: imageItems(input.count ?? 0) };
    if (key === 'accessTenantAttachment') {
      return { expiresAt: '2027-01-02T00:00:00Z', url: 'https://signed.test/image.webp' };
    }
    if (key === 'createTenantAttachment') {
      return {
        attachmentId: FIRST,
        storagePath: 'org/x/route_itinerary_day/y/new.webp',
        uploadUrl: 'https://upload.test',
        uploadExpiresAt: '2027-01-02T00:00:00Z',
      };
    }
    return {};
  });

  const module = await import('./route-day-images.vue');
  const wrapper = mount(module.default, {
    attachTo: document.body,
    props: {
      canWrite: input.canWrite ?? true,
      clientKey: CLIENT_KEY,
      persisted: input.persisted,
    },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  document.body.innerHTML = '';
  hoisted.call.mockReset();
});

describe('每日配图：上传时机', () => {
  it('未保存的天只提示先保存，不拉列表也不给上传入口', async () => {
    const wrapper = await mountImages({ persisted: false });

    expect(query('[data-testid="route-day-images-save-first"]')).not.toBeNull();
    expect(query('[data-testid="route-day-images-add"]')).toBeNull();
    expect(hoisted.call).not.toHaveBeenCalledWith('listTenantAttachments', expect.anything());

    wrapper.unmount();
  });

  it('已保存的天拉列表并显示张数', async () => {
    const wrapper = await mountImages({ count: 2, persisted: true });

    expect(hoisted.call).toHaveBeenCalledWith('listTenantAttachments', {
      body: { entityId: CLIENT_KEY, entityType: 'route_itinerary_day' },
    });
    expect(query('[data-testid="route-day-images-item-2"]')).not.toBeNull();

    wrapper.unmount();
  });

  it('满 6 张时禁用上传', async () => {
    const wrapper = await mountImages({ count: 6, persisted: true });

    const add = query('[data-testid="route-day-images-add"]') as HTMLButtonElement;
    expect(add.disabled).toBe(true);

    wrapper.unmount();
  });
});

describe('每日配图：排序与删除', () => {
  it('后移一张会提交完整有序 id 列表', async () => {
    const wrapper = await mountImages({ count: 2, persisted: true });

    const secondItem = query('[data-testid="route-day-images-item-2"]') as HTMLElement;
    const moveLater = secondItem.querySelectorAll('button')[1];
    // 最后一张的后移按钮本身是 disabled；换第一张的后移。
    expect(moveLater?.hasAttribute('disabled')).toBe(true);

    const firstItem = query('[data-testid="route-day-images-item-1"]') as HTMLElement;
    firstItem.querySelectorAll('button')[1]?.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(hoisted.call).toHaveBeenCalledWith('reorderTenantAttachments', {
      body: {
        attachmentIds: [SECOND, FIRST],
        entityId: CLIENT_KEY,
        entityType: 'route_itinerary_day',
      },
    });

    wrapper.unmount();
  });

  it('删除一张调 deleteTenantAttachment', async () => {
    const wrapper = await mountImages({ count: 1, persisted: true });

    const item = query('[data-testid="route-day-images-item-1"]') as HTMLElement;
    item.querySelectorAll('button')[2]?.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(hoisted.call).toHaveBeenCalledWith('deleteTenantAttachment', {
      body: { attachmentId: FIRST },
      params: { attachmentId: FIRST },
    });

    wrapper.unmount();
  });
});
