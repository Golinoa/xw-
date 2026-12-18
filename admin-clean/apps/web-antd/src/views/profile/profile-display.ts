import type { ServiceStatus } from '@erp/contracts';

/**
 * 个人资料页的纯逻辑。
 *
 * 页面本身只做「取值 → 调接口 → 展示」，能被断言的部分全部搬到这里：
 * 显示名校验、空值收敛、有效期的日期与文案选择。这样门禁才有意义——
 * 真正容易写错的是「null 该显示什么」，而不是模板里那几行插值。
 */

/**
 * 与契约 `updateMyProfileRequestSchema` 的 `trim().max(40)` 对齐。
 * 前端先用同一个上限挡住，避免用户填了 41 个字、请求发出去再被服务端打回，
 * 拿到一个与输入框毫无关系的「提交的内容不合法」。
 */
export const DISPLAY_NAME_MAX_LENGTH = 40;

export type DisplayNameError = 'nameRequired' | 'nameTooLong' | null;

/** 提交前统一 trim：契约在服务端也会 trim，两边一致才不会出现「保存了但看起来没变」。 */
export function normalizeDisplayName(raw: string): string {
  return raw.trim();
}

/** 返回语言包后缀（页面拼 shell.profile.<error>），null 表示可以提交。 */
export function validateDisplayName(raw: string): DisplayNameError {
  const name = normalizeDisplayName(raw);
  if (!name) return 'nameRequired';
  if (name.length > DISPLAY_NAME_MAX_LENGTH) return 'nameTooLong';
  return null;
}

/**
 * 把契约里 nullable 的字符串收敛成「有值 / null」。
 *
 * displayName 与 serviceEndsOn 都可能是 null：前者表示没填过，后者表示没签约。
 * 这里只判断有没有，不编造占位值——「未设置」是界面文案，不是数据。
 */
export function readOnlyText(value: null | string | undefined): null | string {
  const text = (value ?? '').trim();
  return text || null;
}

/** 头像块：有显示名取首字，没有就用「?」，不拿邮箱首字母冒充姓名。 */
export function profileInitial(name: null | string): string {
  const text = readOnlyText(name);
  return text ? text.slice(0, 1).toUpperCase() : '?';
}

const ISO_DATE = /^(\d{4}-\d{2}-\d{2})/;

/**
 * 有效期只认到「日」。
 *
 * 契约给的是 `YYYY-MM-DD`；万一服务端回带时间的 ISO 串，也只用日期部分——
 * 前端把时间戳解析成本地日期，会在跨时区时把 12-14 显示成 12-13。
 */
export function formatServiceDate(value: null | string): null | string {
  const match = ISO_DATE.exec((value ?? '').trim());
  return match ? match[1]! : null;
}

export interface ServiceBadge {
  /** 语言包键；带 {date} 占位符的键由页面把 date 传进去。 */
  key: string;
  /** 已格式化到「日」的到期日；null 表示没有可用日期，页面不要补一个。 */
  date: null | string;
}

/**
 * 服务有效期的展示规则（来源：profile.serviceStatus / serviceEndsOn）。
 *
 * none 落进 default：没有订阅时既没有日期也不该显示「有效期至」。
 * active/suspended/expired 各自有一个「没有日期」的降级键——服务端没给日期时
 * 只能少说一句，绝不能拿当前日期或当天补上。
 */
export function serviceBadge(status: ServiceStatus, endsOn: null | string): ServiceBadge {
  const date = formatServiceDate(endsOn);
  switch (status) {
    case 'active': {
      return date
        ? { key: 'shell.profile.serviceActive', date }
        : { key: 'shell.profile.serviceActiveNoDate', date: null };
    }
    case 'expired': {
      return date
        ? { key: 'shell.profile.serviceExpired', date }
        : { key: 'shell.profile.serviceExpiredNoDate', date: null };
    }
    case 'suspended': {
      return date
        ? { key: 'shell.profile.serviceSuspended', date }
        : { key: 'shell.profile.serviceSuspendedNoDate', date: null };
    }
    default: {
      return { key: 'shell.profile.serviceNone', date: null };
    }
  }
}

/**
 * 侧栏页脚那一行的有效期文案。
 *
 * 与资料页共用 formatServiceDate，但语义更窄：这里只回答「有效期至哪天」，
 * 状态（暂停/到期）由资料页负责——侧栏一行放不下那么多字。
 */
export function expiryBadge(endsOn: null | string): ServiceBadge {
  const date = formatServiceDate(endsOn);
  return date
    ? { key: 'shell.profile.expiry', date }
    : { key: 'shell.profile.notSet', date: null };
}
