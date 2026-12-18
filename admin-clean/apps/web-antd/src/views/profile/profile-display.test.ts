import { describe, expect, it } from 'vitest';

import {
  DISPLAY_NAME_MAX_LENGTH,
  expiryBadge,
  formatServiceDate,
  normalizeDisplayName,
  profileInitial,
  readOnlyText,
  serviceBadge,
  validateDisplayName,
} from './profile-display';

describe('DISPLAY_NAME_MAX_LENGTH', () => {
  it('与契约 updateMyProfileRequestSchema 的 max(40) 一致', () => {
    expect(DISPLAY_NAME_MAX_LENGTH).toBe(40);
  });
});

describe('normalizeDisplayName', () => {
  it('去掉首尾空白', () => {
    expect(normalizeDisplayName('  马总  ')).toBe('马总');
  });

  it('纯空白得到空串', () => {
    expect(normalizeDisplayName('   ')).toBe('');
  });
});

describe('validateDisplayName', () => {
  it('空串与纯空白都要求填写', () => {
    expect(validateDisplayName('')).toBe('nameRequired');
    expect(validateDisplayName('   ')).toBe('nameRequired');
  });

  it('刚好 40 个字可以提交', () => {
    expect(validateDisplayName('a'.repeat(DISPLAY_NAME_MAX_LENGTH))).toBeNull();
  });

  it('超过 40 个字报太长', () => {
    expect(validateDisplayName('a'.repeat(DISPLAY_NAME_MAX_LENGTH + 1))).toBe('nameTooLong');
  });

  it('首尾空白不计入长度', () => {
    expect(validateDisplayName('  ' + 'a'.repeat(DISPLAY_NAME_MAX_LENGTH) + '  ')).toBeNull();
  });
});

describe('readOnlyText', () => {
  it('有值就去空白返回', () => {
    expect(readOnlyText(' 有单旅游 ')).toBe('有单旅游');
  });

  it('null / undefined / 空串都收敛成 null，交给界面显示「未设置」', () => {
    expect(readOnlyText(null)).toBeNull();
    expect(readOnlyText(undefined)).toBeNull();
    expect(readOnlyText('   ')).toBeNull();
  });
});

describe('profileInitial', () => {
  it('中文取第一个字，英文转大写', () => {
    expect(profileInitial('马总')).toBe('马');
    expect(profileInitial('udone')).toBe('U');
  });

  it('没有名字时用「?」，不冒充邮箱首字母', () => {
    expect(profileInitial(null)).toBe('?');
    expect(profileInitial('   ')).toBe('?');
  });
});

describe('formatServiceDate', () => {
  it('原样保留 YYYY-MM-DD', () => {
    expect(formatServiceDate('2026-12-14')).toBe('2026-12-14');
  });

  it('带时间的 ISO 串只取日期部分，避免跨时区挪一天', () => {
    expect(formatServiceDate('2026-12-14T23:30:00Z')).toBe('2026-12-14');
  });

  it('null 与非法值都不编日期', () => {
    expect(formatServiceDate(null)).toBeNull();
    expect(formatServiceDate('2026/12/14')).toBeNull();
    expect(formatServiceDate('')).toBeNull();
  });
});

describe('serviceBadge', () => {
  it('none：未开通，丢掉任何残留日期', () => {
    expect(serviceBadge('none', '2026-12-14')).toStrictEqual({
      key: 'shell.profile.serviceNone',
      date: null,
    });
    expect(serviceBadge('none', null)).toStrictEqual({
      key: 'shell.profile.serviceNone',
      date: null,
    });
  });

  it('active：有效期至某天；没有日期时只说已开通', () => {
    expect(serviceBadge('active', '2026-12-14')).toStrictEqual({
      key: 'shell.profile.serviceActive',
      date: '2026-12-14',
    });
    expect(serviceBadge('active', null)).toStrictEqual({
      key: 'shell.profile.serviceActiveNoDate',
      date: null,
    });
  });

  it('suspended：已暂停 + 有效期', () => {
    expect(serviceBadge('suspended', '2026-12-14')).toStrictEqual({
      key: 'shell.profile.serviceSuspended',
      date: '2026-12-14',
    });
    expect(serviceBadge('suspended', null)).toStrictEqual({
      key: 'shell.profile.serviceSuspendedNoDate',
      date: null,
    });
  });

  it('expired：已于某天到期', () => {
    expect(serviceBadge('expired', '2026-12-14')).toStrictEqual({
      key: 'shell.profile.serviceExpired',
      date: '2026-12-14',
    });
    expect(serviceBadge('expired', null)).toStrictEqual({
      key: 'shell.profile.serviceExpiredNoDate',
      date: null,
    });
  });
});

describe('expiryBadge', () => {
  it('有日期时给「有效期至」', () => {
    expect(expiryBadge('2026-12-14')).toStrictEqual({
      key: 'shell.profile.expiry',
      date: '2026-12-14',
    });
  });

  it('null 与非法日期都退回「未设置」', () => {
    expect(expiryBadge(null)).toStrictEqual({ key: 'shell.profile.notSet', date: null });
    expect(expiryBadge('not-a-date')).toStrictEqual({
      key: 'shell.profile.notSet',
      date: null,
    });
  });
});
