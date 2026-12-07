import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/**
 * 业务组：与目标站左侧第一组同序（仪表盘之后的全部业务导航）。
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
        component: () => import('#/views/orders/create/index.vue'),
        meta: {
          hideInTab: true,
          icon: 'lucide:file-plus',
          order: 2,
          title: $t('shell.menu.createOrder'),
        },
        name: 'CreateOrder',
        path: '/orders/create',
      },
      {
        component: () => import('#/views/order-calendar/index.vue'),
        meta: {
          icon: 'lucide:calendar-days',
          order: 3,
          title: $t('shell.menu.orderCalendar'),
        },
        name: 'OrderCalendar',
        path: '/calendar',
      },
      {
        component: () => import('#/views/local-tours/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:bus',
          order: 4,
          title: $t('shell.menu.localTours'),
        },
        name: 'LocalTours',
        path: '/local-tours',
      },
      {
        component: () => import('#/views/local-tours/registrations/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:user-check',
          order: 5,
          title: $t('shell.menu.registrations'),
        },
        name: 'LocalTourRegistrations',
        path: '/local-tours/registrations',
      },
      {
        component: () => import('#/views/travel-resources/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:package-search',
          order: 6,
          title: $t('shell.menu.travelResources'),
        },
        name: 'TravelResources',
        path: '/travel-resources',
      },
      {
        component: () => import('#/views/guide-schedule/index.vue'),
        meta: {
          icon: 'lucide:calendar-clock',
          order: 7,
          title: $t('shell.menu.guideSchedule'),
        },
        name: 'GuideSchedule',
        path: '/guide-schedule',
      },
      {
        component: () => import('#/views/guide-fund-records/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:wallet-cards',
          order: 8,
          title: $t('shell.menu.guideFundRecords'),
        },
        name: 'GuideFundRecords',
        path: '/guide-fund-records',
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:hand-coins',
          order: 9,
          title: $t('shell.menu.customerPayments'),
        },
        name: 'CustomerPayments',
        path: '/customer-payments',
        props: { kind: 'receivable' },
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:receipt',
          order: 10,
          title: $t('shell.menu.supplierPayments'),
        },
        name: 'SupplierPayments',
        path: '/supplier-payments',
        props: { kind: 'payable' },
      },
      {
        component: () => import('#/views/finance/settlements/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:scale',
          order: 11,
          title: $t('shell.menu.batchSettle'),
        },
        name: 'BatchSettle',
        path: '/supplier-payments/batch-settle',
      },
      {
        component: () => import('#/views/finance/balances/index.vue'),
        meta: {
          icon: 'lucide:banknote',
          order: 12,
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
          order: 13,
          title: $t('shell.menu.review'),
        },
        name: 'Review',
        path: '/review',
      },
      {
        component: () => import('#/views/operations/reports/index.vue'),
        meta: {
          icon: 'lucide:bar-chart-3',
          order: 14,
          title: $t('shell.menu.reports'),
        },
        name: 'Reports',
        path: '/reports',
      },
      {
        component: () => import('#/views/statistics/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:trophy',
          order: 15,
          title: $t('shell.menu.statistics'),
        },
        name: 'Statistics',
        path: '/statistics',
      },
      {
        // 回收站是订单页的附属工具页：给独立地址（可收藏、旧链接可跳），但不进左侧菜单。
        component: () => import('#/views/order-recycle/index.vue'),
        meta: {
          hideInMenu: true,
          hideInTab: true,
          icon: 'lucide:trash-2',
          order: 16,
          title: $t('shell.menu.orderRecycle'),
        },
        name: 'OrderRecycle',
        path: '/orders/recycle',
      },
    ],
  },
];

export default routes;
