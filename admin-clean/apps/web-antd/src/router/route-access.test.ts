import type { AuthRole } from '@erp/contracts';

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  accessKeyForLocation,
  accessKeyForTarget,
  canAccessLocation,
  canAccessTarget,
  PAGE_ACCESS,
  permissionsForRole,
} from './route-access';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const ROUTE_MODULES = ['basic.ts', 'business.ts', 'crm.ts', 'dashboard.ts', 'legacy.ts', 'system.ts'];

const ALL_MENU_TARGETS = [
  '/',
  '/orders/create',
  '/orders',
  '/customer-payments',
  '/supplier-payments',
  '/supplier-payments/batch-settle',
  '/account-balances',
  '/review',
  '/reports',
  '/statistics',
  '/leads',
  '/regions',
  '/suppliers',
  '/routes',
  '/customers',
  '/customers/recycle',
  '/customers/sources',
  '/audit-logs',
  '/orders/create?business_type=local_tour',
  '/local-tours',
  '/local-tours/registrations',
  '/travel-resources',
  '/guide-schedule',
  '/guide-fund-records',
  '/settings/company',
  '/users',
  '/roles',
] as const;

const EXPECTED_VISIBLE_MENUS: Record<AuthRole, readonly string[]> = {
  admin: [...ALL_MENU_TARGETS],
  operator: [
    '/',
    '/orders/create',
    '/orders',
    '/customer-payments',
    '/supplier-payments',
    '/supplier-payments/batch-settle',
    '/statistics',
    '/leads',
    '/regions',
    '/suppliers',
    '/routes',
    '/customers',
    '/customers/sources',
    '/orders/create?business_type=local_tour',
    '/local-tours',
    '/local-tours/registrations',
    '/travel-resources',
    '/guide-schedule',
    '/guide-fund-records',
  ],
  finance: [
    '/',
    '/orders',
    '/customer-payments',
    '/supplier-payments',
    '/supplier-payments/batch-settle',
    '/account-balances',
    '/review',
    '/reports',
    '/statistics',
    '/suppliers',
    '/routes',
    '/customers',
    '/audit-logs',
    '/guide-fund-records',
  ],
  sales: [
    '/',
    '/orders/create',
    '/orders',
    '/customer-payments',
    '/statistics',
    '/leads',
    '/routes',
    '/customers',
    '/customers/sources',
  ],
  departure: [
    '/',
    '/orders/create',
    '/orders',
    '/supplier-payments',
    '/supplier-payments/batch-settle',
    '/statistics',
    '/regions',
    '/suppliers',
    '/routes',
    '/orders/create?business_type=local_tour',
    '/local-tours',
    '/local-tours/registrations',
    '/travel-resources',
    '/guide-schedule',
    '/guide-fund-records',
  ],
};

describe('角色页面/菜单访问矩阵', () => {
  for (const role of Object.keys(EXPECTED_VISIBLE_MENUS) as AuthRole[]) {
    it(`${role} 只看到岗位可用菜单，隐藏无权与无关页面`, () => {
      const granted = permissionsForRole(role);
      const visible = ALL_MENU_TARGETS.filter((target) => canAccessTarget(target, granted));
      expect(visible).toEqual(EXPECTED_VISIBLE_MENUS[role]);
      for (const hidden of ['/roles', '/users', '/settings/company']) {
        if (role === 'admin') continue;
        expect(canAccessTarget(hidden, granted), `${role} 隐藏 ${hidden}`).toBe(false);
      }
      if (role !== 'admin') {
        expect(canAccessTarget('/audit-logs', granted), `${role} 隐藏操作日志`).toBe(
          role === 'finance',
        );
      }
    });
  }

  it('管理员拥有全部页面权限', () => {
    const granted = permissionsForRole('admin');
    for (const target of ALL_MENU_TARGETS) {
      expect(canAccessTarget(target, granted), target).toBe(true);
    }
    expect(canAccessTarget('/users', granted)).toBe(true);
    expect(canAccessTarget('/roles', granted)).toBe(true);
    expect(canAccessTarget('/settings/company', granted)).toBe(true);
  });

  it('没有角色/没有权限时只剩公共页面（仪表盘/资料/改密/文档）', () => {
    expect(permissionsForRole(undefined)).toEqual([]);
    expect(permissionsForRole(null)).toEqual([]);
    expect(canAccessTarget('/', [])).toBe(true);
    expect(canAccessTarget('/profile', [])).toBe(true);
    expect(canAccessTarget('/settings/password', [])).toBe(true);
    expect(canAccessTarget('/docs', [])).toBe(true);
    expect(canAccessTarget('/orders', [])).toBe(false);
    expect(canAccessTarget('/roles', [])).toBe(false);
  });
});

