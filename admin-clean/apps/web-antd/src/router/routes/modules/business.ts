import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/**
 * 业务导航组：与目标站左侧第一组同序。
 *
 * 父路径 `/business` 只用来分组，子路由一律写绝对路径——地址栏显示的是
 * `/orders`、`/customer-payments` 这类目标站真实 URL，不带分组前缀。
 */
const routes: RouteRecordRaw[] = [
  {
    meta: {
      icon: 'lucide:briefcase',
      order: 2,
      title: $t('shell.nav.business'),
    },
    name: 'Business',
    path: '/business',
    children: [
      {
        component: () => import('#/views/trade/order/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:file-text',
          order: 1,
          title: $t('shell.menu.orders'),
        },
        name: 'Orders',
        path: '/orders',
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:hand-coins',
          order: 2,
          title: $t('shell.menu.customerPayments'),
        },
        name: 'CustomerPayments',
        path: '/customer-payments',
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:receipt',
          order: 3,
          title: $t('shell.menu.supplierPayments'),
        },
        name: 'SupplierPayments',
        path: '/supplier-payments',
      },
      {
        component: () => import('#/views/finance/settlements/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:scale',
          order: 4,
          title: $t('shell.menu.batchSettle'),
        },
        name: 'BatchSettle',
        path: '/supplier-payments/batch-settle',
      },
      {
        component: () => import('#/views/finance/balances/index.vue'),
        meta: {
          icon: 'lucide:banknote',
          order: 5,
          title: $t('shell.menu.accountBalances'),
        },
        name: 'AccountBalances',
        path: '/account-balances',
      },
      {
        component: () => import('#/views/finance/applications/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:clipboard-check',
          order: 6,
          title: $t('shell.menu.review'),
        },
        name: 'Review',
        path: '/review',
      },
      {
        component: () => import('#/views/operations/reports/index.vue'),
        meta: {
          icon: 'lucide:bar-chart-3',
          order: 7,
          title: $t('shell.menu.reports'),
        },
        name: 'Reports',
        path: '/reports',
      },
      {
        component: () => import('#/views/crm/leads/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:funnel',
          order: 8,
          title: $t('shell.menu.leads'),
        },
        name: 'Leads',
        path: '/leads',
      },
    ],
  },
];

export default routes;
