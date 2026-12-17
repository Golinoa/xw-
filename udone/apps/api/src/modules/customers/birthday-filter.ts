/**
 * 生日窗口 → 月日区间。
 *
 * `birthday_month_day` 是 customers 上的生成列（月*100+日，见
 * 20261216100006_customer_birthday_filter.sql）：把「每年重复的生日」压成一个可索引的整数，
 * 再用两段整数区间表达跨月/跨年的窗口。放在这里而不是写 SQL 表达式，是因为
 * PostgREST 只能筛列值，不能筛 `to_char(birthday,'MM-DD')` 这种表达式。
 */
import type { CustomerBirthdayWindow } from '@erp/contracts';

export interface BirthdayRange {
  /** 起（含），月*100+日 */
  from: number;
  /** 止（含），月*100+日 */
  to: number;
}

function monthDay(date: Date): number {
  return (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

function monthOf(date: Date): number {
  return date.getUTCMonth() + 1;
}

/**
 * 窗口对应的月日区间。
 *
 * - `month`：当月 1 日到当月 31 日（不判月份天数：不存在的月日没有客户会命中）。
 * - `30days`：从今天起 30 天（含今天）。跨月或跨年时拆成两段，调用方把它们按「或」拼起来。
 */
export function customerBirthdayRanges(
  window: CustomerBirthdayWindow,
  today: Date,
): BirthdayRange[] {
  if (window === 'month') {
    const month = monthOf(today);
    return [{ from: month * 100 + 1, to: month * 100 + 31 }];
  }
  const start = monthDay(today);
  const end = new Date(today.getTime());
  end.setUTCDate(end.getUTCDate() + 30);
  const finish = monthDay(end);
  // 判跨月必须比「月」，不能比月日整数：12-20 → 01-19 时 119 < 1220，
  // 按数值比会得出「没有跨月」，拼出来的区间是空的（筛选恒为空，看不出错）。
  if (monthOf(end) === monthOf(today)) return [{ from: start, to: finish }];
  // 跨月（含跨年、跨两个月）逐月铺区间：首月到今天月末、中间整月、末月到窗口尾。
  // 只写首尾两段会漏掉完整夹在中间的月份（01-31 起 30 天会整月漏掉 2 月）。
  const ranges: BirthdayRange[] = [];
  const cursor = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  while (cursor.getUTCMonth() <= today.getUTCMonth() || cursor.getTime() <= end.getTime()) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const from =
      year === today.getUTCFullYear() && month === monthOf(today) ? today.getUTCDate() : 1;
    const to = year === end.getUTCFullYear() && month === monthOf(end) ? end.getUTCDate() : lastDay;
    // from 只在本月那一段取「今天几号」，而 to 在跨月场景下恒为该月末日（≥ 今天的日）；
    // 其余月份 from 恒为 1，to 恒 ≥ 1。同月情形已在第 46 行提前返回，故 to < from 不可达。
    /* v8 ignore next 1 */
    if (to >= from) ranges.push({ from: month * 100 + from, to: month * 100 + to });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    // 跨年时月份回绕，用「已越过 end」判断收尾，避免死循环。
    if (cursor.getTime() > end.getTime()) break;
  }
  return ranges;
}
