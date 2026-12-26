import { describe, expect, it } from 'vitest';
import { ORDER_STATUSES, orderTripStageOf, type OrderStatus } from './orders';

/**
 * 行程阶段的分支必须与 `public.order_trip_stage` 一一对应。
 *
 * 这份用例的价值在边界：出团日当天、回团日当天、缺日期、跨年。
 * 这些正是「按日期算状态」最容易出错的地方，而它们在真实数据里出现得比
 * 「今天恰好在中间」频繁得多。
 */

const order = (
  status: OrderStatus,
  departureDate: string | null,
  returnDate: string | null = null,
) => ({ status, departureDate, returnDate });

describe('orderTripStageOf', () => {
  it('reports cancelled before anything else', () => {
    // 作废优先于日期：已经取消的团不该显示成「团中」，否则运营会去联系它。
    expect(orderTripStageOf(order('cancelled', '2026-12-01', '2026-12-10'), '2026-12-05')).toBe(
      'cancelled',
    );
    // 连日期都没有的作废单也一样。
    expect(orderTripStageOf(order('cancelled', null), '2026-12-05')).toBe('cancelled');
  });

  it('treats a booking as unscheduled rather than not-departed', () => {
    // 预订单还没确认出团；把它算进「未出团」会让计调以为这批团已经在等出发了。
    expect(orderTripStageOf(order('booking', '2026-12-20'), '2026-12-05')).toBe('unscheduled');
  });

  it('treats a missing departure date as unscheduled', () => {
    expect(orderTripStageOf(order('active', null), '2026-12-05')).toBe('unscheduled');
  });

  it('says not_departed while today is before the departure date', () => {
    expect(orderTripStageOf(order('active', '2026-12-06'), '2026-12-05')).toBe('not_departed');
  });

  it('flips to in_trip on the departure date itself', () => {
    // 出团日当天算「已出发」——这一天的团已经在路上，还在「未出团」列表里会误导排班。
    expect(orderTripStageOf(order('active', '2026-12-05'), '2026-12-05')).toBe('in_trip');
  });

  it('stays in_trip through the return date inclusive', () => {
    // 回团日当天酒店还在住，仍算在团。差一天会让人提前把团标成已回。
    expect(orderTripStageOf(order('active', '2026-12-01', '2026-12-05'), '2026-12-05')).toBe(
      'in_trip',
    );
  });

  it('says returned only after the return date has passed', () => {
    expect(orderTripStageOf(order('active', '2026-12-01', '2026-12-05'), '2026-12-06')).toBe(
      'returned',
    );
  });

  it('assumes the group is still travelling when the return date is missing', () => {
    // 缺回团日时保守处理：不猜「已回团」。猜错的代价是漏掉一个仍在行程中的团。
    expect(orderTripStageOf(order('active', '2026-12-01', null), '2026-12-31')).toBe('in_trip');
  });

  it('coexists with completed — a locked group can still be travelling', () => {
    // 这是「两个维度不合并」的核心证据：钱结清了（completed）但团还在路上（in_trip）。
    // 如果当初把五个词塞进一个下拉，这个组合根本表达不出来。
    expect(orderTripStageOf(order('completed', '2026-12-01', '2026-12-05'), '2026-12-03')).toBe(
      'in_trip',
    );
  });

  it('does not drift across a year boundary', () => {
    // 跨年是最容易被字符串比较搞错的地方：'2027-01-01' < '2026-12-31' 在字典序上是 false，
    // 但日期语义上更晚。这里用 ISO 日期字符串比较，恰好也成立——锁住它，别以后改成别的方式。
    expect(orderTripStageOf(order('active', '2027-01-01'), '2026-12-31')).toBe('not_departed');
    expect(orderTripStageOf(order('active', '2026-12-01', '2026-12-20'), '2027-01-01')).toBe(
      'returned',
    );
  });

  it('never returns a value outside the declared enum', () => {
    const today = '2026-12-05';
    const departures = [null, '2026-12-01', '2026-12-05', '2026-12-20'];
    const returns = [null, '2026-12-03', '2026-12-05', '2026-12-25'];
    const allowed = new Set(['cancelled', 'unscheduled', 'not_departed', 'in_trip', 'returned']);

    for (const status of ORDER_STATUSES) {
      for (const departure of departures) {
        for (const ret of returns) {
          const stage = orderTripStageOf(
            { status, departureDate: departure, returnDate: ret },
            today,
          );
          expect(allowed.has(stage), `${status}/${departure}/${ret} -> ${stage}`).toBe(true);
        }
      }
    }
  });
});
