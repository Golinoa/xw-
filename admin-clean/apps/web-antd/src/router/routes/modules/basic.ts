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
        // 回收站与来源管理是客户页的附属工具页：目标站把它们放在客户页内，
        // 本系统给它们独立地址（可收藏、可被旧链接跳转到），但不进左侧菜单。
        component: () => import('#/views/customer/recycle/index.vue'),
        meta: { hideInMenu: true, icon: 'lucide:trash-2', order: 40, title: $t('shell.menu.customerRecycle') },
        name: 'CustomerRecycle',
        path: '/customers/recycle',
      },
      {
        component: () => import('#/views/customer/sources/index.vue'),
        meta: { hideInMenu: true, icon: 'lucide:git-branch', order: 41, title: $t('shell.menu.customerSources') },
        name: 'CustomerSources',
        path: '/customers/sources',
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
