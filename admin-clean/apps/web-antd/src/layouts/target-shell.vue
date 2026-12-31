<!-- 目标站 1:1 浅色壳：替换 Vben BasicLayout，保留真实认证/路由链，菜单文案与顺序严格对齐目标页证据。 -->
<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { AuthenticationLoginExpiredModal } from '@vben/common-ui';
import { useAccessStore, useUserStore } from '@vben/stores';

import NotificationDrawer from '#/components/notification-drawer.vue';
import { activeNavTarget } from '#/layouts/nav-active';
import {
  pendingReviewCount,
  refreshPendingReviewCount,
  resetPendingReviewCount,
} from '#/layouts/review-badge';
import { $t } from '#/locales';
import { canAccessTarget, permissionsForRole } from '#/router/route-access';
import { useAuthStore } from '#/store';
import LoginForm from '#/views/_core/authentication/login.vue';
import { expiryBadge } from '#/views/profile/profile-display';

defineOptions({ name: 'TargetShell' });

const router = useRouter();
const route = useRoute();
const authStore = useAuthStore();
const accessStore = useAccessStore();
const userStore = useUserStore();

interface NavNode {
  label: string;
  to: string;
  icon: string;
  children?: NavNode[];
  create?: boolean;
}
const nav: NavNode[] = [
  // 顺序取自目标站真实侧栏（evidence/pages/dashboard.json 的 nav）：本地扩展页按所属分组追加，
  // 目标站已有的项不改名、不换位——菜单是 1:1 验收里最容易被一眼看穿的地方。
  // 置顶「工作台」分组：仪表盘、CRM管理、审核工作台三项按 owner 口径固定在最上面。
  {
    label: '工作台',
    to: '',
    icon: '',
    children: [
      { label: '仪表盘', to: '/', icon: 'bi-speedometer2' },
      { label: 'CRM管理', to: '/leads', icon: 'bi-person-plus' },
      { label: '审核工作台', to: '/review', icon: 'bi-check-circle' },
    ],
  },
  {
    label: '',
    to: '',
    icon: '',
    children: [
      {
        label: '新建订单',
        to: '/orders/create',
        icon: 'bi-plus-circle',
        create: true,
      },
      { label: '订单中心', to: '/orders', icon: 'bi-file-text' },
      { label: '收款管理', to: '/customer-payments', icon: 'bi-cash-stack' },
      {
        label: '付款管理',
        to: '/supplier-payments',
        icon: 'bi-credit-card-2-front',
      },
      {
        label: '批量结算',
        to: '/supplier-payments/batch-settle',
        icon: 'bi-calculator',
      },
      { label: '账户余额', to: '/account-balances', icon: 'bi-wallet2' },
      { label: '经营分析', to: '/reports', icon: 'bi-bar-chart' },
      { label: '业绩统计', to: '/statistics', icon: 'bi-graph-up-arrow' },
    ],
  },
  {
    label: '基础数据',
    to: '',
    icon: '',
    children: [
      { label: '地区管理', to: '/regions', icon: 'bi-geo-alt' },
      { label: '供应商管理', to: '/suppliers', icon: 'bi-truck' },
      { label: '线路管理', to: '/routes', icon: 'bi-signpost' },
      { label: '客户管理', to: '/customers', icon: 'bi-people' },
      { label: '客户回收站', to: '/customers/recycle', icon: 'bi-trash' },
      { label: '客户来源', to: '/customers/sources', icon: 'bi-diagram-3' },
    ],
  },
  {
    label: '',
    to: '',
    icon: '',
    children: [
      { label: '操作日志', to: '/audit-logs', icon: 'bi-clock-history' },
    ],
  },
  {
    label: '地接业务',
    to: '',
    icon: '',
    children: [
      {
        label: '新建团期',
        to: '/orders/create?business_type=local_tour',
        icon: 'bi-plus-circle',
        create: true,
      },
      { label: '地接订单', to: '/local-tours', icon: 'bi-people' },
      {
        label: '报名管理',
        to: '/local-tours/registrations',
        icon: 'bi-search',
      },
      { label: '出团资源', to: '/travel-resources', icon: 'bi-collection' },
      { label: '导游排期', to: '/guide-schedule', icon: 'bi-calendar3' },
      { label: '导游报账', to: '/guide-fund-records', icon: 'bi-receipt' },
    ],
  },
  {
    label: '系统设置',
    to: '',
    icon: '',
    children: [
      { label: '系统设置', to: '/settings/company', icon: 'bi-gear' },
      { label: '审批设置', to: '/settings/approval', icon: 'bi-list-check' },
      { label: '用户管理', to: '/users', icon: 'bi-people' },
      { label: '角色权限', to: '/roles', icon: 'bi-shield-lock' },
    ],
  },
];

