import { describe, expect, it } from 'vitest';

import {
  formatVoucherSize,
  SETTLEMENT_VOUCHER_ACCEPT,
  SETTLEMENT_VOUCHER_MAX_BYTES,
  settlementVoucherContentType,
  settlementVoucherRejection,
} from './settlement-voucher-options';

/**
 * 结算凭证的白名单口径（R-SETTLE-02）：图片 + PDF，单文件 20MB。
 * 这些判定放在浏览器侧先拦一次，服务端仍有同一份策略——两处都要有。
 */
describe('settlement voucher options', () => {
  it('accepts the four voucher content types and rejects a Word receipt', () => {
    expect(settlementVoucherRejection({ name: 'a.pdf', size: 10, type: 'application/pdf' })).toBe(
      null,
    );
    expect(settlementVoucherRejection({ name: 'a.png', size: 10, type: 'image/png' })).toBe(null);
    expect(
      settlementVoucherRejection({ name: 'a.jpg', size: 10, type: 'image/jpeg' }),
    ).toBe(null);
    expect(
      settlementVoucherRejection({ name: 'a.webp', size: 10, type: 'image/webp' }),
    ).toBe(null);
    expect(
      settlementVoucherRejection({
        name: 'a.docx',
        size: 10,
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toBe('unsupported');
  });

  it('rejects a voucher above 20MB and accepts exactly 20MB', () => {
    expect(SETTLEMENT_VOUCHER_MAX_BYTES).toBe(20 * 1024 * 1024);
    expect(
      settlementVoucherRejection({
        name: 'a.pdf',
        size: SETTLEMENT_VOUCHER_MAX_BYTES,
        type: 'application/pdf',
      }),
    ).toBe(null);
    expect(
      settlementVoucherRejection({
        name: 'a.pdf',
        size: SETTLEMENT_VOUCHER_MAX_BYTES + 1,
        type: 'application/pdf',
      }),
    ).toBe('too_large');
  });

  it('falls back to the file extension when the browser sends no mime type', () => {
    // Windows 上部分浏览器/资源管理器拖拽进来 type 是空串，光看 type 会把正常回单拒掉。
    expect(settlementVoucherContentType({ name: '回单.PDF', type: '' })).toBe('application/pdf');
    expect(settlementVoucherContentType({ name: '回单.jpeg', type: '' })).toBe('image/jpeg');
    expect(settlementVoucherContentType({ name: '回单.heic', type: '' })).toBe('');
    expect(settlementVoucherRejection({ name: '回单.heic', size: 10, type: '' })).toBe(
      'unsupported',
    );
  });

  it('builds an accept attribute that covers extensions and mime types', () => {
    expect(SETTLEMENT_VOUCHER_ACCEPT).toContain('.pdf');
    expect(SETTLEMENT_VOUCHER_ACCEPT).toContain('application/pdf');
    expect(SETTLEMENT_VOUCHER_ACCEPT).toContain('image/jpeg');
  });

  it('formats a file size for the uploaded list', () => {
    expect(formatVoucherSize(0)).toBe('0 KB');
    expect(formatVoucherSize(1024)).toBe('1 KB');
    expect(formatVoucherSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
