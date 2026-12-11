import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** CRM 管理：可见入口 /leads，附带页保留历史地址但不占主菜单。 */
const routes: RouteRecordRaw[] = [
  {
    component: () => import('#/views/crm/leads/index.vue'),
    meta: { fullPathKey: false, icon: 'lucide:funnel', order: 2, title: $t('shell.nav.crm') },
    name: 'Leads',
    path: '/leads',
  },
  {
    component: () => import('#/views/crm/leads/list/index.vue'),
    meta: {
      fullPathKey: false,
      hideInMenu: true,
      icon: 'lucide:list',
      order: 3,
      title: $t('shell.menu.leadsList'),
    },
    name: 'LeadsList',
    path: '/leads/list',
  },
  {
    meta: { hideInMenu: true, icon: 'lucide:funnel', order: 20, title: $t('shell.nav.crm') },
    name: 'Crm',
    path: '/crm',
    children: [
      {
        component: () => import('#/views/crm/leads/pool/index.vue'),
        meta: {
          fullPathKey: false,
          hideInMenu: true,
          icon: 'lucide:waves',
          order: 20,
          title: $t('shell.menu.leadsPool'),
        },
        name: 'LeadsPool',
        path: '/leads/pool',
      },
      {
        component: () => import('#/views/crm/leads/trash/index.vue'),
        meta: {
          fullPathKey: false,
          hideInMenu: true,
          icon: 'lucide:trash-2',
          order: 21,
          title: $t('shell.menu.leadsTrash'),
        },
        name: 'LeadsTrash',
        path: '/leads/trash',
      },
      {
        component: () => import('#/views/crm/leads/settings/index.vue'),
        meta: {
          hideInMenu: true,
          icon: 'lucide:sliders-horizontal',
          order: 22,
          title: $t('shell.menu.leadsSettings'),
        },
        name: 'LeadsSettings',
        path: '/leads/settings',
      },
    ],
  },
];

export default routes;
