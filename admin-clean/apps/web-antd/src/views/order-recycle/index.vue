<script lang="ts" setup>
import type { OrderRecycleBinItem, OrderStatus, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PAGE_SIZE_OPTIONS, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  InputSearch,
  message,
  Pagination,
  Popconfirm,
  Table,
  Tag,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import { ORDER_STATUS_TAG_COLORS } from '#/views/trade/order/order-display';

import {
  isSameRecycleState,
  readRecycleState,
  type RecycleListState,
  recycleStateQuery,
  recycleStatusLabelKey,
  recycleTypeLabelKey,
  summarizeRecycle,
} from './order-recycle-display';

defineOptions({ name: 'OrderRecycle' });

/**
 * 订单回收站。
 *
 * 整页用 `order.restore` 做门禁（不是 `order.read`）：能读已删除订单与能恢复
 * 是同一种能力，服务端也只认这个权限。没有它时连请求都不发——发出去只会拿回
 * 403，还会在审计日志里留下一次拒绝记录。
 */
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRestore = computed(() => permissions.value.includes(PERMISSIONS.ORDER_RESTORE));

const state = reactive<RecycleListState>(readRecycleState(route.query as Record<string, unknown>));
const keywordInput = ref(state.keyword);

watch(
  () => state.keyword,
  (value) => {
    keywordInput.value = value;
  },
);

const items = ref<OrderRecycleBinItem[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const forbidden = ref(false);
const restoringId = ref<null | string>(null);
let requestSeq = 0;

async function load() {
  if (!canRestore.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    forbidden.value = true;
    return;
  }
  const seq = ++requestSeq;
  forbidden.value = false;
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listDeletedOrders', {
      body: {
        page: state.page,
        pageSize: state.pageSize,
        ...(state.keyword ? { keyword: state.keyword } : {}),
      },
    });
    // 快速翻页时丢弃过期响应，避免旧页数据覆盖新页。
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
  } catch (error_) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    if (error_ instanceof ApiClientError && ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)) {
      forbidden.value = true;
      loadFailed.value = error_.message;
    } else {
      loadFailed.value =
        error_ instanceof ApiClientError ? error_.message : $t('shell.orderRecycle.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function applyState(patch: Partial<RecycleListState>) {
  Object.assign(state, patch);
  if (state.page < 1) state.page = 1;
  // replace 而非 push：翻页与搜索不该把每一步都塞进浏览器返回栈。
  await router.replace({ query: recycleStateQuery(state) });
  await load();
}

/** 地址栏是状态唯一来源：刷新、前进后退、分享链接都还原到同一页。 */
watch(
  () => route.query,
  () => {
    const next = readRecycleState(route.query as Record<string, unknown>);
    if (isSameRecycleState(state, next)) return;
    Object.assign(state, next);
    void load();
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    // 换公司后回到第一页：旧的筛选与页码属于上一个租户。
    keywordInput.value = '';
    void applyState({ keyword: '', page: 1 });
  },
);

onMounted(load);

function submitKeyword() {
  void applyState({ keyword: keywordInput.value.trim().slice(0, 100), page: 1 });
}

function resetKeyword() {
  keywordInput.value = '';
  void applyState({ keyword: '', page: 1 });
}

function changePage(nextPage: number, nextPageSize: number) {
  // 改每页条数后原页码可能越界，统一回到第一页。
  void applyState({ page: nextPageSize === state.pageSize ? nextPage : 1, pageSize: nextPageSize });
}

async function restore(record: OrderRecycleBinItem) {
  if (restoringId.value) return;
  restoringId.value = record.id;
  try {
    await authStore.api.call('restoreOrder', { params: { orderId: record.id } });
    message.success($t('shell.orderRecycle.restored', { orderNumber: record.orderNumber }));
    // 恢复掉当前页最后一条时退回上一页，避免停在空页上。
    if (items.value.length === 1 && state.page > 1) {
      await applyState({ page: state.page - 1 });
    }
  } catch (error_) {
    // 404 = 这条已经不在回收站里（别人刚恢复或已清理），刷新让他看到真实状态。
    message.error(
      error_ instanceof ApiClientError
        ? error_.message
        : $t('shell.orderRecycle.restoreFailed'),
    );
  } finally {
    restoringId.value = null;
    await load();
  }
}

const columns = computed(() => [
  { dataIndex: 'orderNumber', key: 'orderNumber', title: $t('shell.orderRecycle.colOrderNumber'), width: 170 },
  { dataIndex: 'customerName', key: 'customerName', title: $t('shell.orderRecycle.colCustomer'), width: 140 },
  { dataIndex: 'routeName', key: 'routeName', title: $t('shell.orderRecycle.colRoute') },
  { dataIndex: 'status', key: 'status', title: $t('shell.orderRecycle.colStatus'), width: 100 },
  { dataIndex: 'orderType', key: 'orderType', title: $t('shell.orderRecycle.colType'), width: 110 },
  { dataIndex: 'departureDate', key: 'departureDate', title: $t('shell.orderRecycle.colDepartureDate'), width: 130 },
  { align: 'right' as const, dataIndex: 'personCount', key: 'personCount', title: $t('shell.orderRecycle.colPeople'), width: 80 },
  { align: 'right' as const, dataIndex: 'receivableTotal', key: 'receivableTotal', title: $t('shell.orderRecycle.colReceivableTotal'), width: 140 },
  { align: 'right' as const, dataIndex: 'payableTotal', key: 'payableTotal', title: $t('shell.orderRecycle.colPayableTotal'), width: 140 },
  { align: 'right' as const, dataIndex: 'profit', key: 'profit', title: $t('shell.orderRecycle.colProfit'), width: 140 },
  /**
   * 「原状态」排在当前状态之后：删除前是什么状态，决定了恢复后回到哪里，
   * 是按下恢复前最该看清的一列。目标站回收站也是这么排的。
   */
  { dataIndex: 'previousStatus', key: 'previousStatus', title: $t('shell.orderRecycle.colPreviousStatus'), width: 100 },
  { dataIndex: 'creatorName', key: 'creatorName', title: $t('shell.orderRecycle.colCreator'), width: 110 },
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('shell.orderRecycle.colCreatedAt'), width: 170 },
  { dataIndex: 'deletedAt', key: 'deletedAt', title: $t('shell.orderRecycle.colDeletedAt'), width: 170 },
  { key: 'action', title: $t('shell.orderRecycle.colAction'), width: 100 },
]);

