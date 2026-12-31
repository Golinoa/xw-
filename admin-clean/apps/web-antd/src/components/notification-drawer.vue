<script lang="ts" setup>
/**
 * 顶栏通知抽屉。
 *
 * 目标站没有「通知」菜单项——审批、驳回、结算提醒是顶栏铃铛里的抽屉。
 * 之前这里跳到一条已随 IA 改造删除的旧路由（/operations/notifications），
 * 点下去只会 404，所以改成抽屉：数据仍是 listNotifications 那套端点。
 */
import type { Notification, NotificationType } from '@erp/contracts';

import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { DEFAULT_PAGE_SIZE } from '@erp/contracts';
import {
  Button,
  Checkbox,
  Drawer,
  List,
  ListItem,
  ListItemMeta,
  message,
  Spin,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { canAccessTarget, permissionsForRole } from '#/router/route-access';
import { useAuthStore } from '#/store';

defineOptions({ name: 'NotificationDrawer' });

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  read: [count: number];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const router = useRouter();

const loading = ref(false);
const errorText = ref('');
const items = ref<Notification[]>([]);
const total = ref(0);
const page = ref(1);
const unreadOnly = ref(false);
const markingId = ref<null | string>(null);
const markingAll = ref(false);

const TYPE_KEYS: Record<NotificationType, string> = {
  application_approved: 'shell.notifications.typeApproved',
  application_rejected: 'shell.notifications.typeRejected',
  approval_pending: 'shell.notifications.typePending',
  departure_reminder: 'shell.notifications.typeDeparture',
  payment_reminder: 'shell.notifications.typePayment',
  settlement_confirmed: 'shell.notifications.typeSettlement',
};

const canPrev = computed(() => page.value > 1);
const canNext = computed(() => page.value * DEFAULT_PAGE_SIZE < total.value);

function typeLabel(type: NotificationType) {
  return $t(TYPE_KEYS[type]);
}

async function load() {
  loading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('listNotifications', {
      body: {
        order: 'desc',
        page: page.value,
        pageSize: DEFAULT_PAGE_SIZE,
        sort: 'createdAt',
        unreadOnly: unreadOnly.value,
      },
    });
    items.value = result.items;
    total.value = result.total;
  } catch (error) {
    items.value = [];
    total.value = 0;
    errorText.value =
      error instanceof ApiClientError
        ? error.message
        : $t('shell.notifications.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function refreshUnread() {
  try {
    const result = await authStore.api.call('notificationUnreadCount');
    emit('read', result.count);
  } catch {
    emit('read', 0);
  }
}

async function markRead(id: string) {
  markingId.value = id;
  try {
    await authStore.api.call('markNotificationsRead', { body: { ids: [id] } });
    await load();
    await refreshUnread();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('shell.notifications.actionFailed'),
    );
  } finally {
    markingId.value = null;
  }
}

/**
 * 全部已读走服务端一次性接口。
 * 不在前端循环拼 100 条 id：通知分页且有单次上限，循环会漏标，还要发 N 次请求。
 */
async function markAllRead() {
  markingAll.value = true;
  try {
    await authStore.api.call('markAllNotificationsRead');
    message.success($t('shell.notifications.markedAllRead'));
    await load();
    await refreshUnread();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('shell.notifications.actionFailed'),
    );
  } finally {
    markingAll.value = false;
  }
}

/** 通知只点进去看，不在抽屉里复述业务详情（契约注释明确要求）。 */
function openTarget(record: Notification) {
  let target: null | string = null;
  if (record.entityType === 'finance_application') {
    target = '/review';
  } else if (record.entityType === 'settlement_batch') {
    target = '/supplier-payments/batch-settle';
  }
  // 通知入口同样走页面权限：当前岗位无权访问时只标已读，不把用户送到 403。
  if (
    target &&
    canAccessTarget(
      target,
      permissionsForRole(authStore.currentOrganization?.role),
    )
  ) {
    void router.push(target);
  }
  emit('update:open', false);
  if (!record.read) void markRead(record.id);
}

function changePage(delta: number) {
  page.value += delta;
  void load();
}

function toggleUnreadOnly() {
  page.value = 1;
  void load();
}

watch(
  () => props.open,
  (open) => {
    if (open) void load();
  },
  { immediate: true },
);
</script>

<template>
  <Drawer
    :open="open"
    :title="$t('shell.menu.notifications')"
    placement="right"
    :width="420"
    @close="emit('update:open', false)"
  >
    <p v-if="errorText" class="mb-3 text-sm text-red-600" role="alert">
      {{ errorText }}
    </p>

    <div class="mb-3 flex items-center justify-between gap-3">
      <Checkbox v-model:checked="unreadOnly" @change="toggleUnreadOnly">
        {{ $t('shell.notifications.unreadOnly') }}
      </Checkbox>
      <div class="flex items-center gap-2">
        <span class="text-sm text-muted-foreground">
          {{ $t('shell.notifications.total', { total }) }}
        </span>
        <Button
          :disabled="loading"
          :loading="markingAll"
          data-testid="notifications-mark-all"
          size="small"
          @click="markAllRead"
        >
          {{ $t('shell.notifications.markAll') }}
        </Button>
      </div>
    </div>

    <div v-if="loading" class="py-10 text-center">
      <Spin />
    </div>
    <div
      v-else-if="items.length === 0"
      class="py-10 text-center text-muted-foreground"
    >
      {{ $t('shell.notifications.empty') }}
    </div>
    <!-- 换成 antd List：分隔线、行内操作位与点击热区交给组件，未读圆点仍由我们渲染。 -->
    <List v-else :data-source="items" :split="true">
      <template #renderItem="{ item }">
        <ListItem
          :key="item.id"
          class="cursor-pointer py-3"
          @click="openTarget(item)"
        >
          <ListItemMeta>
            <template #avatar>
              <span
                :class="item.read ? 'bg-muted-foreground/40' : 'bg-primary'"
                class="inline-block size-2 shrink-0 rounded-full"
              ></span>
            </template>
            <template #title>{{ item.title }}</template>
            <template #description>
              <span class="block text-sm text-muted-foreground">{{
                item.body
              }}</span>
              <span class="mt-1 block text-xs text-muted-foreground">
                {{ typeLabel(item.type) }} ·
                {{ formatDateTime(item.createdAt) }}
              </span>
            </template>
          </ListItemMeta>
          <template v-if="!item.read" #actions>
            <!-- 整行已经可点，按钮必须 stop，否则标记已读会顺带跳走。 -->
            <Button
              :loading="markingId === item.id"
              size="small"
              type="link"
              @click.stop="markRead(item.id)"
            >
              {{ $t('shell.notifications.markRead') }}
            </Button>
          </template>
        </ListItem>
      </template>
    </List>

    <div
      v-if="total > DEFAULT_PAGE_SIZE"
      class="mt-4 flex items-center justify-between"
    >
      <Button :disabled="!canPrev" size="small" @click="changePage(-1)">
        {{ $t('shell.notifications.prev') }}
      </Button>
      <span class="text-sm text-muted-foreground">
        {{ page }} / {{ Math.max(1, Math.ceil(total / DEFAULT_PAGE_SIZE)) }}
      </span>
      <Button :disabled="!canNext" size="small" @click="changePage(1)">
        {{ $t('shell.notifications.next') }}
      </Button>
    </div>
  </Drawer>
</template>
