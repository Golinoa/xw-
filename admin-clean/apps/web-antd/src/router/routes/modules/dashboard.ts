import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/**
 * 仪表盘：目标站把它放在根路径 `/`，登录后默认落在这里。
 *
 * 与旧版 `/workbench` 的差别是路径本身——验收清单第 1 条要求「登录后进入仪表盘」，
 * 直接输入 `/` 也要命中这一页。
 *
 * 这里写空字符串而不是 `'/'`，是 vue-router 的硬规则，不是风格选择：
 * 这条路由会被 `generateAccessible` 挂到 `Root`（path `/`）的 `children` 下，
 * 而子路由的 `/` 是**绝对路径**，直接输入 `/` 只会命中父记录 `Root`，
 * 这一页永远不会被匹配到（实验：父 `/` + 子 `/` → resolve('/') = Root）。
 * 空字符串是「继承父路径」的相对写法，`/` 才会解析成 `Root > Dashboard`，
 * 浏览器地址栏仍然是 `/`。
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
    path: '',
  },
];

export default routes;
