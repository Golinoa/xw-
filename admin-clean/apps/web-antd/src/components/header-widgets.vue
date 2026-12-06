<script lang="ts" setup>
/**
 * 顶栏业务控件：公司名 / 当前角色 / 公司切换 / 未读通知抽屉。
 *
 * 目标站顶栏固定显示「用户 · 角色 · 公司 · 服务期限」四件事。前三件本系统都有真数据：
 * 用户与角色来自 `authStore.currentOrganization`，公司名同源。**服务期限没有契约字段**
 * （meResponseSchema 只有 userId + memberships，membershipSchema 只有 id/name/role），
 * 所以这里不渲染它——补一个假日期比留白更糟。
 *
 * 切换公司后整页重载：组织上下文是全局的，页面上任何已加载的列表都属于上一家公司，
 * 局部刷新很容易漏掉某个组件，重载是唯一不会给出「混租户数据」的方案。
 */
import { computed, onMounted, ref, watch } from 'vue';

import { createIconifyIcon } from '@vben/icons';

import { Badge, Button, Select, SelectOption, Tooltip } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import NotificationDrawer from './notification-drawer.vue';

defineOptions({ name: 'HeaderWidgets' });

const BellIcon = createIconifyIcon('lucide:bell');

const ROLE_LABEL_KEYS: Record<string, string> = {
  company_admin: 'shell.role.admin',
  departure: 'shell.role.departure',
  finance: 'shell.role.finance',
  operator: 'shell.role.operator',
  sales: 'shell.role.sales',
};

const authStore = useAuthStore();

const unreadCount = ref(0);
const switching = ref(false);
const drawerOpen = ref(false);

const organizationId = computed(() => authStore.currentOrganization?.organizationId);
const organizationName = computed(() => authStore.currentOrganization?.organizationName ?? '');
const multipleOrganizations = computed(() => authStore.memberships.length > 1);
const roleLabel = computed(() => {
  const role = authStore.currentOrganization?.role;
  if (!role) return '';
  return ROLE_LABEL_KEYS[role] ? $t(ROLE_LABEL_KEYS[role]) : role;
});

async function loadUnread() {
  if (!organizationId.value) {
    unreadCount.value = 0;
    return;
  }
  try {
    const result = await authStore.api.call('notificationUnreadCount');
    unreadCount.value = result.count;
  } catch {
    // 角标失败不该影响任何主流程：静默归零即可。
    unreadCount.value = 0;
  }
}

async function changeOrganization(value: unknown) {
  const next = String(value ?? '');
  if (!next || next === organizationId.value) return;
  switching.value = true;
  const switched = await authStore.switchOrganization(next);
  switching.value = false;
  if (switched) {
    window.location.reload();
  }
}

onMounted(loadUnread);
watch(organizationId, loadUnread);
</script>

<template>
  <div class="flex items-center gap-2">
    <span
      v-if="organizationName"
      class="hidden text-sm text-muted-foreground md:inline"
      data-testid="header-company"
    >
      {{ organizationName }}
    </span>
    <span v-if="roleLabel" class="hidden text-sm md:inline" data-testid="header-role">
      {{ roleLabel }}
    </span>

    <Select
      v-if="multipleOrganizations"
      :disabled="switching"
      :loading="switching"
      :value="organizationId"
      aria-label="organization-switcher"
      class="min-w-[10rem]"
      size="small"
      @change="changeOrganization"
    >
      <SelectOption
        v-for="item in authStore.memberships"
        :key="item.organizationId"
        :value="item.organizationId"
      >
        {{ item.organizationName }}
      </SelectOption>
    </Select>

    <Tooltip :title="$t('shell.menu.notifications')">
      <Button aria-label="notifications" size="small" type="text" @click="drawerOpen = true">
        <Badge :count="unreadCount" :offset="[2, -2]" size="small">
          <BellIcon class="size-4" />
        </Badge>
      </Button>
    </Tooltip>

    <NotificationDrawer v-model:open="drawerOpen" @read="(count: number) => (unreadCount = count)" />
  </div>
</template>
