import type { RouteRecordRaw } from 'vue-router';

import { OPS_PERMISSION } from '#/constants/permissions';
import { $t } from '#/locales';

/**
 * 运营报表（域：reports）。
 *
 * 四条报表分别对应后端 `udone/apps/api/src/modules/ops/reports/routes.ts`：
 * - 应收报表：receivable.read
 * - 临期权益：entitlement.read
 * - 租户同步失败：tenant.read
 * - 部署版本分布：deployment.read
 *
 * 每个叶子路由只声明自己那一个动作码，互不借权（OR 语义，不串域）。
 */
const routes: RouteRecordRaw[] = [
  {
    meta: {
      authority: [
        OPS_PERMISSION.RECEIVABLE_READ,
        OPS_PERMISSION.ENTITLEMENT_READ,
        OPS_PERMISSION.TENANT_READ,
        OPS_PERMISSION.DEPLOYMENT_READ,
      ],
      icon: 'lucide:bar-chart-3',
      order: 12,
      title: $t('ops-shell.nav.reports'),
    },
    name: 'Reports',
    path: '/reports',
    children: [
      {
        component: () => import('#/views/ops/reports/receivables.vue'),
        meta: {
          authority: [OPS_PERMISSION.RECEIVABLE_READ],
          icon: 'lucide:receipt-text',
          order: 1,
          title: $t('ops-shell.menu.reportsReceivables'),
        },
        name: 'ReportsReceivables',
        path: '/reports/receivables',
      },
      {
        component: () =>
          import('#/views/ops/reports/expiring-entitlements.vue'),
        meta: {
          authority: [OPS_PERMISSION.ENTITLEMENT_READ],
          icon: 'lucide:hourglass',
          order: 2,
          title: $t('ops-shell.menu.reportsExpiringEntitlements'),
        },
        name: 'ReportsExpiringEntitlements',
        path: '/reports/expiring-entitlements',
      },
      {
        component: () => import('#/views/ops/reports/tenant-sync-failures.vue'),
        meta: {
          authority: [OPS_PERMISSION.TENANT_READ],
          icon: 'lucide:refresh-cw-off',
          order: 3,
          title: $t('ops-shell.menu.reportsTenantSyncFailures'),
        },
        name: 'ReportsTenantSyncFailures',
        path: '/reports/tenant-sync-failures',
      },
      {
        component: () => import('#/views/ops/reports/deployment-versions.vue'),
        meta: {
          authority: [OPS_PERMISSION.DEPLOYMENT_READ],
          icon: 'lucide:layers',
          order: 4,
          title: $t('ops-shell.menu.reportsDeploymentVersions'),
        },
        name: 'ReportsDeploymentVersions',
        path: '/reports/deployment-versions',
      },
    ],
  },
];

export default routes;