/** 当前组织角色的权限码集合（与页面 canRead/canWrite 同源）。 */
const rolePermissions = computed(() =>
  permissionsForRole(authStore.currentOrganization?.role),
);

/** 审核工作台入口是否对当前角色可见（管理员与财务可见，其余岗位不调用计数接口）。 */
const canSeeReview = computed(() =>
  canAccessTarget('/review', rolePermissions.value),
);

/** 角标：有新的待审核任务时在「审核工作台」上显示数量，无待审时不显示。 */
async function loadReviewCount() {
  if (!canSeeReview.value) {
    resetPendingReviewCount();
    return;
  }
  await refreshPendingReviewCount(authStore.api);
}

/**
 * 只渲染当前角色岗位可用的菜单与分组：无权限/与岗位无关的入口不显示，
 * 分组内一个可见项都没有时整组隐藏（系统设置、地接业务等不会留空标题）。
 */
const visibleNav = computed<NavNode[]>(() =>
  nav
    .map((group) => ({
      ...group,
      children: (group.children ?? []).filter((item) =>
        canAccessTarget(item.to, rolePermissions.value),
      ),
    }))
    .filter((group) => (group.children?.length ?? 0) > 0),
);

/** 侧栏所有可点目标（仅可见项，扁平化分组），用于最长前缀匹配当前选中项。 */
const navTargets = computed(() =>
  visibleNav.value.flatMap((group) =>
    (group.children ?? []).map((child) => child.to),
  ),
);
const activeTarget = computed(() =>
  activeNavTarget(navTargets.value, route.path),
);

const accountMenuOpen = ref(false);
const drawerOpen = ref(false);
const unreadCount = ref(0);
const roleLabel = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role === 'admin'
    ? '管理员'
    : (role === 'operator'
      ? '业务操作员'
      : $t(`shell.role.${role}`));
});

/* 目标站账号区只显示「姓名 角色」（马总 管理员），姓名来自真实登录用户；
   任何写死的姓名或账号都会在换号登录时穿帮，这里一律走 store。 */
const displayName = computed(
  () => userStore.userInfo?.realName?.trim() || '管理员',
);
/* 目标站把服务有效期放在侧栏页脚第三行，顶栏只有铃铛/标签/账号。
   日期来自 getProfile 的 serviceEndsOn：写死的日期在续费或停服之后会继续说谎。 */
const serviceEndsOn = ref<null | string>(null);
const serviceLoading = ref(true);
/* 失败原因留在这里而不是弹错：侧栏一次读取失败不该打断用户手上的事，
   但「读失败」和「没设置」必须在 title 上分得清，否则排障只能靠猜。 */
const serviceError = ref('');
const expiryText = computed(() => {
  if (serviceLoading.value) {
    return '—';
  }
  const badge = expiryBadge(serviceEndsOn.value);
  return badge.date ? $t(badge.key, { date: badge.date }) : $t(badge.key);
});
const expiryTitle = computed(() =>
  serviceError.value
    ? `${$t('shell.profile.expiryLoadFailed')}: ${serviceError.value}`
    : expiryText.value,
);

/* 标签页模式：目标站顶栏「标签」按钮（page.html:148-182 #tabModeToggle → #tabBar/#tabList）。
   目标站用 iframe 承载每个标签；这里是 SPA，标签只负责导航与记忆，内容仍走 RouterView。 */
