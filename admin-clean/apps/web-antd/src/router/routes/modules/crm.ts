import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** CRM 组：线索列表、公海、回收站、设置（目标站 KPI 里的独立导航组）。 */
const routes: RouteRecordRaw[] = [
  {
    meta: {
      icon: 'lucide:funnel',
      order: 5,
      title: $t('shell.nav.crm'),
    },
    name: 'Crm',
    path: '/crm',
    children: [
      {
        component: () => import('#/views/crm/leads/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:list-filter',
          order: 1,
          title: $t('shell.menu.leads'),
        },
        name: 'Leads',
        path: '/leads',
      },
      {
        component: () => import('#/views/crm/leads/pool/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:waves',
          order: 2,
          title: $t('shell.menu.leadsPool'),
        },
        name: 'LeadsPool',
        path: '/leads/pool',
      },
      {
        component: () => import('#/views/crm/leads/trash/index.vue'),
        meta: {
          fullPathKey: false,
          icon: 'lucide:trash-2',
          order: 3,
          title: $t('shell.menu.leadsTrash'),
        },
        name: 'LeadsTrash',
        path: '/leads/trash',
      },
      {
        component: () => import('#/views/crm/leads/settings/index.vue'),
        meta: {
          icon: 'lucide:sliders-horizontal',
          order: 4,
          title: $t('shell.menu.leadsSettings'),
        },
        name: 'LeadsSettings',
        path: '/leads/settings',
      },
    ],
  },
];

export default routes;
