import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 系统组：公司设置、用户、角色权限。 */
const routes: RouteRecordRaw[] = [
  {
    meta: {
      icon: 'lucide:settings',
      order: 4,
      title: $t('shell.nav.system'),
    },
    name: 'System',
    path: '/system',
    children: [
      {
        component: () => import('#/views/config/company/index.vue'),
        meta: { icon: 'lucide:building-2', order: 1, title: $t('shell.menu.companySettings') },
        name: 'CompanySettings',
        path: '/settings/company',
      },
    ],
  },
];

export default routes;
