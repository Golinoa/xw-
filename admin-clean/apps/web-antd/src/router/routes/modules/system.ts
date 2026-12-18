import type { RouteRecordRaw } from 'vue-router';

import { $t } from '#/locales';

/** 系统设置：一级四项，二级设置页按目标站顺序落到同一个配置页。 */
const routes: RouteRecordRaw[] = [
  {
    meta: { icon: 'lucide:settings', order: 9, title: $t('shell.nav.system') },
    name: 'System',
    path: '/system',
    children: [
      {
        component: () => import('#/views/operations/audit/index.vue'),
        meta: { fullPathKey: false, icon: 'lucide:scroll-text', order: 1, title: $t('shell.menu.auditLogs') },
        name: 'AuditLogs',
        path: '/audit-logs',
      },
      {
        meta: { icon: 'lucide:settings-2', order: 2, title: $t('shell.menu.systemSettings') },
        name: 'SystemSettings',
        path: '/system/settings',
        redirect: '/settings/company',
        children: [
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:building-2', order: 1, title: $t('shell.menu.companySettings') },
            name: 'CompanySettings',
            path: '/settings/company',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:paperclip', order: 2, title: $t('shell.menu.attachments') },
            name: 'AttachmentSettings',
            path: '/settings/attachments',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:shield', order: 3, title: $t('shell.menu.operationSecurity') },
            name: 'OperationSettings',
            path: '/settings/operation',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:credit-card', order: 4, title: $t('shell.menu.paymentMethods') },
            name: 'PaymentMethodSettings',
            path: '/settings/payment-methods',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:map', order: 5, title: $t('shell.menu.routeTypes') },
            name: 'RouteTypeSettings',
            path: '/settings/route-types',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:truck', order: 6, title: $t('shell.menu.supplierTypes') },
            name: 'SupplierTypeSettings',
            path: '/settings/supplier-types',
          },
          {
            component: () => import('#/views/settings/approval/index.vue'),
            meta: { icon: 'lucide:list-checks', order: 7, title: $t('shell.menu.approvalSettings') },
            name: 'ApprovalSettings',
            path: '/settings/approval',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:map-pin', order: 8, title: $t('shell.menu.departureCities') },
            name: 'DepartureCitySettings',
            path: '/settings/departure-cities',
          },
          {
            component: () => import('#/views/customer/sources/index.vue'),
            meta: { icon: 'lucide:git-branch', order: 9, title: $t('shell.menu.customerSources') },
            name: 'CustomerSourceSettings',
            path: '/settings/customer-sources',
          },
          {
            component: () => import('#/views/settings/order/index.vue'),
            meta: { icon: 'lucide:clipboard-list', order: 10, title: $t('shell.menu.orderSettings') },
            name: 'OrderSettings',
            path: '/settings/order',
          },
          {
            component: () => import('#/views/config/company/index.vue'),
            meta: { icon: 'lucide:bus', order: 11, title: $t('shell.menu.tourOptions') },
            name: 'TourOptionSettings',
            path: '/settings/tour-options',
          },
        ],
      },
      {
        component: () => import('#/views/users/index.vue'),
        meta: { icon: 'lucide:user-cog', order: 3, title: $t('shell.menu.users') },
        name: 'Users',
        path: '/users',
      },
      {
        component: () => import('#/views/roles/index.vue'),
        meta: { icon: 'lucide:shield-check', order: 4, title: $t('shell.menu.roles') },
        name: 'Roles',
        path: '/roles',
      },
      {
        component: () => import('#/views/settings/password/index.vue'),
        meta: { hideInMenu: true, hideInTab: true, icon: 'lucide:key-round', order: 20, title: $t('shell.menu.password') },
        name: 'ChangePassword',
        path: '/settings/password',
      },
      {
        /* 个人资料与修改密码同层：都不进侧栏（账号下拉是入口），但保留独立 URL，
           这样侧栏「个人资料」和右上角账号菜单指向同一页，刷新也不会丢。 */
        component: () => import('#/views/profile/index.vue'),
        meta: { hideInMenu: true, icon: 'lucide:user-round', order: 19, title: $t('shell.menu.profile') },
        name: 'Profile',
        path: '/profile',
      },
      {
        component: () => import('#/views/docs/index.vue'),
        meta: { hideInMenu: true, icon: 'lucide:book-open', order: 21, title: $t('shell.menu.docs') },
        name: 'Docs',
        path: '/docs',
      },
      {
        component: () => import('#/views/docs/changelog/index.vue'),
        meta: { hideInMenu: true, icon: 'lucide:history', order: 22, title: $t('shell.menu.changelog') },
        name: 'DocsChangelog',
        path: '/docs/changelog',
      },
    ],
  },
];

export default routes;
