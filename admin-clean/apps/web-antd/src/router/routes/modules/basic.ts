import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 基础数据：地区管理、供应商管理、线路管理、客户管理。 */
const routes: RouteRecordRaw[] = [
  {
    meta: { icon: 'lucide:database', order: 8, title: $t('shell.nav.basic') },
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
          fullPathKey: false,
          icon: 'lucide:users-round',
          order: 4,
          title: $t('shell.menu.customers'),
        },
        name: 'Customers',
        path: '/customers',
      },
      {
        component: () => import('#/views/travel-resources/product-categories/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:tags',
          order: 5,
          title: $t('shell.menu.productCategories'),
        },
        name: 'ProductCategories',
        path: '/product-categories',
      },
      {
        component: () => import('#/views/customer/recycle/index.vue'),
        meta: {
          hideInMenu: true,
          icon: 'lucide:trash-2',
          order: 40,
          title: $t('shell.menu.customerRecycle'),
        },
        name: 'CustomerRecycle',
        path: '/customers/recycle',
      },
      {
        component: () => import('#/views/customer/sources/index.vue'),
        meta: {
          hideInMenu: true,
          icon: 'lucide:git-branch',
          order: 41,
          title: $t('shell.menu.customerSources'),
        },
        name: 'CustomerSources',
        path: '/customers/sources',
      },
    ],
  },
];

export default routes;
