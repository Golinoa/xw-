import { describe, expect, it } from 'vitest';

import legacyRoutes from './legacy';

/**
 * 旧地址重定向表。
 *
 * 断言的是三件事：from 唯一（重复会让 vue-router 报警告并随机取胜者）、
 * name 唯一（同名路由第二次注册直接失效）、目标地址落在新 IA 里（指向不存在的
 * 路径等于把老链接送到 404）。目标 IA 的白名单在此硬编码，故意不 import
 * 各模块——那些模块在加载时会调 $t，测试环境的语言包未必就绪。
 */
const TARGET_PATHS = new Set([
  '/',
  '/orders',
  '/orders/create',
  '/local-tours',
  '/local-tours/registrations',
  '/travel-resources',
  '/guide-schedule',
  '/guide-fund-records',
  '/customer-payments',
  '/supplier-payments',
  '/supplier-payments/batch-settle',
  '/account-balances',
  '/review',
  '/reports',
  '/statistics',
  '/regions',
  '/suppliers',
  '/routes',
  '/customers',
  '/customers/recycle',
  '/customers/sources',
  '/audit-logs',
  '/settings/company',
  '/users',
  '/roles',
  '/settings/password',
  '/docs',
  '/docs/changelog',
  '/leads',
  '/leads/pool',
  '/leads/trash',
  '/leads/settings',
]);

describe('旧路径重定向', () => {
  it('每条都从旧路径跳到新 IA 里真实存在的地址', () => {
    expect(legacyRoutes.length).toBeGreaterThan(10);
    for (const route of legacyRoutes) {
      expect(TARGET_PATHS.has(route.redirect as string)).toBe(true);
    }
  });

  it('from 与 name 都不重复', () => {
    const froms = legacyRoutes.map((r) => r.path);
    const names = legacyRoutes.map((r) => r.name);
    expect(new Set(froms).size).toBe(froms.length);
    expect(new Set(names).size).toBe(names.length);
  });

  it('全部不出现在菜单、面包屑与页签里', () => {
    for (const route of legacyRoutes) {
      expect(route.meta?.hideInMenu).toBe(true);
      expect(route.meta?.hideInTab).toBe(true);
      expect(route.meta?.hideInBreadcrumb).toBe(true);
    }
  });

  it('旧业务路径映射到目标站同名语义', () => {
    const map = Object.fromEntries(legacyRoutes.map((r) => [r.path, r.redirect]));
    expect(map['/trade/orders']).toBe('/orders');
    expect(map['/finance/receipts']).toBe('/customer-payments');
    expect(map['/finance/settlements']).toBe('/supplier-payments/batch-settle');
    expect(map['/operations/audit']).toBe('/audit-logs');
    expect(map['/config/company']).toBe('/settings/company');
    expect(map['/operations/notifications']).toBe('/');
  });
});
