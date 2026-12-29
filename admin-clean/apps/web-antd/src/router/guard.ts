import type { Router } from 'vue-router';

import { LOGIN_PATH } from '@vben/constants';
import { preferences } from '@vben/preferences';
import { useAccessStore, useUserStore } from '@vben/stores';
import { startProgress, stopProgress } from '@vben/utils';

import { canAccessLocation, permissionsForRole } from '#/router/route-access';
import { accessRoutes, coreRouteNames } from '#/router/routes';
import { useAuthStore } from '#/store';

import { generateAccess } from './access';

/**
 * 解析当前账号的权限动作码。
 *
 * 优先取 `useAccessStore().accessCodes`（登录时由 `/me` 或 `/auth/codes` 写入，
 * 也是 `v-access:code` 与 `useAccess().hasAccessByCodes` 的数据源），
 * 其次回退到 `userInfo.accessCodes`（同一份授权的另一种投递方式）。
 *
 * 注意：**绝不直接比较 `userInfo.roles`**。当前组织角色经 `ROLE_AUTHORIZATION`
 * 矩阵展开成动作码后投递到 `accessCodes`，路由守卫与菜单只按动作码判定，
 * 真实安全边界仍由服务端按同一动作码再次校验（PRD §4.2、owner 2026-12-29 菜单口径）。
 */
function resolveAccessCodes(
  storeCodes: readonly string[] | undefined,
  userInfo: unknown,
): string[] {
  if (storeCodes && storeCodes.length > 0) {
    return [...storeCodes];
  }

  const codes = (userInfo as null | { accessCodes?: unknown })?.accessCodes;
  if (!Array.isArray(codes)) {
    return [];
  }

  return codes.filter((code): code is string => typeof code === 'string');
}

/**
 * 通用守卫配置
 * @param router
 */
function setupCommonGuard(router: Router) {
  // 记录已经加载的页面
  const loadedPaths = new Set<string>();

  router.beforeEach((to) => {
    to.meta.loaded = loadedPaths.has(to.path);

    // 页面加载进度条
    if (!to.meta.loaded && preferences.transition.progress) {
      startProgress();
    }
    return true;
  });

  router.afterEach((to) => {
    // 记录页面是否加载,如果已经加载，后续的页面切换动画等效果不在重复执行

    loadedPaths.add(to.path);

    // 关闭页面加载进度条
    if (preferences.transition.progress) {
      stopProgress();
    }
  });
}

/**
 * 权限访问守卫配置
 *
 * 呈现口径：
 * - 无权限的动作路由在 `generateAccess` 阶段被整棵剔除，不会注册到 router，
 *   直接输入 URL 会命中 `FallbackNotFound`（404 文案含「不存在或不具备访问权限」）。
 * - 这是体验层保护，不是安全边界；服务端必须按动作码再次拒绝。
 * - 登录成功但权限集合为空时，本守卫仍会「放行」到 homePath 并落到 404；
 *   「无运营权限 / 账号停用」的判定与提示由登录流程（store 侧）负责，避免重复实现。
 */
