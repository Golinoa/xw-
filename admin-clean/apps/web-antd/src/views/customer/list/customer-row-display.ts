/**
 * 客户列表行内展示的纯函数。
 *
 * 目标站 /customers（evidence/pages/customers.json）的表格有「证件号 / 性别 / 年龄 / 生日 / 备注」列。
 * 性别、添加人、订单数、总消费已经进了 `customerListItemSchema`（迁移 20261216100004），
 * 列表直接用行数据渲染；证件号 / 生日 / 备注仍要靠按行拉一次 `getCustomer` 详情，
 * 年龄由生日现算——这里放算年龄、性别文案与兜底文案几个纯函数，便于单测。
 */

export const MISSING_CELL = '-';

type Translate = (key: string) => string;

/** 性别三档。顺序写死，避免下拉项随数据顺序漂移。 */
export const CUSTOMER_GENDER_ORDER = ['male', 'female', 'unknown'] as const;

type CustomerGenderKey = (typeof CUSTOMER_GENDER_ORDER)[number];

/** 性别三档的文案键；没填（undefined / null）显示「-」，不回退成 unknown。 */
export const CUSTOMER_GENDER_LABEL_KEYS: Record<CustomerGenderKey, string> = {
  female: 'business-resources.customers.genderFemale',
  male: 'business-resources.customers.genderMale',
  unknown: 'business-resources.customers.genderUnknown',
};

/** 性别文案。没有值就是「-」；未知枚举也退回「-」，绝不把原始值漏到界面上。 */
export function customerGenderLabel(
  gender: null | string | undefined,
  translate: Translate,
): string {
  if (!gender) return MISSING_CELL;
  const key = CUSTOMER_GENDER_LABEL_KEYS[gender as CustomerGenderKey];
  return key ? translate(key) : MISSING_CELL;
}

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
