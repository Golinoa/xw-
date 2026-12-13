/**
 * 客户列表行内展示的纯函数。
 *
 * 目标站 /customers（evidence/pages/customers.json）的表格有「证件号 / 性别 / 年龄 / 生日 / 备注」列，
 * 而 `customerListItemSchema`（udone/packages/contracts/src/customers.ts:35）只有
 * id/name/phoneMasked/emailMasked/sourceName/tags/createdAt/updatedAt。
 * 列表页因此按行拉一次 `getCustomer` 详情（详情里有 idNumberMasked / birthday / remark），
 * 年龄只能由生日现算——这里放算年龄与兜底文案两个纯函数，便于单测。
 */

/** 契约与目标站都没有「性别」字段，列位按目标站保留并显示「-」。 */
export const MISSING_CELL = '-';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 由生日算整岁；没有生日、格式不对、日期不存在、未来日期一律「-」。
 *
 * `today` 只在测试里传，生产调用走默认的当前时间。
 */
export function computeAge(birthday: null | string | undefined, today: Date = new Date()): string {
  if (!birthday) return MISSING_CELL;
  const matched = ISO_DATE.exec(birthday);
  if (!matched) return MISSING_CELL;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const born = new Date(year, month - 1, day);
  // 2 月 30 日这类不存在的日期会被 Date 顺延，用回读比对判掉。
  if (born.getFullYear() !== year || born.getMonth() !== month - 1 || born.getDate() !== day) {
    return MISSING_CELL;
  }
  let age = today.getFullYear() - year;
  const beforeBirthday =
    today.getMonth() < month - 1 || (today.getMonth() === month - 1 && today.getDate() < day);
  if (beforeBirthday) age -= 1;
  return age < 0 ? MISSING_CELL : String(age);
}

/** 详情补齐的字段在缺值、空白时显示「-」，与目标站空单元格一致。 */
export function rowDetailCell(value: null | string | undefined): string {
  if (typeof value !== 'string') return MISSING_CELL;
  const trimmed = value.trim();
  return trimmed === '' ? MISSING_CELL : trimmed;
}
