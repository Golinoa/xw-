<!-- 目标站 1:1 浅色壳：替换 Vben BasicLayout，保留真实认证/路由链，菜单文案与顺序严格对齐目标页证据。 -->
<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { AuthenticationLoginExpiredModal } from '@vben/common-ui';
import { useAccessStore, useUserStore } from '@vben/stores';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import NotificationDrawer from '#/components/notification-drawer.vue';
import LoginForm from '#/views/_core/authentication/login.vue';

defineOptions({ name: 'TargetShell' });

const router = useRouter();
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
    label: '散拼业务',
    to: '',
    icon: '',
    children: [
      { label: '新建订单', to: '/orders/create', icon: 'bi-plus-circle', create: true },
      { label: '散拼订单', to: '/orders', icon: 'bi-file-text' },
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
      { label: '报名管理', to: '/local-tours/registrations', icon: 'bi-search' },
      { label: '出团资源', to: '/travel-resources', icon: 'bi-collection' },
      { label: '导游排期', to: '/guide-schedule', icon: 'bi-calendar3' },
      { label: '导游报账', to: '/guide-fund-records', icon: 'bi-receipt' },
    ],
  },
  {
    label: '财务管理',
    to: '',
    icon: '',
    children: [
      { label: '收款管理', to: '/customer-payments', icon: 'bi-cash-stack' },
      { label: '付款管理', to: '/supplier-payments', icon: 'bi-credit-card-2-front' },
      { label: '批量结算', to: '/supplier-payments/batch-settle', icon: 'bi-calculator' },
      { label: '账户余额', to: '/account-balances', icon: 'bi-wallet2' },
    ],
  },
  {
    label: '数据分析',
    to: '',
    icon: '',
    children: [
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
    ],
  },
  {
    label: '系统设置',
    to: '',
    icon: '',
    children: [
      { label: '操作日志', to: '/audit-logs', icon: 'bi-clock-history' },
      { label: '系统设置', to: '/settings/company', icon: 'bi-gear' },
      { label: '用户管理', to: '/users', icon: 'bi-people' },
      { label: '角色权限', to: '/roles', icon: 'bi-shield-lock' },
    ],
  },
];

const accountMenuOpen = ref(false);
const drawerOpen = ref(false);
const unreadCount = ref(0);
const roleLabel = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role === 'admin'
    ? '管理员'
    : role === 'operator'
      ? '业务操作员'
      : $t(`shell.role.${role}`);
});

async function logout() {
  await authStore.logout(false);
}
function onKeydown(event: KeyboardEvent) {
  if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'q') {
    event.preventDefault();
    void logout();
  }
}
async function loadUnread() {
  try {
    unreadCount.value = (await authStore.api.call('notificationUnreadCount')).count;
  } catch {
    unreadCount.value = 0;
  }
}
function onRead(count: number) {
  unreadCount.value = Math.max(0, count);
}
onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  void loadUnread();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));

function navTo(to: string) {
  if (to) void router.push(to);
}
async function logoutFromMenu() {
  accountMenuOpen.value = false;
  await logout();
}
</script>

<template>
  <div class="target-app-shell">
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
        <img src="/vendor/logo/logo.png" alt="有单·旅游管理系统" class="sidebar-logo" />
        <div>有单·旅游管理系统</div>
      </div>
      <div class="sidebar-nav-wrap oms-sidebar-scroll">
        <template v-for="group in nav" :key="group.label">
          <div class="nav-section">{{ group.label }}</div>
          <template v-for="item in group.children" :key="item.to || item.label">
            <a
              href="javascript:void(0)"
              class="nav-link"
              :class="{
                active: item.to === '/' && router.currentRoute.value.path === '/',
                'nav-create': item.create,
              }"
              @click="navTo(item.to)"
            >
              <i :class="['bi', item.icon]"></i> {{ item.label }}
            </a>
          </template>
        </template>
      </div>
      <div class="sidebar-footer">有单OMS v3.8.18 © 2026</div>
    </aside>
    <div class="main">
      <nav class="navbar-top d-flex justify-content-between align-items-center flex-wrap">
        <button class="navbar-toggle-btn d-xl-none me-1" aria-label="切换侧边栏">
          <i class="bi bi-list"></i>
        </button>
        <div class="d-flex align-items-center gap-2">
          <span class="navbar-quote d-none d-xl-inline-flex align-items-center gap-2 px-3 py-1"
            ><i class="bi bi-lightbulb-fill"></i>成功没有捷径，唯有坚持不懈。</span
          >
        </div>
        <div class="d-flex align-items-center gap-2 oms-navbar-actions">
          <span class="saas-expiry-badge saas-expiry-warning" title="服务有效期至 2026-12-14 00:00"
            ><i class="bi bi-exclamation-triangle-fill tx-xxs"></i>有效期至 2026-12-14</span
          >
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
            title="标签页模式"
            aria-label="标签页模式"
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
              <i class="bi bi-person-circle c-muted"></i><span class="oms-navbar-user-name">温</span
              ><span class="badge bg-secondary ms-1 tx-xxs">{{ roleLabel }}</span>
            </button>
            <ul
              class="dropdown-menu dropdown-menu-end shadow-sm notif-dropdown-sm"
              data-testid="account-dropdown"
              :class="{ show: accountMenuOpen }"
            >
              <li><span class="dropdown-item-text text-muted small">admin_55</span></li>
              <li>
                <a class="dropdown-item" href="javascript:void(0)" @click="accountMenuOpen = false"
                  ><i class="bi bi-key"></i> 修改密码</a
                >
              </li>
              <li>
                <a
                  class="dropdown-item"
                  href="/docs"
                  target="_blank"
                  rel="noopener noreferrer"
                  @click="accountMenuOpen = false"
                  ><i class="bi bi-question-circle"></i> 使用帮助</a
                >
              </li>
              <li>
                <a
                  class="dropdown-item"
                  href="/docs/changelog"
                  target="_blank"
                  rel="noopener noreferrer"
                  @click="accountMenuOpen = false"
                  ><i class="bi bi-clock-history"></i> 更新记录</a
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
.target-app-shell {
  --primary: #3b82f6;
  --bg: #f5f7fb;
  background: var(--bg);
  min-height: 100vh;
}
.target-app-shell .navbar-top {
  min-height: 48px;
}
.target-app-shell .sidebar-logo {
  height: 52px;
  width: 115px;
  max-width: none;
  object-fit: contain;
  transform: translate(14px, 6px);
}
</style>
