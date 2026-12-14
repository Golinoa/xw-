import { describe, expect, it } from 'vitest';

import {
  CONTRACT_ACCEPT,
  CONTRACT_MAX_BYTES,
  contractContentType,
  contractFileRejection,
  formatFileSize,
} from './contract-files';

describe('contract-files', () => {
  it('按浏览器给的 MIME 认出 Word', () => {
    expect(
      contractContentType({
        name: '合同.docx',
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  });

  it('MIME 为空时按扩展名兜底（拖拽 Word 常拿不到 type）', () => {
    expect(contractContentType({ name: '扫描件.PDF', type: '' })).toBe('application/pdf');
    expect(contractContentType({ name: 'photo.jpeg', type: '' })).toBe('image/jpeg');
    expect(contractContentType({ name: '旧合同.doc', type: '' })).toBe('application/msword');
  });

  it('认不出的扩展名与没有扩展名都算不支持，不靠 default 猜', () => {
    expect(contractContentType({ name: 'archive.zip', type: '' })).toBeNull();
    expect(contractContentType({ name: 'no-extension', type: '' })).toBeNull();
    expect(contractFileRejection({ name: 'a.zip', size: 10, type: '' })).toBe('unsupported');
  });

  it('20MB 是上限，超出与空文件都拒绝', () => {
    expect(contractFileRejection({ name: 'a.pdf', size: CONTRACT_MAX_BYTES, type: '' })).toBeNull();
    expect(contractFileRejection({ name: 'a.pdf', size: CONTRACT_MAX_BYTES + 1, type: '' })).toBe(
      'too_large',
    );
    expect(contractFileRejection({ name: 'a.pdf', size: 0, type: '' })).toBe('too_large');
  });

  it('accept 列表同时带扩展名与 MIME，系统文件选择框才认得 Word', () => {
    expect(CONTRACT_ACCEPT).toContain('.docx');
    expect(CONTRACT_ACCEPT).toContain('application/msword');
  });

  it('文件大小按 KB / MB 缩放', () => {
    expect(formatFileSize(900)).toBe('900 B');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});
