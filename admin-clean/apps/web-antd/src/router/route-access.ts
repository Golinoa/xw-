import type { AuthRole, Permission } from '@erp/contracts';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';

/**
 * 页面/菜单访问策略唯一真源。
 *
 * 权限码来自 `@erp/contracts` 的 `ROLE_AUTHORIZATION`（与后端 requirePermission、页面
 * canRead/canWrite 共用同一矩阵），这里只声明“进入这个页面至少需要哪个岗位权限”：
 * - 空数组表示登录即可访问的公共页面（仪表盘、个人资料、改密、帮助文档等）；
 * - 数组为 OR 语义：命中任一权限即可（与 Vben `meta.authority` 一致）；
 * - 菜单过滤、路由守卫、工作台快捷入口/卡片统一调用本文件，避免三处各写一套。
 *
 * 说明：部分只读数据权限（如销售拿 `guide.read` / `route.read` 用于订单列表展示导游与线路）
 * 是支撑字段展示，不代表该岗位需要“线路管理/导游排期”等管理菜单；因此菜单门槛按岗位
 * 职责选择写权限/管理权限（见 `PERMISSIONS` 注释与页面职责），防止误把支撑型读权限
 * 变成无关菜单入口。
 */
export const PAGE_ACCESS = {
  dashboard: [],
  createOrder: [PERMISSIONS.ORDER_WRITE],
  createLocalTour: [PERMISSIONS.SUPPLIER_WRITE],
  orders: [PERMISSIONS.ORDER_READ],
  orderRecycle: [PERMISSIONS.ORDER_RESTORE],
  customerPayments: [PERMISSIONS.FINANCE_APPROVE, PERMISSIONS.CUSTOMER_WRITE],
  supplierPayments: [PERMISSIONS.SUPPLIER_READ],
  batchSettle: [PERMISSIONS.SUPPLIER_READ],
  accountBalances: [PERMISSIONS.FINANCE_APPROVE],
  review: [PERMISSIONS.FINANCE_APPROVE],
  reports: [PERMISSIONS.FINANCE_APPROVE],
  statistics: [PERMISSIONS.ORDER_READ],
  leads: [PERMISSIONS.CUSTOMER_WRITE],
  leadsSettings: [PERMISSIONS.SETTINGS_MANAGE],
  regions: [PERMISSIONS.ROUTE_WRITE],
  suppliers: [PERMISSIONS.SUPPLIER_WRITE, PERMISSIONS.FINANCE_APPROVE],
  routes: [PERMISSIONS.ROUTE_WRITE],
  customers: [PERMISSIONS.CUSTOMER_WRITE, PERMISSIONS.FINANCE_APPROVE],
  productCategories: [PERMISSIONS.ROUTE_WRITE],
  customerRecycle: [PERMISSIONS.CUSTOMER_RESTORE],
  customerSources: [PERMISSIONS.CUSTOMER_WRITE],
  localTours: [PERMISSIONS.SUPPLIER_WRITE],
  travelResources: [PERMISSIONS.SUPPLIER_WRITE],
  guideSchedule: [PERMISSIONS.GUIDE_WRITE],
  guideFundRecords: [PERMISSIONS.GUIDE_WRITE, PERMISSIONS.FINANCE_APPROVE],
  auditLogs: [PERMISSIONS.AUDIT_READ],
  settings: [PERMISSIONS.SETTINGS_MANAGE],
  users: [PERMISSIONS.MEMBER_MANAGE],
  roles: [PERMISSIONS.SETTINGS_MANAGE],
  personal: [],
} as const satisfies Record<string, readonly Permission[]>;

export type PageAccessKey = keyof typeof PAGE_ACCESS;

