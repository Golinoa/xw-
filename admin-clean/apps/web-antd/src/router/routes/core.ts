import type { RouteRecordRaw } from 'vue-router';

import { LOGIN_PATH } from '@vben/constants';
import { preferences } from '@vben/preferences';

import { $t } from '#/locales';

const TargetShell = () => import('#/layouts/target-shell.vue');
const AuthPageLayout = () => import('#/layouts/auth.vue');

/**
 * 全局 404 页面。
 *
 * 口径（已采纳）：无权限路由在登录后**不生成**，直接输入 URL 会落到本兜底路由，
 * 因此 404 文案必须包含「不存在或无访问权限」，避免把资源是否存在泄露成 403。
 * 该路由不属于 `coreRoutes`，未登录访问仍会先被守卫送到登录页。
 */
const fallbackNotFoundRoute: RouteRecordRaw = {
  component: () => import('#/views/_core/fallback/not-found.vue'),
  meta: {
    hideInBreadcrumb: true,
    hideInMenu: true,
    hideInTab: true,
    title: '404',
  },
  name: 'FallbackNotFound',
  path: '/:path(.*)*',
};

/** 基本路由，这些路由是必须存在的 */
const coreRoutes: RouteRecordRaw[] = [
  /**
   * 根路由
   * 使用基础布局，作为所有页面的父级容器，子级就不必配置BasicLayout。
   * 此路由必须存在，且不应修改
   */
  {
    component: TargetShell,
    meta: {
      hideInBreadcrumb: true,
      title: 'Root',
    },
    name: 'Root',
    path: '/',
    /**
     * 仪表盘在目标站就落在根路径 /（见 REPLICATION_SPEC §2.1），
     * 因此 defaultHomePath 也是 /。若这里继续写
     * redirect: preferences.app.defaultHomePath，就变成 / 重定向到 /：
     * vue-router 会无限解析同一条记录，直接抛
     * RangeError: Maximum call stack size exceeded（整站白屏，只剩启动页）。
     * 只有首页不是根路径时才需要这个容器级重定向。
     */
    redirect: preferences.app.defaultHomePath === '/' ? undefined : preferences.app.defaultHomePath,
    children: [],
  },
  {
    component: AuthPageLayout,
    meta: {
      hideInTab: true,
      title: 'Authentication',
    },
    name: 'Authentication',
    path: '/auth',
    redirect: LOGIN_PATH,
    children: [
      /**
       * 忘记密码：只发重置邮件，不发业务请求。
       *
       * 独立成页而不是塞进登录卡片，是因为 Vben 登录组件把「忘记密码」做成跳转
       * （`forgetPasswordPath`）：在卡片里再开一个模式，两套状态会互相遮挡。
       */
      {
        name: 'ForgetPassword',
        path: 'forget-password',
        component: () => import('#/views/_core/authentication/forget-password.vue'),
        meta: {
          title: $t('page.auth.forgetPassword'),
        },
      },
    ],
  },
  {
    name: 'Login',
    path: LOGIN_PATH,
    component: () => import('#/views/_core/authentication/target-login.vue'),
    meta: {
      title: '登录 - 有单·旅游管理系统',
      hideInTab: true,
    },
  },
  /**
   * 接受邀请：被邀请人凭管理员转达的临时密码登录 → 设置自己的密码 → 接受邀请。
   *
   * 放在 core 路由里是因为未登录也要能进来（守卫对 core 路由直接放行）；
   * 它不是业务页面，所以不进左侧菜单、不进标签页。
   */
  {
    name: 'AcceptInvitation',
    path: '/accept-invitation',
    component: () => import('#/views/_core/authentication/accept-invitation.vue'),
    meta: {
      hideInTab: true,
      title: '接受邀请 - 有单·旅游管理系统',
    },
  },
  /**
   * 403 拒绝页。
   *
   * 本阶段无权限一律走 404（见 `fallbackNotFoundRoute` 注释），
   * 该路由用于两处：① 页面内需要「功能存在但无权限」明示的场景；
   * ② 路由声明 `meta.menuVisibleWithForbidden` 后由 `forbiddenComponent` 复用同一页面。
   */
  {
    component: () => import('#/views/_core/fallback/forbidden.vue'),
    meta: {
      hideInBreadcrumb: true,
      hideInMenu: true,
      hideInTab: true,
      ignoreAccess: true,
      title: '403',
    },
    name: 'Forbidden',
    path: '/error/403',
  },
];

export { coreRoutes, fallbackNotFoundRoute };
