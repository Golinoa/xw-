import { describe, expect, it } from 'vitest';

import basicSystem from '../langs/zh-CN/basic-system.json';
import businessOrders from '../langs/zh-CN/business-orders.json';
import common from '../langs/zh-CN/common.json';
import financePages from '../langs/zh-CN/finance-pages.json';
import leads from '../langs/zh-CN/leads.json';
import shell from '../langs/zh-CN/shell.json';

/**
 * 语言包门禁：消息里不能出现裸 `@`。
 *
 * vue-i18n 把 `@` 当 linked-message 语法（`@:key`）。文案里写裸 `@`——邮箱、包名、
 * 占位符——编译期抛 SyntaxError，整个视图渲染失败、页面白屏，而类型检查与单元测试
 * 都看不见。生产上已经踩过两次：
 * - `basic-system.roles.description` 的 `@erp/contracts` 让角色权限页整页白屏；
 * - `business-orders.createOrder.quickCreateEmailPlaceholder` 的 `name@example.com` 同理。
 * 要展示裸 `@` 必须写成字面量插值 `{'@'}`。
 *
 * 这里不引入 @intlify/message-compiler：它不是 web-antd 的直接依赖，从本 workspace
 * 解析不到；而裸 `@` 正是唯一会让编译失败的写法，直接查字符足够且零依赖。
 */
const bundles: Record<string, unknown> = {
  'basic-system': basicSystem,
  'business-orders': businessOrders,
  common,
  'finance-pages': financePages,
  leads,
  shell,
};

function flatten(value: unknown, prefix: string, out: Array<[string, string]>) {
  if (typeof value === 'string') {
    out.push([prefix, value]);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
  }
}

describe('zh-CN 语言包', () => {
  it('消息里没有裸 @（会被当成 linked message）', () => {
    const offenders: string[] = [];
    let count = 0;
    for (const [bundle, messages] of Object.entries(bundles)) {
      const entries: Array<[string, string]> = [];
      flatten(messages, '', entries);
      for (const [key, message] of entries) {
        count += 1;
        // 合法的裸 @ 只出现在字面量插值 {'@'} 里，先把它们摘掉再查。
        const stripped = message.replaceAll("{'@'}", '');
        if (stripped.includes('@')) offenders.push(`${bundle}.${key} :: ${message}`);
      }
    }
    expect(count).toBeGreaterThan(500);
    expect(offenders).toEqual([]);
  });
});