const TAB_MODE_KEY = 'oms-tab-mode';
interface TabItem {
  path: string;
  title: string;
}
const SIDEBAR_KEY = 'oms-sidebar-collapsed';
const tabMode = ref(false);
const tabs = ref<TabItem[]>([]);
/** 侧栏折叠：目标站顶栏左侧汉堡按钮的状态，收起后主区贴边。 */
const sidebarCollapsed = ref(false);

function labelOf(path: string): null | string {
  for (const group of visibleNav.value) {
    for (const child of group.children ?? []) {
      if (child.to.split('?')[0] === path) {
        return child.label;
      }
    }
  }
  return null;
}

function rememberTab(path: string) {
  if (tabs.value.some((tab) => tab.path === path)) return;
  const title =
    labelOf(path) ?? (route.meta?.title as string | undefined) ?? path;
  tabs.value = [...tabs.value, { path, title }];
}

function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  try {
    localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed.value ? '1' : '0');
  } catch {
    /* 隐私模式写入失败不影响本次折叠 */
  }
}

function toggleTabMode() {
  tabMode.value = !tabMode.value;
  try {
    localStorage.setItem(TAB_MODE_KEY, tabMode.value ? '1' : '0');
  } catch {
    /* 隐私模式写入失败不影响本次开关 */
  }
  if (tabMode.value) rememberTab(route.path);
}

function openTab(path: string) {
  if (path !== route.path) void router.push(path);
}

function closeTab(path: string) {
  const index = tabs.value.findIndex((tab) => tab.path === path);
  if (index === -1) return;
  const rest = tabs.value.filter((tab) => tab.path !== path);
  tabs.value = rest;
  if (path !== route.path) return;
  const next = rest[Math.min(index, rest.length - 1)];
  void router.push(next ? next.path : '/');
}

watch(
  () => route.path,
  (path) => {
    if (tabMode.value) rememberTab(path);
  },
);
watch(
  () => route.fullPath,
  () => {
    void loadReviewCount();
  },
);
watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    void loadReviewCount();
  },
);

async function logout() {
  await authStore.logout(false);
}
function onKeydown(event: KeyboardEvent) {
  if (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    event.key.toLowerCase() === 'q'
  ) {
    event.preventDefault();
    void logout();
  }
}
async function loadUnread() {
  try {
    const result = await authStore.api.call('notificationUnreadCount');
    unreadCount.value = result.count;
  } catch {
    unreadCount.value = 0;
  }
}
/**
 * 侧栏页脚的有效期。只为一行数据新增全局 store 不划算，组件挂载时拉一次即可；
 * 失败保持静默：通知红点、菜单、当前页都不该因为这一次读取失败停下来。
 */
async function loadServiceExpiry() {
  try {
    const result = await authStore.api.call('getProfile');
    serviceEndsOn.value = result.profile.serviceEndsOn;
    serviceError.value = '';
  } catch (error) {
    serviceEndsOn.value = null;
    serviceError.value = error instanceof Error ? error.message : String(error);
  } finally {
    serviceLoading.value = false;
  }
}
function onRead(count: number) {
  unreadCount.value = Math.max(0, count);
}
/** 周期刷新待审核数量：新提交的审核任务无需手动刷新页面也会出现在角标上。 */
let reviewBadgeTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  void loadUnread();
  void loadReviewCount();
  reviewBadgeTimer = setInterval(() => void loadReviewCount(), 30_000);
  void loadServiceExpiry();
  try {
    tabMode.value = localStorage.getItem(TAB_MODE_KEY) === '1';
  } catch {
    tabMode.value = false;
  }
  if (tabMode.value) rememberTab(route.path);
  try {
    sidebarCollapsed.value = localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    sidebarCollapsed.value = false;
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  if (reviewBadgeTimer) clearInterval(reviewBadgeTimer);
});

/* 账号下拉三个入口都先收起浮层：留着展开的菜单会挡住刚打开的页面标题。 */
function goProfile() {
  accountMenuOpen.value = false;
  void router.push('/profile');
}
function goPassword() {
  accountMenuOpen.value = false;
  void router.push('/settings/password');
}
function navTo(to: string) {
  if (to) void router.push(to);
}
async function logoutFromMenu() {
  accountMenuOpen.value = false;
  await logout();
}
</script>

