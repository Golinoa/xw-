import type { RouteRecordRaw } from 'vue-router';

/**
 * 旧路径重定向表。
 *
 * 这些路径是内部改版前的地址，已经不在菜单里，但**不能直接删**：
 * 1. 用户收藏夹、聊天记录里的链接还在用它们；
 * 2. 端到端用例以路径断言页面归属，删掉会让既有用例变成 404；
 * 3. 目标站 IA 只规定新地址，没有要求旧地址失效。
 *
 * 全部 hideInMenu，且只做 302 语义的路径跳转，不承载任何页面逻辑。
 */
const redirects: Array<{ from: string; name: string; to: string }> = [
  { from: '/workbench', name: 'LegacyWorkbench', to: '/' },
  { from: '/trade/orders', name: 'LegacyTradeOrders', to: '/orders' },
  { from: '/trade/suppliers', name: 'LegacyTradeSuppliers', to: '/suppliers' },
  { from: '/trade/routes', name: 'LegacyTradeRoutes', to: '/routes' },
  // 游客名单与散拼团在目标站是订单页内的子视图，不再有独立入口。
  { from: '/trade/tourists', name: 'LegacyTradeTourists', to: '/orders' },
  { from: '/trade/group-tours', name: 'LegacyGroupTours', to: '/orders' },
  { from: '/customer/list', name: 'LegacyCustomerList', to: '/customers' },
  { from: '/customer/recycle', name: 'LegacyCustomerRecycle', to: '/customers/recycle' },
  { from: '/customer/sources', name: 'LegacyCustomerSources', to: '/customers/sources' },
  { from: '/customer/leads', name: 'LegacyCrmLeads', to: '/leads' },
  { from: '/finance/receipts', name: 'LegacyFinanceReceipts', to: '/customer-payments' },
  { from: '/finance/balances', name: 'LegacyFinanceBalances', to: '/account-balances' },
  { from: '/finance/applications', name: 'LegacyFinanceApplications', to: '/review' },
  { from: '/finance/settlements', name: 'LegacyFinanceSettlements', to: '/supplier-payments/batch-settle' },
  { from: '/operations/reports', name: 'LegacyOpsReports', to: '/reports' },
  { from: '/operations/audit', name: 'LegacyOpsAudit', to: '/audit-logs' },
  // 通知没有独立页面：目标站把它做成顶栏抽屉。
  { from: '/operations/notifications', name: 'LegacyOpsNotifications', to: '/' },
  { from: '/config/company', name: 'LegacyConfigCompany', to: '/settings/company' },
];

const routes: RouteRecordRaw[] = redirects.map(({ from, name, to }) => ({
  meta: {
    hideInBreadcrumb: true,
    hideInMenu: true,
    hideInTab: true,
    title: 'redirect',
  },
  name,
  path: from,
  redirect: to,
}));

export default routes;
