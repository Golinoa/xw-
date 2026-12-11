import { describe, expect, it } from 'vitest';

import { displayText, formatDateTime, formatMoney, formatRatio } from './format';

describe('formatMoney', () => {
  it('金额带人民币符号与千分位，固定两位小数', () => {
    expect(formatMoney(7500)).toBe('¥7,500.00');
    expect(formatMoney(2700)).toBe('¥2,700.00');
    expect(formatMoney(1_234_567.891)).toBe('¥1,234,567.89');
  });

  it('负数把负号放在货币符号之前', () => {
    expect(formatMoney(-1800)).toBe('-¥1,800.00');
    expect(formatMoney(-0.5)).toBe('-¥0.50');
  });

  it('零是可展示金额，不是空值', () => {
    expect(formatMoney(0)).toBe('¥0.00');
  });

  it('null / undefined / 非有限数显示破折号，不显示 ¥0.00', () => {
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney(undefined)).toBe('—');
    expect(formatMoney(Number.NaN)).toBe('—');
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('只格式化不再计算：服务端给的两位小数原样展示', () => {
    // 0.1 + 0.2 这类浮点误差若在前端被加出来，会显示 0.30 之外的东西。
    expect(formatMoney(7500.5)).toBe('¥7,500.50');
    expect(formatMoney(4800)).toBe('¥4,800.00');
  });
});

describe('formatRatio', () => {
  it('比值乘 100 并保留一位小数', () => {
    expect(formatRatio(0.36)).toBe('36.0%');
    expect(formatRatio(0.4)).toBe('40.0%');
    expect(formatRatio(1)).toBe('100.0%');
  });

  it('分母为 0 时服务端给 null，显示破折号而不是 0.0%', () => {
    expect(formatRatio(null)).toBe('—');
    expect(formatRatio(undefined)).toBe('—');
    expect(formatRatio(Number.NaN)).toBe('—');
  });

  it('零比值是真实结果，仍要展示', () => {
    expect(formatRatio(0)).toBe('0.0%');
  });
});

describe('displayText', () => {
  it('空串与纯空白按未填处理', () => {
    expect(displayText('')).toBe('—');
    expect(displayText('   ')).toBe('—');
    expect(displayText(null)).toBe('—');
    expect(displayText(undefined)).toBe('—');
  });

  it('有值原样返回', () => {
    expect(displayText('北京五日游')).toBe('北京五日游');
  });
});

describe('formatDateTime', () => {
  it('ISO 字符串按 zh-CN 本地时区展示到分钟', () => {
    const text = formatDateTime('2026-12-07T04:09:31.000Z');
    expect(text).toMatch(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  });

  it('非法时间原样回显，不输出 Invalid Date', () => {
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('')).toBe('');
  });
});