<template>
  <div
    class="target-app-shell"
    :class="{ 'sidebar-collapsed': sidebarCollapsed }"
  >
    <link rel="stylesheet" href="/vendor/bootstrap/bootstrap.min.css" />
    <link rel="stylesheet" href="/vendor/bootstrap-icons/bootstrap-icons.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-radius.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-typography.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-app.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-datepicker.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-layout.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-list-filters.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-sidebar.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-select.css" />
    <link rel="stylesheet" href="/vendor/oms/oms-tables.css" />
    <aside class="sidebar sidebar-light" id="sidebar">
      <div class="brand">
        <img
          src="/vendor/logo/logo.png"
          alt="有单·旅游管理系统"
          class="sidebar-logo"
        />
        <div>有单·旅游管理系统</div>
      </div>
      <div class="sidebar-nav-wrap oms-sidebar-scroll">
        <template v-for="(group, groupIndex) in visibleNav" :key="groupIndex">
          <div v-if="group.label" class="nav-section">
            {{ group.label }}
          </div>
          <template v-for="item in group.children" :key="item.to || item.label">
            <a
              href="javascript:void(0)"
              class="nav-link"
              :class="{
                active: item.to === activeTarget,
                'nav-create': item.create,
              }"
              @click="navTo(item.to)"
            >
              <i class="bi" :class="[item.icon]"></i> {{ item.label }}
              <span
                v-if="item.to === '/review' && pendingReviewCount > 0"
                class="badge rounded-pill bg-danger ms-1"
                data-testid="nav-review-badge"
                >{{ pendingReviewCount }}</span
              >
            </a>
          </template>
        </template>
      </div>
      <div class="sidebar-footer">
        <div class="sidebar-version">有单OMS v3.8.18 © 2026</div>
        <div class="sidebar-slogan">今天的努力，是明天成功的基石。</div>
        <div class="sidebar-expiry" :title="expiryTitle">{{ expiryText }}</div>
        <div class="sidebar-links">
          <a href="/docs" target="_blank" rel="noopener noreferrer"
            >帮助文档</a
          >
          <a href="/docs/changelog" target="_blank" rel="noopener noreferrer"
            >更新记录</a
          >
        </div>
      </div>
    </aside>
    <div class="main">
      <nav
        class="navbar-top d-flex justify-content-between align-items-center flex-wrap"
      >
        <button
          class="navbar-toggle-btn me-1"
          aria-label="切换侧边栏"
          :aria-expanded="sidebarCollapsed ? 'false' : 'true'"
          @click="toggleSidebar"
        >
          <i class="bi bi-list"></i>
        </button>
        <div class="d-flex align-items-center gap-2 oms-navbar-actions">
          <button
            class="btn btn-sm position-relative d-flex align-items-center oms-notif-button"
            title="通知中心"
            aria-label="notifications"
            data-testid="workbench-notification-entry"
            @click="drawerOpen = true"
          >
            <i class="bi bi-bell c-muted oms-notif-icon"></i
            ><span
              class="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger"
              id="notifBadge"
              :style="{ display: unreadCount > 0 ? 'inline-block' : 'none' }"
              >{{ unreadCount }}</span
            >
          </button>
          <button
            class="btn btn-sm d-flex align-items-center oms-tab-toggle"
            :class="{ active: tabMode }"
            title="标签页模式"
            aria-label="标签页模式"
            data-testid="tab-mode-toggle"
            @click="toggleTabMode"
          >
            <i class="bi bi-window-stack me-1" aria-hidden="true"></i
            ><span class="oms-navbar-tab-name">标签</span>
          </button>
          <div class="dropdown oms-navbar-account">
            <button
              class="btn btn-light btn-sm dropdown-toggle d-flex align-items-center gap-1"
              data-testid="account-menu"
              @click="accountMenuOpen = !accountMenuOpen"
            >
              <i class="bi bi-person-circle c-muted"></i
              ><span class="oms-navbar-user-name">{{ displayName }}</span
              ><span class="badge bg-secondary ms-1 tx-xxs">{{
                roleLabel
              }}</span>
            </button>
            <ul
              class="dropdown-menu dropdown-menu-end shadow-sm notif-dropdown-sm"
              data-testid="account-dropdown"
              :class="{ show: accountMenuOpen }"
            >
              <li>
                <a
                  class="dropdown-item"
                  data-testid="account-profile"
                  href="javascript:void(0)"
                  @click="goProfile"
                  ><i class="bi bi-person-badge"></i>
                  {{ $t('shell.menu.profile') }}</a
                >
              </li>
              <li>
                <a
                  class="dropdown-item"
                  data-testid="account-password"
                  href="javascript:void(0)"
                  @click="goPassword"
                  ><i class="bi bi-key"></i> {{ $t('shell.menu.password') }}</a
                >
              </li>
              <li><hr class="dropdown-divider" /></li>
              <li>
                <button
                  type="button"
                  class="dropdown-item"
                  data-testid="logout"
                  @click="logoutFromMenu"
                >
                  <i class="bi bi-box-arrow-right"></i> 退出登录
                </button>
              </li>
            </ul>
          </div>
        </div>
      </nav>
      <div
        v-if="tabMode"
        id="tabBar"
        class="oms-tab-bar"
        data-testid="oms-tab-bar"
        aria-label="标签栏"
      >
        <div id="tabList" class="oms-tab-list">
          <button
            v-for="tab in tabs"
            :key="tab.path"
            type="button"
            class="oms-tab-item"
            :class="{ active: tab.path === route.path }"
            data-testid="oms-tab-item"
            @click="openTab(tab.path)"
          >
            <span>{{ tab.title }}</span>
            <i
              class="bi bi-x"
              aria-hidden="true"
              @click.stop="closeTab(tab.path)"
            ></i>
          </button>
        </div>
      </div>
      <main class="content"><RouterView /></main>
    </div>
    <NotificationDrawer v-model:open="drawerOpen" @read="onRead" />
    <AuthenticationLoginExpiredModal
      v-model:open="accessStore.loginExpired"
      :avatar="userStore.userInfo?.avatar ?? ''"
    >
      <LoginForm />
    </AuthenticationLoginExpiredModal>
  </div>
