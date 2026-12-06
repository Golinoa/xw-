import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/**
 * 仪表盘：目标站把它放在根路径 `/`，登录后默认落在这里。
 *
 * 与旧版 `/workbench` 的差别是路径本身——验收清单第 1 条要求「登录后进入仪表盘」，
 * 直接输入 `/` 也要命中这一页，所以路径必须是根路径而不是子路径。
 */
const routes: RouteRecordRaw[] = [
  {
    component: () => import('#/views/workbench/index.vue'),
    meta: {
      affixTab: true,
      hideInMenu: false,
      icon: 'lucide:layout-dashboard',
      order: 1,
      title: $t('shell.menu.dashboard'),
    },
    name: 'Dashboard',
    path: '/',
  },
];

export default routes;
