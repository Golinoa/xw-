/**
 * 订单金额与人数口径（纯函数，无 Vue / 网络依赖，便于单测）。
 *
 * 口径来源：udone/Docs/REPLICATION_SPEC.md §4「金额唯一口径」
 *  - 应收合计 / 应付合计只由订单明细行求和；
 *  - 利润 = 应收合计 − 应付合计；
 *  - 毛利率 = 利润 ÷ 应收合计（应收为 0 时无意义，返回 null，由页面显示「—」）；
 *  - 人数 = 成人 + 儿童；
 *  - 客单价 = 应收合计 ÷ 人数（人数或应收为 0 时返回 null）。
 *
 * 本模块只服务页面即时预览：提交后金额一律由服务端重算，前端结果不作权威。
 */

/** 契约 createOrderRequestSchema 的明细行上限。 */
export const MAX_ORDER_LINES = 50;

/** 契约 adultCount / childCount 的上限。 */
export const MAX_PERSON_COUNT = 999;

const CENTS = 100;
const RATIO_SCALE = 10_000;

export interface OrderAmountLine {
  amount: number;
}

export interface OrderMeasureInput {
  readonly adultCount: number;
  readonly childCount: number;
  readonly payables: readonly OrderAmountLine[];
  readonly receivables: readonly OrderAmountLine[];
}

export interface OrderMeasure {
  /** 客单价 = 应收合计 ÷ 人数；分母为 0 时为 null。 */
  readonly averageOrderValue: null | number;
  /** 毛利率 = 利润 ÷ 应收合计，保留 4 位小数；分母为 0 时为 null。 */
  readonly grossMargin: null | number;
  readonly payableTotal: number;
  readonly personCount: number;
  readonly profit: number;
  readonly receivableTotal: number;
}

/** 金额按分四舍五入，避免 0.1 + 0.2 这类浮点误差进入页面显示。 */
export function roundYuan(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value * CENTS) / CENTS;
  // 避免 -0 进入页面显示；Object.is(-0, 0) 为 false，也会让断言与格式化出现怪值。
  return rounded === 0 ? 0 : rounded;
}

/** 人数归一：非法值、负数、0 一律按 0；小数向下取整并夹到契约上限。 */
export function toCount(value: null | number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(MAX_PERSON_COUNT, Math.floor(value));
}

/** 明细金额归一：空值 / 负数 / 非数字按 0，其余保留两位。 */
export function normalizeAmount(value: null | number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return roundYuan(value);
}

/** 明细行求和（按分累加，空数组为 0）。 */
export function sumAmounts(lines: readonly OrderAmountLine[]): number {
  if (lines.length === 0) {
    return 0;
  }
  const totalCents = lines.reduce(
    (sum, line) => sum + Math.round(normalizeAmount(line.amount) * CENTS),
    0,
  );
  return totalCents / CENTS;
}

export function personCountOf(
  adultCount: null | number | undefined,
  childCount: null | number | undefined,
): number {
  return toCount(adultCount) + toCount(childCount);
}

export function profitOf(receivableTotal: number, payableTotal: number): number {
  return roundYuan(receivableTotal - payableTotal);
}

export function grossMarginOf(receivableTotal: number, profit: number): null | number {
  if (!(receivableTotal > 0)) {
    return null;
  }
  return Math.round((profit / receivableTotal) * RATIO_SCALE) / RATIO_SCALE;
}

export function averageOrderValueOf(
  receivableTotal: number,
  personCount: number,
): null | number {
  if (!(receivableTotal > 0) || !(personCount > 0)) {
    return null;
  }
  return roundYuan(receivableTotal / personCount);
}

export function computeOrderMeasure(input: OrderMeasureInput): OrderMeasure {
  const receivableTotal = sumAmounts(input.receivables);
  const payableTotal = sumAmounts(input.payables);
  const profit = profitOf(receivableTotal, payableTotal);
  const personCount = personCountOf(input.adultCount, input.childCount);
  return {
    averageOrderValue: averageOrderValueOf(receivableTotal, personCount),
    grossMargin: grossMarginOf(receivableTotal, profit),
    payableTotal,
    personCount,
    profit,
    receivableTotal,
  };
}

/** 明细行是否还能继续追加（契约上限 50 行）。 */
export function canAppendLine(currentLength: number): boolean {
  return Number.isFinite(currentLength) && currentLength < MAX_ORDER_LINES;
}

/** 解析 YYYY-MM-DD 为 UTC 毫秒；非法日期返回 null。 */
export function parseIsoDate(value: string): null | number {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!matched) {
    return null;
  }
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const stamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(stamp);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return stamp;
}

/**
 * 返回日期不得早于出发日期；任一为空或无法解析时不做判断
 * （与契约 dateOrderValid 的判定一致：两个都有才校验）。
 */
export function isReturnDateValid(
  departureDate: null | string | undefined,
  returnDate: null | string | undefined,
): boolean {
  if (!departureDate || !returnDate) {
    return true;
  }
  const departure = parseIsoDate(departureDate);
  const returnStamp = parseIsoDate(returnDate);
  if (departure === null || returnStamp === null) {
    return true;
  }
  return returnStamp >= departure;
}

/** 提交前的最小人数校验：报名/订单至少要有一名出行人。 */
export function isValidPersonCount(
  adultCount: null | number | undefined,
  childCount: null | number | undefined,
): boolean {
  return personCountOf(adultCount, childCount) >= 1;
}

export function formatYuanForInput(value: null | number | undefined): number {
  return normalizeAmount(value);
}