describe('路由守卫地址判定', () => {
  it('直接输入无权限 URL 被拒绝，拥有权限的地址放行', () => {
    const operator = permissionsForRole('operator');
    const finance = permissionsForRole('finance');
    const sales = permissionsForRole('sales');
    const departure = permissionsForRole('departure');

    for (const path of ['/roles', '/users', '/settings/company', '/account-balances', '/review', '/reports', '/audit-logs']) {
      expect(canAccessLocation(path, undefined, operator), `operator ${path}`).toBe(false);
    }
    expect(canAccessLocation('/orders', undefined, operator)).toBe(true);
    expect(canAccessLocation('/suppliers', undefined, operator)).toBe(true);

    for (const path of ['/roles', '/users', '/settings/company', '/orders/create', '/local-tours', '/reports']) {
      expect(canAccessLocation(path, undefined, finance), `finance ${path}`).toBe(
        path === '/reports',
      );
    }
    // 财务保留只读客户/供应商核对页与财务审批页。
    expect(canAccessLocation('/customers', undefined, finance)).toBe(true);
    expect(canAccessLocation('/suppliers', undefined, finance)).toBe(true);
    expect(canAccessLocation('/account-balances', undefined, finance)).toBe(true);
    expect(canAccessLocation('/guide-fund-records', undefined, finance)).toBe(true);

    for (const path of ['/roles', '/users', '/settings/company', '/supplier-payments', '/account-balances', '/audit-logs', '/local-tours']) {
      expect(canAccessLocation(path, undefined, sales), `sales ${path}`).toBe(false);
    }
    expect(canAccessLocation('/customers', undefined, sales)).toBe(true);
    expect(canAccessLocation('/leads', undefined, sales)).toBe(true);

    for (const path of ['/roles', '/users', '/settings/company', '/customers', '/customer-payments', '/reports', '/audit-logs']) {
      expect(canAccessLocation(path, undefined, departure), `departure ${path}`).toBe(false);
    }
    expect(canAccessLocation('/suppliers', undefined, departure)).toBe(true);
    expect(canAccessLocation('/local-tours', undefined, departure)).toBe(true);
  });

  it('新建团期（local_tour）需要资源安排权限：销售直连也被拦截', () => {
    const sales = permissionsForRole('sales');
    const departure = permissionsForRole('departure');
    expect(accessKeyForLocation('/orders/create', { business_type: 'local_tour' })).toBe(
      'createLocalTour',
    );
    expect(
      canAccessLocation('/orders/create', { business_type: 'local_tour' }, sales),
    ).toBe(false);
    expect(
      canAccessLocation('/orders/create', { business_type: 'local_tour' }, departure),
    ).toBe(true);
    expect(canAccessLocation('/orders/create', undefined, sales)).toBe(true);
  });
});

describe('路由清单覆盖', () => {
  it('所有目标站菜单都配置了访问规则', () => {
    for (const target of ALL_MENU_TARGETS) {
      expect(accessKeyForTarget(target), target).toBeDefined();
    }
  });

  it('各路由模块声明的路径都已纳入访问策略（新增页面不会被默认放行漏掉）', () => {
    for (const file of ROUTE_MODULES) {
      const source = readFileSync(join(MODULE_DIR, 'routes', 'modules', file), 'utf8');
      for (const match of source.matchAll(/^\s+path: '([^']+)'/gm)) {
        const path = match[1]!;
        expect(accessKeyForLocation(path), `${file} ${path}`).toBeDefined();
      }
    }
    expect(Object.keys(PAGE_ACCESS).length).toBeGreaterThan(20);
  });
});
