import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 基础资料组：地区、供应商、线路、客户、操作日志。 */
const routes: RouteRecordRaw[] = [
  {
    meta: {
      icon: 'lucide:database',
      order: 3,
      title: $t('shell.nav.basic'),
    },
    name: 'Basic',
    path: '/basic',
    children: [
      {
        component: () => import('#/views/regions/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:map-pinned',
          order: 1,
          title: $t('shell.menu.regions'),
        },
        name: 'Regions',
        path: '/regions',
      },
      {
        component: () => import('#/views/trade/suppliers/index.vue'),
        meta: { icon: 'lucide:truck', order: 2, title: $t('shell.menu.suppliers') },
        name: 'Suppliers',
        path: '/suppliers',
      },
      {
        component: () => import('#/views/trade/routes/index.vue'),
        meta: { icon: 'lucide:map', order: 3, title: $t('shell.menu.tourRoutes') },
        name: 'TourRoutes',
        path: '/routes',
      },
      {
        component: () => import('#/views/customer/list/index.vue'),
        meta: {
          // 客户列表把筛选、排序、页码写进查询串（可分享、可刷新还原）。
          // 页签按 path 去重，否则每翻一页都会多开一个页签。
          fullPathKey: false,
          icon: 'lucide:users-round',
          order: 4,
          title: $t('shell.menu.customers'),
        },
        name: 'Customers',
        path: '/customers',
      },
      {
        component: () => import('#/views/operations/audit/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:scroll-text',
          order: 5,
          title: $t('shell.menu.auditLogs'),
        },
        name: 'AuditLogs',
        path: '/audit-logs',
      },
    ],
  },
];

export default routes;
