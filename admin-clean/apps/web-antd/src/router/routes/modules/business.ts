import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 目标站分组：审核工作台、散拼业务、地接业务、财务管理、数据分析；/business 仅作历史 IA 锚点。 */
const routes: RouteRecordRaw[] = [
  {
    meta: { hideInMenu: true, icon: 'lucide:briefcase', order: 2, title: $t('shell.nav.business') },
    name: 'Business',
    path: '/business',
    children: [],
  },
  {
    component: () => import('#/views/finance/applications/index.vue'),
    meta: { fullPathKey: false, icon: 'lucide:clipboard-check', order: 3, title: $t('shell.menu.review') },
    name: 'Review',
    path: '/review',
  },
  {
    component: () => import('#/views/finance/applications/trash.vue'),
    meta: {
      fullPathKey: false,
      hideInMenu: true,
      icon: 'lucide:trash-2',
      order: 3.1,
      title: $t('shell.menu.reviewTrash'),
    },
    name: 'ReviewTrash',
    path: '/review/trash',
  },
  {
    meta: { icon: 'lucide:file-plus', order: 4, title: $t('shell.nav.trade') },
    name: 'TradeGroup',
    path: '/business/trade',
    redirect: '/orders/create',
    children: [
      {
        component: () => import('#/views/orders/create/index.vue'),
        meta: { hideInTab: true, icon: 'lucide:file-plus', order: 1, title: $t('shell.menu.createOrder') },
        name: 'CreateOrder',
        path: '/orders/create',
      },
      {
        component: () => import('#/views/trade/order/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:file-text', order: 2, title: $t('shell.menu.orders') },
        name: 'Orders',
        path: '/orders',
      },
    ],
  },
  {
    meta: { icon: 'lucide:bus', order: 5, title: $t('shell.nav.customer') },
    name: 'LocalGroup',
    path: '/business/local',
    redirect: '/orders/create?business_type=local_tour',
    children: [
      {
        component: () => import('#/views/orders/create/index.vue'),
        meta: { hideInTab: true, icon: 'lucide:file-plus', order: 1, title: $t('shell.menu.createLocalTour') },
        name: 'CreateLocalTour',
        path: '/orders/create?business_type=local_tour',
      },
      {
        component: () => import('#/views/local-tours/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:bus', order: 2, title: $t('shell.menu.localTours') },
        name: 'LocalTours',
        path: '/local-tours',
      },
      {
        component: () => import('#/views/local-tours/registrations/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:user-check', order: 3, title: $t('shell.menu.registrations') },
        name: 'LocalTourRegistrations',
        path: '/local-tours/registrations',
      },
      {
        component: () => import('#/views/travel-resources/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:package-search', order: 4, title: $t('shell.menu.travelResources') },
        name: 'TravelResources',
        path: '/travel-resources',
      },
      {
        component: () => import('#/views/guide-schedule/index.vue'),
        meta: { icon: 'lucide:calendar-clock', order: 5, title: $t('shell.menu.guideSchedule') },
        name: 'GuideSchedule',
        path: '/guide-schedule',
      },
      {
        component: () => import('#/views/guide-fund-records/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:wallet-cards', order: 6, title: $t('shell.menu.guideFundRecords') },
        name: 'GuideFundRecords',
        path: '/guide-fund-records',
      },
    ],
  },
  {
    meta: { icon: 'lucide:wallet', order: 6, title: $t('shell.nav.finance') },
    name: 'FinanceGroup',
    path: '/business/finance',
    redirect: '/customer-payments',
    children: [
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:hand-coins', order: 1, title: $t('shell.menu.customerPayments') },
        name: 'CustomerPayments',
        path: '/customer-payments',
        props: { kind: 'receivable' },
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: { hideInMenu: true, hideInTab: true, icon: 'lucide:hand-coins', order: 1.1, title: $t('shell.menu.customerPayments') },
        name: 'CreateCustomerPayment',
        path: '/customer-payments/create',
        props: { autoApply: true },
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:receipt', order: 2, title: $t('shell.menu.supplierPayments') },
        name: 'SupplierPayments',
        path: '/supplier-payments',
        props: { kind: 'payable' },
      },
      {
        component: () => import('#/views/finance/receipts/index.vue'),
        meta: { hideInMenu: true, hideInTab: true, icon: 'lucide:receipt', order: 2.1, title: $t('shell.menu.supplierPayments') },
        name: 'CreateSupplierPayment',
        path: '/supplier-payments/create',
        props: { autoApply: true },
      },
      {
        component: () => import('#/views/finance/settlements/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:scale', order: 3, title: $t('shell.menu.batchSettle') },
        name: 'BatchSettle',
        path: '/supplier-payments/batch-settle',
      },
      {
        component: () => import('#/views/finance/balances/index.vue'),
        meta: { icon: 'lucide:banknote', order: 4, title: $t('shell.menu.accountBalances') },
        name: 'AccountBalances',
        path: '/account-balances',
      },
    ],
  },
  {
    meta: { icon: 'lucide:chart-no-axes-combined', order: 7, title: $t('shell.nav.ops') },
    name: 'AnalyticsGroup',
    path: '/business/analytics',
    redirect: '/reports',
    children: [
      {
        component: () => import('#/views/operations/reports/index.vue'),
        meta: { icon: 'lucide:bar-chart-3', order: 1, title: $t('shell.menu.reports') },
        name: 'Reports',
        path: '/reports',
      },
      {
        component: () => import('#/views/statistics/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:trophy', order: 2, title: $t('shell.menu.statistics') },
        name: 'Statistics',
        path: '/statistics',
      },
    ],
  },
  {
    component: () => import('#/views/order-calendar/index.vue'),
    meta: { hideInMenu: true, icon: 'lucide:calendar-days', order: 20, title: $t('shell.menu.orderCalendar') },
    name: 'OrderCalendar',
    path: '/calendar',
  },
  {
    component: () => import('#/views/order-recycle/index.vue'),
    meta: { hideInMenu: true, hideInTab: true, icon: 'lucide:trash-2', order: 30, title: $t('shell.menu.orderRecycle') },
    name: 'OrderRecycle',
    path: '/orders/recycle',
  },
];

export default routes;
