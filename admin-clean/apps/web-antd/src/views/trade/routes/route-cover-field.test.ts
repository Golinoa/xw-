import { flushPromises, mount } from '@vue/test-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 线路封面（M4）组件测试。
 *
 * 钉住三件事：只读不渲染写入口；换封面先传新再换指针（不先摘旧）；
 * 移除封面真的调 setRouteCover(null)，而不是只本地清预览。
 */
const ROUTE_ID = '11111111-1111-4111-8111-111111111111';
const OLD_COVER = '22222222-2222-4222-8222-222222222222';
const NEW_COVER = '33333333-3333-4333-8333-333333333333';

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

async function mountField(canWrite = true) {
  const module = await import('./route-cover-field.vue');
  const wrapper = mount(module.default, {
    attachTo: document.body,
    props: { canWrite, routeId: ROUTE_ID },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function attachFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new Event('change'));
}

beforeEach(() => {
  document.body.innerHTML = '';
  hoisted.call.mockReset();
  hoisted.call.mockImplementation(async (key: string, options?: { body?: unknown }) => {
    if (key === 'getRouteCover') {
      return {
        routeId: ROUTE_ID,
        coverAttachmentId: OLD_COVER,
        attachment: {
          attachmentId: OLD_COVER,
          fileName: 'cover.webp',
          contentType: 'image/webp',
          byteSize: 1024,
          status: 'stored',
        },
      };
    }
    if (key === 'accessTenantAttachment') {
      return { expiresAt: '2027-01-02T00:00:00Z', url: `https://signed.test/${OLD_COVER}` };
    }
    if (key === 'createTenantAttachment') {
      return {
        attachmentId: NEW_COVER,
        storagePath: 'org/x/route_cover/y/new.webp',
        uploadUrl: 'https://upload.test',
        uploadExpiresAt: '2027-01-02T00:00:00Z',
      };
    }
    if (key === 'listTenantAttachments') {
      return {
        items: [
          {
            attachmentId: NEW_COVER,
            fileName: 'new.webp',
            contentType: 'image/webp',
            byteSize: 2048,
            status: 'stored',
            createdAt: '2027-01-02T00:00:00Z',
          },
        ],
      };
    }
    return options?.body ?? {};
  });
});

describe('线路封面字段', () => {
  it('显示已有封面与 16:9 预览', async () => {
    const wrapper = await mountField(true);

    expect(query('[data-testid="route-cover-preview"]')).not.toBeNull();
    const image = document.querySelector<HTMLImageElement>(
      '[data-testid="route-cover-preview"] img',
    );
    expect(image?.src).toContain(OLD_COVER);

    wrapper.unmount();
  });

  it('只读角色看不到选择与移除按钮', async () => {
    const wrapper = await mountField(false);

    expect(query('[data-testid="route-cover-pick"]')).toBeNull();
    expect(query('[data-testid="route-cover-remove"]')).toBeNull();

    wrapper.unmount();
  });

  it('换封面先传新、再把指针指向新图，全程不先摘旧（L2）', async () => {
    const wrapper = await mountField(true);
    const input = query('[data-testid="route-cover-input"]') as HTMLInputElement;

    attachFile(input, new File([new Uint8Array(2048)], 'new.webp', { type: 'image/webp' }));
    await flushPromises();
    await flushPromises();

    const keys = hoisted.call.mock.calls.map((call) => call[0]);
    // 不能先 setRouteCover(null)：新图上传/complete 一失败就永久丢封面。
    const cleared = hoisted.call.mock.calls.some(
      (call) =>
        call[0] === 'setRouteCover' &&
        (call[1] as { body?: { attachmentId?: null | string } })?.body?.attachmentId === null,
    );
    expect(cleared).toBe(false);

    const assignIndex = keys.indexOf('setRouteCover');
    expect(assignIndex).toBeGreaterThan(-1);
    // 先建新（含 complete），再换指针。
    expect(keys.indexOf('createTenantAttachment')).toBeLessThan(assignIndex);
    expect(keys.indexOf('completeTenantAttachment')).toBeLessThan(assignIndex);
    expect(hoisted.call.mock.calls[assignIndex]?.[1]).toMatchObject({
      body: { attachmentId: NEW_COVER },
      params: { routeId: ROUTE_ID },
    });

    wrapper.unmount();
  });

  it('新图上传失败时不动封面指针（旧封面仍在）并报错', async () => {
    const wrapper = await mountField(true);
    hoisted.call.mockImplementation(async (key: string) => {
      if (key === 'getRouteCover') {
        return {
          routeId: ROUTE_ID,
          coverAttachmentId: OLD_COVER,
          attachment: {
            attachmentId: OLD_COVER,
            fileName: 'cover.webp',
            contentType: 'image/webp',
            byteSize: 1024,
            status: 'stored',
          },
        };
      }
      if (key === 'accessTenantAttachment') {
        return { expiresAt: '2027-01-02T00:00:00Z', url: `https://signed.test/${OLD_COVER}` };
      }
      if (key === 'createTenantAttachment') throw new Error('upload rejected');
      return {};
    });

    const input = query('[data-testid="route-cover-input"]') as HTMLInputElement;
    attachFile(input, new File([new Uint8Array(2048)], 'new.webp', { type: 'image/webp' }));
    await flushPromises();
    await flushPromises();

    const keys = hoisted.call.mock.calls.map((call) => call[0]);
    expect(keys).not.toContain('setRouteCover');
    expect(query('[data-testid="route-cover-error"]')).not.toBeNull();

    wrapper.unmount();
  });

  it('移除封面调 setRouteCover(null)', async () => {
    const wrapper = await mountField(true);

    query('[data-testid="route-cover-remove"]')?.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(hoisted.call).toHaveBeenCalledWith('setRouteCover', {
      params: { routeId: ROUTE_ID },
      body: { attachmentId: null },
    });

    wrapper.unmount();
  });
});