const PAGE_PATH_ACCESS: Readonly<Record<string, PageAccessKey>> = {
  '': 'dashboard',
  '/': 'dashboard',
  '/account-balances': 'accountBalances',
  '/audit-logs': 'auditLogs',
  '/basic': 'personal',
  '/business': 'personal',
  '/business/analytics': 'personal',
  '/business/finance': 'personal',
  '/business/local': 'personal',
  '/business/trade': 'personal',
  '/calendar': 'orders',
  '/config/company': 'personal',
  '/crm': 'personal',
  '/customer/leads': 'personal',
  '/customer/list': 'personal',
  '/customer/recycle': 'personal',
  '/customer/sources': 'personal',
  '/customer-payments': 'customerPayments',
  '/customer-payments/create': 'customerPayments',
  '/customers': 'customers',
  '/customers/recycle': 'customerRecycle',
  '/customers/sources': 'customerSources',
  '/docs': 'personal',
  '/docs/changelog': 'personal',
  '/finance/applications': 'personal',
  '/finance/balances': 'personal',
  '/finance/receipts': 'personal',
  '/finance/settlements': 'personal',
  '/guide-fund-records': 'guideFundRecords',
  '/guide-schedule': 'guideSchedule',
  '/leads': 'leads',
  '/leads/list': 'leads',
  '/leads/pool': 'leads',
  '/leads/settings': 'leadsSettings',
  '/leads/trash': 'leads',
  '/local-tours': 'localTours',
  '/local-tours/registrations': 'localTours',
  '/operations/audit': 'personal',
  '/operations/reports': 'personal',
  '/orders': 'orders',
  '/orders/create': 'createOrder',
  '/orders/create?business_type=local_tour': 'createLocalTour',
  '/orders/recycle': 'orderRecycle',
  '/product-categories': 'productCategories',
  '/profile': 'personal',
  '/regions': 'regions',
  '/reports': 'reports',
  '/review': 'review',
  '/review/trash': 'review',
  '/roles': 'roles',
  '/routes': 'routes',
  '/settings/approval': 'settings',
  '/settings/attachments': 'settings',
  '/settings/company': 'settings',
  '/settings/customer-sources': 'settings',
  '/settings/departure-cities': 'settings',
  '/settings/operation': 'settings',
  '/settings/order': 'settings',
  '/settings/password': 'personal',
  '/settings/payment-methods': 'settings',
  '/settings/route-types': 'settings',
  '/settings/supplier-types': 'settings',
  '/settings/tour-options': 'settings',
  '/statistics': 'statistics',
  '/supplier-payments': 'supplierPayments',
  '/supplier-payments/batch-settle': 'batchSettle',
  '/supplier-payments/create': 'supplierPayments',
  '/suppliers': 'suppliers',
  '/system': 'personal',
  '/system/settings': 'personal',
  '/trade/group-tours': 'personal',
  '/trade/orders': 'personal',
  '/trade/routes': 'personal',
  '/trade/suppliers': 'personal',
  '/trade/tourists': 'personal',
  '/travel-resources': 'travelResources',
  '/users': 'users',
  '/workbench': 'personal',
};

const EXACT_TARGET_ACCESS: Readonly<Record<string, PageAccessKey>> = {
  '/orders/create?business_type=local_tour': 'createLocalTour',
};

export function accessKeyForTarget(target: string): PageAccessKey | undefined {
  const clean = (target.split('#')[0] ?? '').trim();
  const exact = EXACT_TARGET_ACCESS[clean];
  if (exact) return exact;
  const path = clean.split('?')[0] || '/';
  return PAGE_PATH_ACCESS[path];
}

export function accessKeyForLocation(
  path: string,
  query?: Record<string, unknown>,
): PageAccessKey | undefined {
  if (path === '/orders/create' && query?.business_type === 'local_tour') {
    return 'createLocalTour';
  }
  return PAGE_PATH_ACCESS[path];
}

/** 当前角色在 `ROLE_AUTHORIZATION` 中拿到的权限码集合（与页面 canRead/canWrite 同一矩阵）。 */
export function permissionsForRole(
  role: AuthRole | null | undefined,
): readonly Permission[] {
  return role ? authorizationForRole(role).permissions : [];
}

export function hasAnyPermission(
  granted: readonly Permission[],
  required: readonly Permission[],
): boolean {
  return required.length === 0 || required.some((permission) => granted.includes(permission));
}

/** 菜单/快捷入口/工作台链接的可见性判断（支持带 query 的菜单目标）。 */
export function canAccessTarget(
  target: string,
  granted: readonly Permission[],
): boolean {
  const key = accessKeyForTarget(target);
  if (!key) return true;
  return hasAnyPermission(granted, PAGE_ACCESS[key]);
}

/** 路由守卫使用：按 path + query 判断地址是否允许当前权限集合访问。 */
export function canAccessLocation(
  path: string,
  query: Record<string, unknown> | undefined,
  granted: readonly Permission[],
): boolean {
  const key = accessKeyForLocation(path, query);
  if (!key) return true;
  return hasAnyPermission(granted, PAGE_ACCESS[key]);
}
