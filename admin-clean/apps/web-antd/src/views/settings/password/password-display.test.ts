import { describe, expect, it } from 'vitest';

import {
  canSubmit,
  PASSWORD_MIN_LENGTH,
  passwordStrength,
  strengthColor,
  strengthLabelKey,
  validatePasswords,
} from './password-display';

describe('PASSWORD_MIN_LENGTH', () => {
  it('最小长度与 Supabase 默认策略对齐（8 位）', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(8);
  });
});

describe('validatePasswords', () => {
  it('空密码返回必填错误', () => {
    expect(validatePasswords('', '')).toBe('errorRequired');
  });

  it('低于最小长度返回长度错误', () => {
    expect(validatePasswords('Ab1!', 'Ab1!')).toBe('errorTooShort');
  });

  it('两次不一致返回不一致错误', () => {
    expect(validatePasswords('Abcd1234!', 'Abcd12345!')).toBe('errorMismatch');
  });

  it('合法输入返回 null', () => {
    expect(validatePasswords('Abcd1234', 'Abcd1234')).toBeNull();
  });

  it('长度边界：恰好 8 位通过', () => {
    expect(validatePasswords('Abcde123', 'Abcde123')).toBeNull();
  });

  it('校验顺序：长度不足优先报长度，而不是报不一致', () => {
    expect(validatePasswords('abc', 'xyz')).toBe('errorTooShort');
  });
});

describe('passwordStrength', () => {
  it('空串为弱', () => {
    expect(passwordStrength('')).toBe('weak');
  });

  it('仅小写字母为弱', () => {
    expect(passwordStrength('abcdefghij')).toBe('weak');
  });

  it('两类字符且长度足够为中', () => {
    expect(passwordStrength('abcd1234')).toBe('medium');
  });

  it('长度 ≥ 12 且三类字符为强', () => {
    expect(passwordStrength('Abcdefgh1234')).toBe('strong');
  });

  it('三类字符但长度不足 12，最高只到中', () => {
    expect(passwordStrength('Abcde123')).toBe('medium');
  });
});

describe('strengthLabelKey 与 strengthColor', () => {
  it('三种强度都映射到语言包键', () => {
    expect(strengthLabelKey('weak')).toBe('basic-system.password.strengthWeak');
    expect(strengthLabelKey('medium')).toBe('basic-system.password.strengthMedium');
    expect(strengthLabelKey('strong')).toBe('basic-system.password.strengthStrong');
  });

  it('颜色与强度一一对应且不重复', () => {
    const colors = [strengthColor('weak'), strengthColor('medium'), strengthColor('strong')];
    expect(new Set(colors).size).toBe(3);
  });
});

describe('canSubmit', () => {
  it('两字段一致且合法时才可提交', () => {
    expect(canSubmit('Abcd1234', 'Abcd1234')).toBe(true);
  });

  it('不一致时不可提交', () => {
    expect(canSubmit('Abcd1234', 'Abcd12345')).toBe(false);
  });

  it('为空时不可提交', () => {
    expect(canSubmit('', '')).toBe(false);
  });
});
