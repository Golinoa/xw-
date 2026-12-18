import type { Permission } from '@erp/contracts';

import {
  FINANCE_APPLICATION_STATUSES,
  ORDER_ACTIONS,
  ORDER_STATUSES,
  PERMISSIONS,
} from '@erp/contracts';

/**
 * 使用帮助页的纯逻辑。
 *
 * 内容全部来自代码仓里能核验的东西：路径取自 src/router/routes/modules/*.ts，
 * 状态与动作取自 @erp/contracts 的枚举。配套测试会真的去读路由源文件与 shell 语言包
 * 做交叉校验——帮助页最怕的不是写得少，是写了个不存在的路径或状态。
 */

export interface DocNavItem {
  /** 左侧菜单图标值不需要文档，这里只留路径与菜单文案键。 */
  menuKey: string;
  path: string;
  readPermission?: Permission;
  writePermission?: Permission;
}

/**
 * 页面导航表，顺序与左侧菜单一致（基础数据 → 客户 → 业务 → 系统）。
 *
 * 只列菜单里真实存在的页面：legacy.ts 里的旧路径是重定向，不算入口。
 */
export const DOC_NAV: readonly DocNavItem[] = [
  { menuKey: 'shell.menu.dashboard', path: '/' },
  { menuKey: 'shell.menu.regions', path: '/regions', readPermission: PERMISSIONS.ROUTE_READ },
  { menuKey: 'shell.menu.suppliers', path: '/suppliers', readPermission: PERMISSIONS.SUPPLIER_READ, writePermission: PERMISSIONS.SUPPLIER_WRITE },
  { menuKey: 'shell.menu.tourRoutes', path: '/routes', readPermission: PERMISSIONS.ROUTE_READ, writePermission: PERMISSIONS.ROUTE_WRITE },
  { menuKey: 'shell.menu.customers', path: '/customers', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.CUSTOMER_WRITE },
  // 客户页的附属工具页：路由存在、可直达，但不进左侧菜单，因此排在客户页之后。
  { menuKey: 'shell.menu.customerRecycle', path: '/customers/recycle', readPermission: PERMISSIONS.CUSTOMER_RESTORE },
  { menuKey: 'shell.menu.customerSources', path: '/customers/sources', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.CUSTOMER_WRITE },
  { menuKey: 'shell.menu.auditLogs', path: '/audit-logs', readPermission: PERMISSIONS.AUDIT_READ },
  { menuKey: 'shell.menu.leads', path: '/leads', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.CUSTOMER_WRITE },
  { menuKey: 'shell.menu.leadsList', path: '/leads/list', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.CUSTOMER_WRITE },
  { menuKey: 'shell.menu.reviewTrash', path: '/review/trash', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.FINANCE_WRITE },
  { menuKey: 'shell.menu.leadsPool', path: '/leads/pool', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.CUSTOMER_WRITE },
  { menuKey: 'shell.menu.leadsTrash', path: '/leads/trash', readPermission: PERMISSIONS.CUSTOMER_RESTORE },
  { menuKey: 'shell.menu.leadsSettings', path: '/leads/settings', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.CUSTOMER_WRITE },
  { menuKey: 'shell.menu.orders', path: '/orders', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.createOrder', path: '/orders/create', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.createLocalTour', path: '/orders/create?business_type=local_tour', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.orderCalendar', path: '/calendar', readPermission: PERMISSIONS.ORDER_READ },
  { menuKey: 'shell.menu.orderRecycle', path: '/orders/recycle', readPermission: PERMISSIONS.ORDER_RESTORE },
  { menuKey: 'shell.menu.localTours', path: '/local-tours', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.registrations', path: '/local-tours/registrations', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.travelResources', path: '/travel-resources', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.guideSchedule', path: '/guide-schedule', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.ORDER_WRITE },
  { menuKey: 'shell.menu.guideFundRecords', path: '/guide-fund-records', readPermission: PERMISSIONS.FINANCE_WRITE },
  { menuKey: 'shell.menu.customerPayments', path: '/customer-payments', readPermission: PERMISSIONS.ORDER_READ, writePermission: PERMISSIONS.FINANCE_WRITE },
  { menuKey: 'shell.menu.supplierPayments', path: '/supplier-payments', readPermission: PERMISSIONS.SUPPLIER_READ, writePermission: PERMISSIONS.FINANCE_WRITE },
  { menuKey: 'shell.menu.batchSettle', path: '/supplier-payments/batch-settle', readPermission: PERMISSIONS.SUPPLIER_READ, writePermission: PERMISSIONS.FINANCE_WRITE },
  { menuKey: 'shell.menu.accountBalances', path: '/account-balances', readPermission: PERMISSIONS.FINANCE_WRITE },
  { menuKey: 'shell.menu.review', path: '/review', readPermission: PERMISSIONS.FINANCE_WRITE, writePermission: PERMISSIONS.FINANCE_APPROVE },
  { menuKey: 'shell.menu.reports', path: '/reports', readPermission: PERMISSIONS.ORDER_READ },
  { menuKey: 'shell.menu.statistics', path: '/statistics', readPermission: PERMISSIONS.ORDER_READ },
  { menuKey: 'shell.menu.companySettings', path: '/settings/company', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.attachments', path: '/settings/attachments', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.operationSecurity', path: '/settings/operation', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.paymentMethods', path: '/settings/payment-methods', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.routeTypes', path: '/settings/route-types', readPermission: PERMISSIONS.ROUTE_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.supplierTypes', path: '/settings/supplier-types', readPermission: PERMISSIONS.SUPPLIER_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.departureCities', path: '/settings/departure-cities', readPermission: PERMISSIONS.ROUTE_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.customerSources', path: '/settings/customer-sources', readPermission: PERMISSIONS.CUSTOMER_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  // 审批流读对所有成员开放（申请人要知道过几级），写需要 settings.manage，所以 read 用 organization.read。
  { menuKey: 'shell.menu.approvalSettings', path: '/settings/approval', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.orderSettings', path: '/settings/order', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.tourOptions', path: '/settings/tour-options', readPermission: PERMISSIONS.ROUTE_READ, writePermission: PERMISSIONS.SETTINGS_MANAGE },
  { menuKey: 'shell.menu.users', path: '/users', readPermission: PERMISSIONS.ORGANIZATION_READ, writePermission: PERMISSIONS.MEMBER_MANAGE },
  { menuKey: 'shell.menu.roles', path: '/roles', readPermission: PERMISSIONS.ORGANIZATION_READ },
  { menuKey: 'shell.menu.password', path: '/settings/password' },
  // 个人资料页从右上角头像进入，不在左侧菜单里，但它是真实页面，帮助页要能搜到。
  { menuKey: 'shell.menu.profile', path: '/profile' },
  { menuKey: 'shell.menu.docs', path: '/docs' },
  { menuKey: 'shell.menu.changelog', path: '/docs/changelog' },
];

export interface DocEnumRow {
  labelKey: string;
  value: string;
}

const ORDER_STATUS_LABEL_KEYS: Record<string, string> = {
  active: 'basic-system.docs.statusActive',
  booking: 'basic-system.docs.statusBooking',
  cancelled: 'basic-system.docs.statusCancelled',
  completed: 'basic-system.docs.statusCompleted',
};

const ORDER_ACTION_LABEL_KEYS: Record<string, string> = {
  cancel: 'basic-system.docs.actionCancel',
  confirm: 'basic-system.docs.actionConfirm',
  lock: 'basic-system.docs.actionLock',
  restore: 'basic-system.docs.actionRestore',
  revert: 'basic-system.docs.actionRevert',
  unlock: 'basic-system.docs.actionUnlock',
};

const FINANCE_STATUS_LABEL_KEYS: Record<string, string> = {
  approved: 'basic-system.docs.appApproved',
  pending: 'basic-system.docs.appPending',
  rejected: 'basic-system.docs.appRejected',
  withdrawn: 'basic-system.docs.appWithdrawn',
};

/** 状态/动作枚举文档行；顺序照契约枚举，文案键由上面的映射给出。 */
function toRows(
  values: readonly string[],
  labels: Record<string, string>,
  fallbackKey: string,
): DocEnumRow[] {
  /* v8 ignore next 1 -- 三张 LABEL_KEYS 表覆盖契约里的全部枚举值（测试已断言无值落到兜底），labels[value] 必然命中；`?? fallbackKey` 的右分支语言层面不可达 */
  return values.map((value) => ({ labelKey: labels[value] ?? fallbackKey, value }));
}

export function orderStatusRows(): DocEnumRow[] {
  return toRows(ORDER_STATUSES, ORDER_STATUS_LABEL_KEYS, 'basic-system.docs.colStatusLabel');
}

export function orderActionRows(): DocEnumRow[] {
  return toRows(ORDER_ACTIONS, ORDER_ACTION_LABEL_KEYS, 'basic-system.docs.colActionLabel');
}

export function financeStatusRows(): DocEnumRow[] {
  return toRows(
    FINANCE_APPLICATION_STATUSES,
    FINANCE_STATUS_LABEL_KEYS,
    'basic-system.docs.colLabel',
  );
}

/** 数据范围文案（角色权限页与帮助页共用同一套语义，但键各自独立，避免跨页耦合）。 */
export function dataScopeKey(scope: 'all' | 'own'): string {
  return scope === 'all' ? 'basic-system.docs.dataScopeAll' : 'basic-system.docs.dataScopeOwn';
}

/** 导航行里没声明的权限一律显示占位符，不猜。 */
export function permissionCell(permission?: Permission): null | Permission {
  return permission ?? null;
}
