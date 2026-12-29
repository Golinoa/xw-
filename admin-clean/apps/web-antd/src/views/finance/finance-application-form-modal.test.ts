import { flushPromises, mount } from '@vue/test-utils';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 申请收款弹框的凭证区域：
 *   1. 图片凭证走缩略图卡片，点击可放大预览；
 *   2. PDF 等非图片凭证保留文件行；
 *   3. 移除或卸载时释放 URL.createObjectURL 生成的预览地址。
 */

const hoisted = vi.hoisted(() => ({
  call: vi.fn(),
  createObjectURL: vi.fn(),
  revokeObjectURL: vi.fn(),
}));

vi.mock('#/store', () => ({
  useAuthStore: () => ({
    api: { call: hoisted.call },
  }),
}));

vi.mock('#/locales', () => ({
  $t: (key: string) => key,
}));

const target = {
  orderId: 'order-1',
  orderNumber: 'DD20261229001',
  kind: 'receipt' as const,
  lineId: 'line-1',
  lineName: '团费应收',
  availableAmount: 10_000,
};

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let blobSeq = 0;

beforeEach(() => {
  document.body.innerHTML = '';
  hoisted.call.mockReset();
  hoisted.call.mockImplementation(async (key: string) => {
    if (key === 'getCompanySettings') return { data: { paymentMethods: [] } };
    return {};
  });
  blobSeq = 0;
  hoisted.createObjectURL.mockReset();
  hoisted.createObjectURL.mockImplementation(() => `blob:voucher-${++blobSeq}`);
  hoisted.revokeObjectURL.mockReset();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: hoisted.createObjectURL,
    writable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: hoisted.revokeObjectURL,
    writable: true,
  });
});

afterEach(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: originalCreateObjectURL,
    writable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: originalRevokeObjectURL,
    writable: true,
  });
  document.body.innerHTML = '';
});

async function mountModal() {
  const modalModule = await import('./finance-application-form-modal.vue');
  const wrapper = mount(modalModule.default, {
    props: { open: true, target },
  });
  await flushPromises();
  return wrapper;
}

async function pickFile(file: File) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input).not.toBeNull();
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file],
  });
  input?.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises();
}

describe('申请收款弹框的凭证区域', () => {
  it('图片凭证显示缩略图卡片，点击缩略图可打开预览', { timeout: 30_000 }, async () => {
    const wrapper = await mountModal();
    await pickFile(new File(['png'], '回单截图.png', { type: 'image/png' }));

    expect(hoisted.createObjectURL).toHaveBeenCalledTimes(1);
    const card = document.querySelector('[data-testid="voucher-image-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('回单截图.png');
    expect(document.querySelector('[data-testid="voucher-file-row"]')).toBeNull();

    const thumb = document.querySelector('[data-testid="voucher-image-thumb"]');
    expect(thumb).not.toBeNull();
    const img = thumb?.querySelector('img');
    expect(img?.getAttribute('src')).toBe('blob:voucher-1');

    (img as HTMLElement).click();
    await flushPromises();
    expect(document.querySelector('.ant-image-preview-root')).not.toBeNull();

    wrapper.unmount();
  });

  it('浏览器未提供 mime 时按扩展名识别图片，PDF 凭证显示文件行', { timeout: 30_000 }, async () => {
    const wrapper = await mountModal();
    await pickFile(new File(['jpg'], '回单.JPG', { type: '' }));
    expect(document.querySelector('[data-testid="voucher-image-card"]')).not.toBeNull();

    await pickFile(new File(['pdf'], '银行回单.pdf', { type: 'application/pdf' }));
    // 选第二个 PDF 会替换当前 input 的 files，Upload 仍会追加到同一列表
    expect(hoisted.createObjectURL).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="voucher-image-card"]')).not.toBeNull();
    const row = document.querySelector('[data-testid="voucher-file-row"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('银行回单.pdf');

    wrapper.unmount();
  });

  it('移除凭证时释放预览地址，组件卸载时释放剩余预览地址', { timeout: 30_000 }, async () => {
    const wrapper = await mountModal();
    await pickFile(new File(['png'], '第一张.png', { type: 'image/png' }));
    expect(hoisted.revokeObjectURL).not.toHaveBeenCalled();

    const removeButton = document.querySelector<HTMLButtonElement>(
      '[data-testid="voucher-image-card"] [data-testid="voucher-remove"]',
    );
    expect(removeButton).not.toBeNull();
    removeButton?.click();
    await flushPromises();
    expect(hoisted.revokeObjectURL).toHaveBeenCalledWith('blob:voucher-1');
    expect(document.querySelector('[data-testid="voucher-image-card"]')).toBeNull();
    expect(document.querySelector('[data-testid="voucher-empty"]')).not.toBeNull();

    await pickFile(new File(['png'], '第二张.png', { type: 'image/png' }));
    expect(hoisted.createObjectURL).toHaveBeenCalledTimes(2);
    wrapper.unmount();
    expect(hoisted.revokeObjectURL).toHaveBeenCalledWith('blob:voucher-2');
  });

  it('关闭弹框时同样释放预览地址', { timeout: 30_000 }, async () => {
    const wrapper = await mountModal();
    await pickFile(new File(['png'], '回单.png', { type: 'image/png' }));
    await wrapper.setProps({ open: false });
    await flushPromises();
    expect(hoisted.revokeObjectURL).toHaveBeenCalledWith('blob:voucher-1');
    wrapper.unmount();
  });
});
