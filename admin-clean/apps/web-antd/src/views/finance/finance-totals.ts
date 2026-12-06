/**
 * 本页金额求和的唯一实现。
 * 服务端给什么就加什么，不在这里做业务减法；只负责把浮点结果收敛到 2 位小数，
 * 避免 0.1 + 0.2 = 0.30000000000000004 出现在「本页合计」上。
 */

export function roundMoney(value: number): number {
  // 对称四舍五入（.5 远离零）：Math.round 对负数是向 +∞ 取整，会把 -12.345 变成 -12.34。
  // 调整金额允许为负，负号不能让半分钱凭空消失。
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round(Math.abs(value) * 100)) / 100;
}

export function sumMoney(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return roundMoney(total);
}
