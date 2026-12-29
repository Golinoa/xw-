import { describe, expect, it } from 'vitest';

import {
  formatVoucherSize,
  isImageVoucher,
  VOUCHER_ACCEPT,
  VOUCHER_MAX_BYTES,
  VOUCHER_MAX_PER_ENTITY,
  voucherContentType,
  voucherRejection,
} from './voucher-options';

/**
 * 收付款凭证的白名单口径：图片 + PDF、单文件 20MB、每单 20 个。
 * 与服务端 FINANCE_VOUCHER_ATTACHMENT_POLICY 同一份数值，改一处必须改两处。
 */
describe('finance voucher options', () => {
  it('accepts the four voucher content types and rejects a Word receipt', () => {
    expect(voucherRejection({ name: 'a.pdf', size: 10, type: 'application/pdf' })).toBe(null);
    expect(voucherRejection({ name: 'a.png', size: 10, type: 'image/png' })).toBe(null);
    expect(voucherRejection({ name: 'a.jpg', size: 10, type: 'image/jpeg' })).toBe(null);
    expect(voucherRejection({ name: 'a.webp', size: 10, type: 'image/webp' })).toBe(null);
    expect(
      voucherRejection({
        name: 'a.docx',
        size: 10,
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toBe('unsupported');
  });

  it('rejects a voucher above 20MB and accepts exactly 20MB', () => {
    expect(VOUCHER_MAX_BYTES).toBe(20 * 1024 * 1024);
    expect(VOUCHER_MAX_PER_ENTITY).toBe(20);
    expect(
      voucherRejection({ name: 'a.pdf', size: VOUCHER_MAX_BYTES, type: 'application/pdf' }),
    ).toBe(null);
    expect(
      voucherRejection({ name: 'a.pdf', size: VOUCHER_MAX_BYTES + 1, type: 'application/pdf' }),
    ).toBe('too_large');
  });

  it('falls back to the file extension when the browser sends no mime type', () => {
    // 微信内置浏览器与部分 Windows 拖拽进来 type 是空串，光看 type 会把正常回单拒掉。
    expect(voucherContentType({ name: '回单.PDF', type: '' })).toBe('application/pdf');
    expect(voucherContentType({ name: '回单.jpeg', type: '' })).toBe('image/jpeg');
    expect(voucherContentType({ name: '回单.heic', type: '' })).toBe('');
    expect(voucherRejection({ name: '回单.heic', size: 10, type: '' })).toBe('unsupported');
  });

  it('builds an accept attribute that covers extensions and mime types', () => {
    expect(VOUCHER_ACCEPT).toContain('.pdf');
    expect(VOUCHER_ACCEPT).toContain('application/pdf');
    expect(VOUCHER_ACCEPT).toContain('image/jpeg');
  });

  it('formats a file size for the selected list', () => {
    expect(formatVoucherSize(0)).toBe('0 KB');
    expect(formatVoucherSize(1024)).toBe('1 KB');
    expect(formatVoucherSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('recognises image vouchers by mime type or extension', () => {
    expect(isImageVoucher({ name: 'receipt.png', type: 'image/png' })).toBe(true);
    expect(isImageVoucher({ name: 'receipt.jpg', type: 'IMAGE/JPEG' })).toBe(true);
    expect(isImageVoucher({ name: 'receipt.webp', type: 'image/webp' })).toBe(true);
    expect(isImageVoucher({ name: 'receipt.gif', type: 'image/gif' })).toBe(true);
    expect(isImageVoucher({ name: 'receipt.pdf', type: 'application/pdf' })).toBe(false);
    // 浏览器没给 mime 时按扩展名兜底
    expect(isImageVoucher({ name: '回单.PNG', type: '' })).toBe(true);
    expect(isImageVoucher({ name: '回单.jpeg', type: '   ' })).toBe(true);
    expect(isImageVoucher({ name: '回单.gif', type: '' })).toBe(true);
    expect(isImageVoucher({ name: '回单.pdf', type: '' })).toBe(false);
    expect(isImageVoucher({ name: '回单', type: '' })).toBe(false);
  });
});
