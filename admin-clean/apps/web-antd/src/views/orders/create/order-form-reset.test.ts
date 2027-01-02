import { describe, expect, it } from 'vitest';

import { createOrderResetSnapshot, DEFAULT_TOUR_CODE } from './order-form-reset';

describe('建单页清空重填', () => {
  it('团号回到默认值，不会留下上一次填的团号（生产缺陷：TMP639970 留在框里）', () => {
    const snapshot = createOrderResetSnapshot('2026-12-15');
    expect(snapshot.page.tourCode).toBe(DEFAULT_TOUR_CODE);
    expect(snapshot.page.tourCode).toBe('YN-0501');
  });

  it('目的地回到「不限」，预定日期回到今天', () => {
    const snapshot = createOrderResetSnapshot('2026-12-15');
    expect(snapshot.page.destination).toBe('不限');
    expect(snapshot.page.bookingDate).toBe('2026-12-15');
  });

  it('订单阶段回到预订单，人数回到 1 成人 0 儿童', () => {
    const snapshot = createOrderResetSnapshot('2026-12-15');
    expect(snapshot.form.orderType).toBe('booking');
    expect(snapshot.form.adultCount).toBe(1);
    expect(snapshot.form.childCount).toBe(0);
  });

  it('客户、日期、线路、备注全部清空', () => {
    const snapshot = createOrderResetSnapshot('2026-12-15');
    expect(snapshot.form.customerId).toBeUndefined();
    expect(snapshot.form.departureDate).toBeUndefined();
    expect(snapshot.form.returnDate).toBeUndefined();
    expect(snapshot.form.routeKey).toBeUndefined();
    expect(snapshot.form.routeName).toBeUndefined();
    expect(snapshot.form.remark).toBe('');
  });

  it('两次调用互不共享引用，改一次不影响下一次复位口径', () => {
    const first = createOrderResetSnapshot('2026-12-15');
    first.page.tourCode = 'TMP000001';
    first.form.remark = '脏数据';
    const second = createOrderResetSnapshot('2026-12-15');
    expect(second.page.tourCode).toBe(DEFAULT_TOUR_CODE);
    expect(second.form.remark).toBe('');
  });
});
