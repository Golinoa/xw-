import { describe, expect, it } from 'vitest';

import { orderCalendarQuerySchema, orderCalendarResponseSchema } from './order-calendar';

const entry = {
  orderId: 'order-1',
  orderNumber: 'UD20261201001',
  customerName: '张三',
  routeName: null,
  personCount: 2,
  receivableTotal: 1200,
  status: 'active' as const,
  orderType: 'active' as const,
};

const day = (date: string) => ({ date, departures: [entry], returns: [] });

const calendar = {
  from: '2026-12-01',
  to: '2026-12-31',
  days: [day('2026-12-01'), day('2026-12-05')],
  orderCount: 2,
  truncated: false,
};

describe('orderCalendarResponseSchema 的日期顺序', () => {
  it('接受严格升序的 days', () => {
    expect(orderCalendarResponseSchema.safeParse(calendar).success).toBe(true);
  });

  it('拒绝重复的同一天，并把问题指到那一条', () => {
    // 同一天出现两次时前端会渲染两行一样的团期，用户会以为重复下单了。
    const result = orderCalendarResponseSchema.safeParse({
      ...calendar,
      days: [day('2026-12-01'), day('2026-12-01')],
    });
    expect(result.success).toBe(false);
    const issues = result.success ? [] : result.error.issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ path: ['days', 1, 'date'] });
    expect(issues[0]?.message).toContain('严格升序');
  });

  it('拒绝乱序的 days', () => {
    const result = orderCalendarResponseSchema.safeParse({
      ...calendar,
      days: [day('2026-12-05'), day('2026-12-01')],
    });
    expect(result.success).toBe(false);
    expect(result.success ? [] : result.error.issues[0]).toMatchObject({
      path: ['days', 1, 'date'],
    });
  });
});

describe('orderCalendarQuerySchema 的窗口参数', () => {
  it('一个窗口都没给时直接拒绝，而不是回一个空日历', () => {
    const result = orderCalendarQuerySchema.safeParse({});
    expect(result.success).toBe(false);
    const issues = result.success ? [] : result.error.issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toEqual([]);
    expect(issues[0]?.message).toContain('departureFrom/departureTo');
  });

  it('year 与 month 必须同时给，问题指向缺的那一个', () => {
    // path 取「哪个字段缺失」而不是「哪个字段存在」：表单只需把红框画在空着的输入框上。
    const onlyYear = orderCalendarQuerySchema.safeParse({ year: '2026' });
    expect(onlyYear.success).toBe(false);
    const yearIssues = onlyYear.success ? [] : onlyYear.error.issues;
    expect(yearIssues).toHaveLength(1);
    expect(yearIssues[0]).toMatchObject({ path: ['month'], message: 'year 与 month 必须同时提供' });

    const onlyMonth = orderCalendarQuerySchema.safeParse({ month: '12' });
    expect(onlyMonth.success).toBe(false);
    expect(onlyMonth.success ? [] : onlyMonth.error.issues[0]?.path).toEqual(['year']);
  });

  it('departureFrom 与 departureTo 必须同时给', () => {
    const onlyFrom = orderCalendarQuerySchema.safeParse({ departureFrom: '2026-12-01' });
    expect(onlyFrom.success).toBe(false);
    expect(onlyFrom.success ? [] : onlyFrom.error.issues[0]).toMatchObject({
      path: ['departureTo'],
      message: 'departureFrom 与 departureTo 必须同时提供',
    });

    const onlyTo = orderCalendarQuerySchema.safeParse({ departureTo: '2026-12-31' });
    expect(onlyTo.success).toBe(false);
    expect(onlyTo.success ? [] : onlyTo.error.issues[0]?.path).toEqual(['departureFrom']);
  });

  it('拒绝起止颠倒的区间，并把问题指到 departureTo', () => {
    const result = orderCalendarQuerySchema.safeParse({
      departureFrom: '2026-12-31',
      departureTo: '2026-12-01',
    });
    expect(result.success).toBe(false);
    expect(result.success ? [] : result.error.issues[0]).toMatchObject({ path: ['departureTo'] });
  });

  it('接受月历窗口、区间窗口以及两者同时给出的请求', () => {
    expect(orderCalendarQuerySchema.safeParse({ year: '2026', month: '12' }).success).toBe(true);
    expect(
      orderCalendarQuerySchema.safeParse({
        departureFrom: '2026-12-01',
        departureTo: '2026-12-31',
        orderType: 'booking',
      }).success,
    ).toBe(true);
    expect(
      orderCalendarQuerySchema.safeParse({
        year: 2026,
        month: 12,
        departureFrom: '2026-11-01',
        departureTo: '2026-11-30',
      }).success,
    ).toBe(true);
  });

  it('年份越界与非法月份被拒', () => {
    expect(orderCalendarQuerySchema.safeParse({ year: '1999', month: '12' }).success).toBe(false);
    expect(orderCalendarQuerySchema.safeParse({ year: '2101', month: '12' }).success).toBe(false);
    expect(orderCalendarQuerySchema.safeParse({ year: '2026', month: '13' }).success).toBe(false);
  });
});