const summary = computed(() => summarizeRecycle(items.value));
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const showTotal = (count: number) => $t('shell.orderRecycle.total', { total: count });
</script>

<template>
  <Page :description="$t('shell.orderRecycle.description')" :title="$t('shell.menu.orderRecycle')">
    <Alert
      v-if="!canRestore || forbidden"
      :message="$t('shell.orderRecycle.forbidden')"
      show-icon
      type="warning"
    />

    <Card v-else>
      <div class="mb-4 flex flex-wrap items-center gap-3">
        <InputSearch
          v-model:value="keywordInput"
          allow-clear
          class="w-80"
          :maxlength="100"
          :placeholder="$t('shell.orderRecycle.keywordPlaceholder')"
          @search="submitKeyword"
        />
        <Button @click="resetKeyword">{{ $t('shell.orderRecycle.reset') }}</Button>
        <span class="text-sm text-muted-foreground">{{ showTotal(total) }}</span>
        <div class="ml-auto flex items-center gap-2">
          <Button :loading="loading" @click="load">{{ $t('shell.orderRecycle.refresh') }}</Button>
          <Button @click="router.push('/orders')">{{ $t('shell.orderRecycle.backToList') }}</Button>
        </div>
      </div>

      <Alert
        v-if="loadFailed"
        class="mb-3"
        :description="$t('shell.orderRecycle.errorHint')"
        :message="loadFailed"
        show-icon
        type="error"
      >
        <template #action>
          <Button size="small" @click="load">{{ $t('shell.orderRecycle.retry') }}</Button>
        </template>
      </Alert>

      <p v-if="summary.count > 0" class="mb-3 text-sm text-muted-foreground">
        {{ $t('shell.orderRecycle.pageSummary', {
          count: summary.count,
          payable: formatMoney(summary.payableTotal),
          profit: formatMoney(summary.profit),
          receivable: formatMoney(summary.receivableTotal),
        }) }}
      </p>

      <Table
        :columns="columns"
        :data-source="items"
        :loading="loading"
        :pagination="false"
        :scroll="{ x: 1500 }"
        row-key="id"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'routeName'">{{ record.routeName ?? '—' }}</template>
          <template v-else-if="column.key === 'status'">
            <Tag :color="ORDER_STATUS_TAG_COLORS[record.status as OrderStatus]">
              {{ $t(recycleStatusLabelKey(record.status)) }}
            </Tag>
          </template>
          <template v-else-if="column.key === 'orderType'">
            {{ $t(recycleTypeLabelKey(record.orderType)) }}
          </template>
          <template v-else-if="column.key === 'departureDate'">
            {{ record.departureDate ?? '—' }}
          </template>
          <template
            v-else-if="['receivableTotal', 'payableTotal', 'profit'].includes(String(column.key))">
            <span :class="column.key === 'profit' ? (record.profit < 0 ? 'text-red-600' : 'text-green-600') : ''">
              {{ formatMoney(record[column.dataIndex as keyof typeof record]) }}
            </span>
          </template>
          <template v-else-if="column.key === 'previousStatus'">
            {{ record.previousStatus ? $t(recycleStatusLabelKey(record.previousStatus)) : '—' }}
          </template>
          <template v-else-if="column.key === 'creatorName'">{{ record.creatorName ?? '—' }}</template>
          <template v-else-if="column.key === 'createdAt'">{{ formatDateTime(record.createdAt) }}</template>
          <template v-else-if="column.key === 'deletedAt'">{{ formatDateTime(record.deletedAt) }}</template>
          <template v-else-if="column.key === 'action'">
            <Popconfirm
              :cancel-text="$t('shell.orderRecycle.cancel')"
              :ok-text="$t('shell.orderRecycle.restore')"
              :title="$t('shell.orderRecycle.restoreConfirm')"
              @confirm="restore(record as OrderRecycleBinItem)"
            >
              <Button :loading="restoringId === (record as OrderRecycleBinItem).id" size="small" type="link">
                {{ $t('shell.orderRecycle.restore') }}
              </Button>
            </Popconfirm>
          </template>
        </template>
        <template #emptyText>
          <div class="py-8 text-center text-muted-foreground">
            {{ state.keyword ? $t('shell.orderRecycle.emptyNoMatch') : $t('shell.orderRecycle.empty') }}
          </div>
        </template>
      </Table>

      <div v-if="total > 0" class="mt-4 flex justify-end">
        <Pagination
          :current="state.page"
          :page-size="state.pageSize"
          :page-size-options="pageSizeOptions"
          :show-total="showTotal"
          :total="total"
          show-quick-jumper
          show-size-changer
          @change="changePage"
        />
      </div>
    </Card>
  </Page>
</template>
