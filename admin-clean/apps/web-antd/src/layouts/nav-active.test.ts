import { describe, expect, it } from 'vitest';

import { activeNavTarget } from './nav-active';

const NAV = [
  '/',
  '/leads',
  '/review',
  '/orders/create',
  '/orders',
  '/local-tours',
  '/local-tours/registrations',
  '/travel-resources',
  '/guide-schedule',
  '/guide-fund-records',
  '/customer-payments',
  '/supplier-payments',
  '/supplier-payments/batch-settle',
  '/account-balances',
  '/reports',
  '/statistics',
  '/regions',
  '/suppliers',
  '/routes',
  '/customers',
  '/audit-logs',
  '/settings/company',
  '/users',
  '/roles',
];

describe('壳层侧栏选中项', () => {
  it('根路径只点亮仪表盘，不会顺带点亮别的菜单', () => {
    expect(activeNavTarget(NAV, '/')).toBe('/');
  });

  it('审核工作台与会话详情、回收站共用选中项', () => {
    expect(activeNavTarget(NAV, '/review')).toBe('/review');
    expect(activeNavTarget(NAV, '/review/trash')).toBe('/review');
  });

  it('CRM 子页保持 CRM 管理选中，而不是退化成空', () => {
    expect(activeNavTarget(NAV, '/leads')).toBe('/leads');
    expect(activeNavTarget(NAV, '/leads/list')).toBe('/leads');
    expect(activeNavTarget(NAV, '/leads/trash')).toBe('/leads');
  });

  it('最长前缀优先：批量结算不会点亮付款管理，新建订单不会点亮散拼订单', () => {
    expect(activeNavTarget(NAV, '/supplier-payments/batch-settle')).toBe(
      '/supplier-payments/batch-settle',
    );
    expect(activeNavTarget(NAV, '/supplier-payments')).toBe(
      '/supplier-payments',
    );
    expect(activeNavTarget(NAV, '/orders/create')).toBe('/orders/create');
    expect(activeNavTarget(NAV, '/orders')).toBe('/orders');
    expect(activeNavTarget(NAV, '/orders/9f1e')).toBe('/orders');
  });

  it('地接子页各自独立：报名管理与地接订单不互相抢选中', () => {
    expect(activeNavTarget(NAV, '/local-tours/registrations')).toBe(
      '/local-tours/registrations',
    );
    expect(activeNavTarget(NAV, '/local-tours')).toBe('/local-tours');
  });

  it('设置子页统一点亮系统设置，未登记路径不点亮任何菜单', () => {
    expect(activeNavTarget(NAV, '/settings/company')).toBe('/settings/company');
    expect(activeNavTarget(NAV, '/unknown/page')).toBeNull();
  });
});
