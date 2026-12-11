<script lang="ts" setup>
import type { OrderRecycleBinItem, OrderStatus, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PAGE_SIZE_OPTIONS, PERMISSIONS } from '@erp/contracts';
import { Button, InputSearch, message, Pagination, Popconfirm, Tag } from 'ant-design-vue';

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
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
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
      error_ instanceof ApiClientError ? error_.message : $t('shell.orderRecycle.restoreFailed'),
    );
  } finally {
    restoringId.value = null;
    await load();
  }
}

const summary = computed(() => summarizeRecycle(items.value));
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const showTotal = (count: number) => $t('shell.orderRecycle.total', { total: count });
</script>

<template>
  <div class="target-page order-recycle-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.menu.orderRecycle') }}</h5>
      <p class="mb-0">{{ $t('shell.orderRecycle.description') }}</p>
    </div>

    <div v-if="!canRestore || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('shell.orderRecycle.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-center gap-2">
          <InputSearch
            v-model:value="keywordInput"
            allow-clear
            style="width: 320px"
            :maxlength="100"
            :placeholder="$t('shell.orderRecycle.keywordPlaceholder')"
            @search="submitKeyword"
          />
          <Button @click="resetKeyword">{{ $t('shell.orderRecycle.reset') }}</Button>
          <span class="text-muted small">{{ showTotal(total) }}</span>
          <div class="ms-auto d-flex gap-2">
            <Button :loading="loading" @click="load">{{ $t('shell.orderRecycle.refresh') }}</Button>
            <Button @click="router.push('/orders')">
{{
              $t('shell.orderRecycle.backToList')
            }}
</Button>
          </div>
        </div>
      </div>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">
            <strong class="me-2">{{ loadFailed }}</strong
            >{{ $t('shell.orderRecycle.errorHint') }}
          </span>
          <Button size="small" @click="load">{{ $t('shell.orderRecycle.retry') }}</Button>
        </div>
      </div>

      <p v-if="summary.count > 0" class="text-muted small">
        {{
          $t('shell.orderRecycle.pageSummary', {
            count: summary.count,
            payable: formatMoney(summary.payableTotal),
            profit: formatMoney(summary.profit),
            receivable: formatMoney(summary.receivableTotal),
          })
        }}
      </p>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th style="width: 170px">{{ $t('shell.orderRecycle.colOrderNumber') }}</th>
                  <th style="width: 140px">{{ $t('shell.orderRecycle.colCustomer') }}</th>
                  <th>{{ $t('shell.orderRecycle.colRoute') }}</th>
                  <th style="width: 100px">{{ $t('shell.orderRecycle.colStatus') }}</th>
                  <th style="width: 110px">{{ $t('shell.orderRecycle.colType') }}</th>
                  <th style="width: 130px">{{ $t('shell.orderRecycle.colDepartureDate') }}</th>
                  <th class="text-end" style="width: 80px">
                    {{ $t('shell.orderRecycle.colPeople') }}
                  </th>
                  <th class="text-end" style="width: 140px">
                    {{ $t('shell.orderRecycle.colReceivableTotal') }}
                  </th>
                  <th class="text-end" style="width: 140px">
                    {{ $t('shell.orderRecycle.colPayableTotal') }}
                  </th>
                  <th class="text-end" style="width: 140px">
                    {{ $t('shell.orderRecycle.colProfit') }}
                  </th>
                  <th style="width: 100px">{{ $t('shell.orderRecycle.colPreviousStatus') }}</th>
                  <th style="width: 110px">{{ $t('shell.orderRecycle.colCreator') }}</th>
                  <th style="width: 170px">{{ $t('shell.orderRecycle.colCreatedAt') }}</th>
                  <th style="width: 170px">{{ $t('shell.orderRecycle.colDeletedAt') }}</th>
                  <th style="width: 100px">{{ $t('shell.orderRecycle.colAction') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="record in items" :key="record.id">
                  <td>
                    <code class="small">{{ record.orderNumber }}</code>
                  </td>
                  <td>{{ record.customerName }}</td>
                  <td>{{ record.routeName ?? '—' }}</td>
                  <td>
                    <Tag :color="ORDER_STATUS_TAG_COLORS[record.status as OrderStatus]">
                      {{ $t(recycleStatusLabelKey(record.status)) }}
                    </Tag>
                  </td>
                  <td>{{ $t(recycleTypeLabelKey(record.orderType)) }}</td>
                  <td>{{ record.departureDate ?? '—' }}</td>
                  <td class="text-end">{{ record.personCount }}</td>
                  <td class="text-end">{{ formatMoney(record.receivableTotal) }}</td>
                  <td class="text-end">{{ formatMoney(record.payableTotal) }}</td>
                  <td class="text-end" :class="record.profit < 0 ? 'text-danger' : 'text-success'">
                    {{ formatMoney(record.profit) }}
                  </td>
                  <td>
                    {{
                      record.previousStatus ? $t(recycleStatusLabelKey(record.previousStatus)) : '—'
                    }}
                  </td>
                  <td>{{ record.creatorName ?? '—' }}</td>
                  <td>{{ formatDateTime(record.createdAt) }}</td>
                  <td>{{ formatDateTime(record.deletedAt) }}</td>
                  <td>
                    <Popconfirm
                      :cancel-text="$t('shell.orderRecycle.cancel')"
                      :ok-text="$t('shell.orderRecycle.restore')"
                      :title="$t('shell.orderRecycle.restoreConfirm')"
                      @confirm="restore(record)"
                    >
                      <Button :loading="restoringId === record.id" size="small" type="link">
                        {{ $t('shell.orderRecycle.restore') }}
                      </Button>
                    </Popconfirm>
                  </td>
                </tr>
                <tr v-if="items.length === 0">
                  <td class="text-center text-muted py-5" colspan="15">
                    {{
                      loading
                        ? $t('common.loading')
                        : state.keyword
                          ? $t('shell.orderRecycle.emptyNoMatch')
                          : $t('shell.orderRecycle.empty')
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-if="total > 0" class="d-flex justify-content-end p-3">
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
        </div>
      </div>
    </template>
  </div>
</template>
