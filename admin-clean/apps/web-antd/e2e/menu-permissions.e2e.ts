import type { AuthRole } from '@erp/contracts';
import type { Page } from '@playwright/test';

import { expect, test } from '@playwright/test';

import { installAuthStub, signIn } from './support/session';

/**
 * 角色菜单与路由权限回归：
 * - 侧边栏只显示岗位可用菜单；无权限/与岗位无关的入口不显示；
 * - 直接输入受保护 URL 会被路由守卫拦截到 403 无权限页；
 * - 工作台快捷入口、待审卡片、CRM 卡片、经营分析入口同样按权限过滤。
 */
const ROLE_MENUS: Record<Exclude<AuthRole, 'admin'>, readonly string[]> = {
  finance: [
    '仪表盘',
    '订单中心',
    '收款管理',
    '付款管理',
    '批量结算',
    '账户余额',
    '审核工作台',
    '经营分析',
    '业绩统计',
    '供应商管理',
    '客户管理',
    '操作日志',
    '导游报账',
  ],
  operator: [
    '仪表盘',
    '新建订单',
    '订单中心',
    '收款管理',
    '付款管理',
    '批量结算',
    '业绩统计',
    'CRM管理',
    '地区管理',
    '供应商管理',
    '线路管理',
    '客户管理',
    '客户来源',
    '新建团期',
    '地接订单',
    '报名管理',
    '出团资源',
    '导游排期',
    '导游报账',
  ],
  sales: [
    '仪表盘',
    '新建订单',
    '订单中心',
    '收款管理',
    '业绩统计',
    'CRM管理',
    '客户管理',
    '客户来源',
  ],
  departure: [
    '仪表盘',
    '新建订单',
    '订单中心',
    '付款管理',
    '批量结算',
    '业绩统计',
    '地区管理',
    '供应商管理',
    '线路管理',
    '新建团期',
    '地接订单',
    '报名管理',
    '出团资源',
    '导游排期',
    '导游报账',
  ],
};

const ROLE_QUICK_ACTIONS: Record<Exclude<AuthRole, 'admin'>, readonly string[]> = {
  finance: ['createReceipt', 'createPayment', 'review', 'reports'],
  operator: ['createOrder', 'createReceipt', 'createPayment'],
  sales: ['createOrder', 'createReceipt'],
  departure: ['createOrder', 'createPayment'],
};

const ROLE_HIDDEN_ROUTES: Record<Exclude<AuthRole, 'admin'>, readonly string[]> = {
  finance: [
    '/roles',
    '/users',
    '/settings/company',
    '/orders/create',
    '/local-tours',
    '/regions',
    '/routes',
    '/leads',
  ],
  operator: [
    '/roles',
    '/users',
    '/settings/company',
    '/account-balances',
    '/review',
    '/reports',
    '/audit-logs',
    '/customers/recycle',
  ],
  sales: [
    '/roles',
    '/users',
    '/settings/company',
    '/supplier-payments',
    '/account-balances',
    '/review',
    '/reports',
    '/local-tours',
    '/audit-logs',
  ],
  departure: [
    '/roles',
    '/users',
    '/settings/company',
    '/customers',
    '/customer-payments',
    '/reports',
    '/audit-logs',
    '/leads',
  ],
};

const ROLE_ALLOWED_ROUTE: Record<Exclude<AuthRole, 'admin'>, string> = {
  finance: '/customers',
  operator: '/orders',
  sales: '/customers',
  departure: '/suppliers',
};

async function loginAs(page: Page, role: AuthRole) {
  await installAuthStub(
    page,
    role === 'admin'
      ? {}
      : {
          memberships: [
            { organizationId: 'org-alpha', organizationName: 'Alpha Travel', role },
          ],
        },
  );
  await page.goto('/auth/login');
  await signIn(page);
  await expect(page).toHaveURL('/');
}

for (const role of ['operator', 'finance', 'sales', 'departure'] as const) {
  test(`${role} 只看到岗位菜单、工作台入口按权限过滤、受保护路由直连被拦截`, async ({
    page,
  }) => {
    await loginAs(page, role);

    const sidebar = page.locator('.sidebar-nav-wrap');
    await expect(sidebar.locator('.nav-link')).toHaveText([...ROLE_MENUS[role]]);
    // 非管理员一律看不到系统设置/用户管理/角色权限与操作日志（财务除外）
    await expect(sidebar).not.toContainText('系统设置');
    await expect(sidebar).not.toContainText('用户管理');
    await expect(sidebar).not.toContainText('角色权限');
    if (role !== 'finance') {
      await expect(sidebar).not.toContainText('操作日志');
    }

    // 工作台快捷入口按权限过滤：只保留当前岗位可用按钮
    for (const key of ['createOrder', 'createReceipt', 'createPayment', 'review', 'reports']) {
      const button = page.getByTestId(`dashboard-quick-${key}`);
      await (ROLE_QUICK_ACTIONS[role].includes(key) ? expect(button, `${role} 显示快捷入口 ${key}`).toBeVisible() : expect(button, `${role} 隐藏快捷入口 ${key}`).toHaveCount(0));
    }
    // 待审收款/付款卡片只给有审批权的角色（管理员/财务）
    await (role === 'finance' ? expect(page.getByTestId('workbench-pending-receipt-count')).toBeVisible() : expect(page.getByTestId('workbench-pending-receipt-count')).toHaveCount(0));
    // CRM 卡片只给有客户跟进入口的角色（管理员/操作员/销售）
    await (role === 'operator' || role === 'sales' ? expect(page.getByTestId('workbench-crm-my-leads')).toBeVisible() : expect(page.getByTestId('workbench-crm-my-leads')).toHaveCount(0));
    // 经营分析入口只给有经营分析权限的角色（管理员/财务）
    await (role === 'finance' ? expect(page.getByTestId('workbench-reload')).toBeVisible() : expect(page.getByTestId('workbench-reload')).toHaveCount(0));

    // 拥有权限的页面直连不拦截
    await page.goto(ROLE_ALLOWED_ROUTE[role]);
    await expect(page).toHaveURL(new RegExp(`${ROLE_ALLOWED_ROUTE[role].replace('/', String.raw`\/`)}$`));

    // 无权限/无关页面直接输入 URL 被路由守卫拦到 403
    for (const path of ROLE_HIDDEN_ROUTES[role]) {
      await page.goto(path);
      await expect(page, `${role} 直连 ${path}`).toHaveURL(/\/error\/403$/);
      await expect(page.getByText('无访问权限').first()).toBeVisible();
    }
  });
}

test('admin 保持全部菜单与工作台快捷入口', async ({ page }) => {
  await loginAs(page, 'admin');
  const sidebar = page.locator('.sidebar-nav-wrap');
  await expect(sidebar).toContainText('系统设置');
  await expect(sidebar).toContainText('用户管理');
  await expect(sidebar).toContainText('角色权限');
  await expect(page.locator('.sidebar-nav-wrap .nav-link')).toHaveCount(27);
  for (const key of ['createOrder', 'createReceipt', 'createPayment', 'review', 'reports']) {
    await expect(page.getByTestId(`dashboard-quick-${key}`)).toBeVisible();
  }
  await page.goto('/roles');
  await expect(page).toHaveURL(/\/roles$/);
  await expect(page.getByText('角色权限').first()).toBeVisible();
});