function setupAccessGuard(router: Router) {
  router.beforeEach(async (to, from) => {
    const accessStore = useAccessStore();
    const userStore = useUserStore();
    const authStore = useAuthStore();

    // Supabase 会话存放在 sessionStorage，刷新页面后必须先恢复，
    // 否则下面的 accessToken 判定会把已登录用户送回登录页。
    if (!authStore.initialized) {
      await authStore.initialize();
    }

    /**
     * Root 只是布局容器，不是页面。
     *
     * 仪表盘在目标站落到根路径 `/`，所以 `defaultHomePath` 也是 `/`，
     * 而仪表盘路由是被 `generateAccessible` 挂到 Root 的 children 里（path 为空串）。
     * 于是「动态路由还没生成」时 `resolve('/')` 命中的是 Root 这个空容器：
     * 若按 core 路由无条件放行，未登录访问 `/` 会渲染一张没有内容、标签标题只有 Root 的空布局，
     * 而不是把用户送到登录页。这里把 Root 从 core 放行名单里摘出来，让它继续往下走令牌检查。
     */
    const isRootContainer = to.name === 'Root';

    // 基本路由，这些路由不需要进入权限拦截
    if (!isRootContainer && coreRouteNames.includes(to.name as string)) {
      if (to.path === LOGIN_PATH && accessStore.accessToken) {
        /**
         * 已登录用户带着邀请链接回到登录页时必须放行：被邀请人可能已有会话
         * （换标签页登录过、或直接从同一浏览器点链接），拦回去会让邀请永远无法接受。
         * 旧前端守卫就是这个例外：`!(to.name === 'login' && query.invitationId)`。
         */
        if (typeof to.query?.invitationId === 'string') {
          return true;
        }
        // `to.query.redirect` 已被 vue-router 解码过一次，此处不能再 decode，
        // 否则含 `%` 的路径会被损坏（写入端同样不做 encode，见下方）。
        return (
          (to.query?.redirect as string) ||
          userStore.userInfo?.homePath ||
          preferences.app.defaultHomePath
        );
      }
      return true;
    }

    // accessToken 检查
    if (!accessStore.accessToken) {
      // 明确声明忽略权限访问权限，则可以访问
      if (to.meta.ignoreAccess) {
        return true;
      }

      // 没有访问权限，跳转登录页面
      if (to.fullPath !== LOGIN_PATH) {
        return {
          path: LOGIN_PATH,
          // 如不需要，直接删除 query
          // 不在这里 encode：vue-router 序列化 query 时会自行编码，
          // 手动 encode 会造成双重编码（%252F），登录后跳转目标损坏。
          query:
            to.fullPath === preferences.app.defaultHomePath
              ? {}
              : { redirect: to.fullPath },
          // 携带当前跳转的页面，登录后重新跳转该页面
          replace: true,
        };
      }
      return to;
    }

    // 登录后的页面级权限守卫：按当前组织角色在 ROLE_AUTHORIZATION 中的权限码判断。
    // 无权限页面不显示菜单，直接输入 URL 也在这里拦下并落到统一的 403 无权限页。
    const grantedPermissions = permissionsForRole(authStore.currentOrganization?.role);
    if (
      !canAccessLocation(
        to.path,
        to.query as Record<string, unknown>,
        grantedPermissions,
      )
    ) {
      return { path: '/error/403', replace: true };
    }

    // 是否已经生成过动态路由
    if (accessStore.isAccessChecked) {
      return true;
    }

    // 生成路由表
    const userInfo = userStore.userInfo || (await authStore.fetchUserInfo());
    // 关键改造：由 roles 改为动作码集合（原实现传 userInfo.roles，导致动作码永不命中）
    const accessCodes = resolveAccessCodes(accessStore.accessCodes, userInfo);

    // 回填，保证按钮级 `v-access:code` 与路由使用同一份授权
    if (accessStore.accessCodes.length === 0 && accessCodes.length > 0) {
      accessStore.setAccessCodes(accessCodes);
    }

    // 生成菜单和路由
    const { accessibleMenus, accessibleRoutes } = await generateAccess({
      accessCodes,
      router,
      routes: accessRoutes,
    });

    // 保存菜单信息和路由信息
    accessStore.setAccessMenus(accessibleMenus);
    accessStore.setAccessRoutes(accessibleRoutes);
    accessStore.setIsAccessChecked(true);
    const redirectPath = (from.query.redirect ??
      (to.path === preferences.app.defaultHomePath
        ? userInfo.homePath || preferences.app.defaultHomePath
        : to.fullPath)) as string;

    return {
      ...router.resolve(redirectPath),
      replace: true,
    };
  });
}

/**
 * 项目守卫配置
 * @param router
 */
function createRouterGuard(router: Router) {
  /** 通用 */
  setupCommonGuard(router);
  /** 权限访问 */
  setupAccessGuard(router);
}

export { createRouterGuard, resolveAccessCodes };
