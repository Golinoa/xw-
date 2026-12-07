import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 系统组：公司设置、审批配置、订单设置、用户、角色权限、修改密码、使用帮助、更新记录。 */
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
      {
        component: () => import('#/views/settings/approval/index.vue'),
        meta: { icon: 'lucide:list-checks', order: 2, title: $t('shell.menu.approvalSettings') },
        name: 'ApprovalSettings',
        path: '/settings/approval',
      },
      {
        component: () => import('#/views/settings/order/index.vue'),
        meta: { icon: 'lucide:clipboard-list', order: 3, title: $t('shell.menu.orderSettings') },
        name: 'OrderSettings',
        path: '/settings/order',
      },
      {
        component: () => import('#/views/users/index.vue'),
        meta: { icon: 'lucide:user-cog', order: 4, title: $t('shell.menu.users') },
        name: 'Users',
        path: '/users',
      },
      {
        component: () => import('#/views/roles/index.vue'),
        meta: { icon: 'lucide:shield-check', order: 5, title: $t('shell.menu.roles') },
        name: 'Roles',
        path: '/roles',
      },
      {
        component: () => import('#/views/settings/password/index.vue'),
        meta: {
          hideInTab: true,
          icon: 'lucide:key-round',
          order: 6,
          title: $t('shell.menu.password'),
        },
        name: 'ChangePassword',
        path: '/settings/password',
      },
      {
        component: () => import('#/views/docs/index.vue'),
        meta: { icon: 'lucide:book-open', order: 7, title: $t('shell.menu.docs') },
        name: 'Docs',
        path: '/docs',
      },
      {
        component: () => import('#/views/docs/changelog/index.vue'),
        meta: { icon: 'lucide:history', order: 8, title: $t('shell.menu.changelog') },
        name: 'DocsChangelog',
        path: '/docs/changelog',
      },
    ],
  },
];

export default routes;
