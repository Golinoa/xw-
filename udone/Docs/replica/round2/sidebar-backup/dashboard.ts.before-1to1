import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 工作台组：仪表盘。目标站把 CRM 管理和审核工作台也放在这一组。 */
const routes: RouteRecordRaw[] = [
  {
    component: () => import('#/views/workbench/index.vue'),
    meta: { affixTab: true, hideInMenu: false, icon: 'lucide:layout-dashboard', order: 1, title: $t('shell.menu.dashboard') },
    name: 'Dashboard',
    path: '',
  },
];

export default routes;