</template>
<style>
.target-app-shell .oms-tab-item {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  height: 30px;
  padding: 0 0.6rem;
  border: 1px solid var(--border, #e5e7eb);
  border-bottom: none;
  border-radius: 0.4rem 0.4rem 0 0;
  background: #f8fafc;
  color: #64748b;
  font-size: 0.72rem;
  cursor: pointer;
}
.target-app-shell .oms-tab-item.active {
  background: #fff;
  color: #2563eb;
  font-weight: 600;
}
.target-app-shell .oms-tab-item .bi-x {
  font-size: 0.7rem;
  opacity: 0.6;
}
.target-app-shell .oms-tab-item .bi-x:hover {
  opacity: 1;
}
.target-app-shell {
  --primary: #3b82f6;
  --bg: #f5f7fb;
  background: var(--bg);
  min-height: 100vh;
}
.target-app-shell .navbar-top {
  min-height: 48px;
}
.target-app-shell .sidebar-footer {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.5;
}
.target-app-shell .sidebar-slogan,
.target-app-shell .sidebar-expiry {
  font-size: 0.68rem;
  color: var(--muted, #94a3b8);
}
.target-app-shell .sidebar-links {
  display: flex;
  gap: 0.6rem;
  font-size: 0.68rem;
}
.target-app-shell .sidebar-links a {
  color: var(--primary, #3b82f6);
  text-decoration: none;
}
.target-app-shell .sidebar-logo {
  height: 52px;
  width: 115px;
  max-width: none;
  object-fit: contain;
  transform: translate(14px, 6px);
}
/* 汉堡按钮折叠侧栏：侧栏滑出屏幕、主区贴边（目标站 topbar 折叠行为） */
.target-app-shell .sidebar,
.target-app-shell .main {
  transition:
    transform 0.2s ease,
    margin-left 0.2s ease;
}
.target-app-shell.sidebar-collapsed .sidebar {
  transform: translateX(-100%);
}
.target-app-shell.sidebar-collapsed .main {
  margin-left: 0;
}
</style>
