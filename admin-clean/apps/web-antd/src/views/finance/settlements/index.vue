<script lang="ts" setup>
import type {
  PaymentMethod,
  SettlementBatch,
  SettlementBatchDetail,
  SettlementStatus,
} from '@erp/contracts';

import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  authorizationForRole,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
  SETTLEMENT_SORT_FIELDS,
  type SortOrder,
} from '@erp/contracts';
import { Drawer, message, Modal, Pagination, Select, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { PAYMENT_METHOD_LABEL_KEYS } from '../finance-application-display';
import SettlementCreateModal from './settlement-create-modal.vue';
import {
  cancelNeedsReason,
  canCancelSettlement,
  canConfirmSettlement,
  formatPeriodMonth,
  isSettlementSortField,
  readSettlementQuery,
  SETTLEMENT_STATUS_LABEL_KEYS,
  SETTLEMENT_STATUSES_ORDER,
  type SettlementQueryState,
  settlementSortOrderFor,
  toSettlementQuery,
} from './settlement-display';

defineOptions({ name: 'FinanceSettlements' });

/**
 * 批量结算分两步：先在弹窗里选明细、填月份与方式，复核合计后才提交。
 * 列表页只负责批次的生命周期：草稿可确认、已确认可作废（必须写原因）、已作废没有后续动作。
 * 能结多少由服务端 remainingAmount 给，页面不做应付减已结。
 */
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_WRITE));

const state = ref<SettlementQueryState>(
  readSettlementQuery(route.query as Record<string, unknown>),
);
const items = ref<SettlementBatch[]>([]);
const total = ref(0);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');
let requestSeq = 0;

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

const statusOptions = computed(() =>
  SETTLEMENT_STATUSES_ORDER.map((value) => ({
    label: $t(SETTLEMENT_STATUS_LABEL_KEYS[value]),
    value,
  })),
);
const supplierOptions = ref<{ label: string; value: string }[]>([]);

/** 从应付明细带过来的供应商：只作为初始筛选，可一键清掉。 */
const presetSupplierName = computed(() => {
  const raw = route.query.supplierName;
  return typeof raw === 'string' ? raw : '';
});
const hasPresetSupplier = computed(() => Boolean(state.value.supplierId));

const createOpen = ref(false);
const detailOpen = ref(false);
const detail = ref<null | SettlementBatchDetail>(null);
const detailLoading = ref(false);
const detailError = ref('');
const actingId = ref('');

/** 作废：先弹原因框，必填与否由批次状态决定。 */
const cancelTarget = ref<null | SettlementBatch | SettlementBatchDetail>(null);
const cancelOpen = ref(false);
const cancelReason = ref('');
const cancelling = ref(false);
const cancelError = ref('');

async function loadSuppliers(): Promise<void> {
  try {
    const result = await authStore.api.call('listSuppliers', {
      body: { order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
    supplierOptions.value = result.items.map((item) => ({ label: item.name, value: item.id }));
  } catch {
    supplierOptions.value = [];
  }
}

async function load(): Promise<void> {
  const seq = ++requestSeq;
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  const current = state.value;
  try {
    const result = await authStore.api.call('listSettlements', {
      body: {
        order: current.order,
        page: current.page,
        pageSize: current.pageSize,
        sort: current.sort,
        ...(current.status === 'all' ? {} : { status: current.status }),
        ...(current.supplierId ? { supplierId: current.supplierId } : {}),
      },
    });
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
    viewState.value = 'ready';
  } catch (error_) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.loadFailed');
  }
}

async function applyState(patch: Partial<SettlementQueryState>): Promise<void> {
  state.value = { ...state.value, ...patch };
  if (state.value.page < 1) state.value.page = 1;
  await router.replace({ query: toSettlementQuery(state.value) });
  await load();
}

/** Select 的 change 给的是宽类型，收窄一次再接状态，避免模板里写类型标注。 */
function onStatusSelect(value: unknown): void {
  state.value.status = typeof value === 'string' && value ? (value as SettlementStatus) : 'all';
  void applyState({ page: 1 });
}

function onSupplierChange(): void {
  void applyState({ page: 1 });
}

function clearPresetSupplier(): void {
  void applyState({ page: 1, supplierId: '' });
}

function onPageChange(page: number, pageSize: number): void {
  void applyState({ page: pageSize === state.value.pageSize ? page : 1, pageSize });
}

function onTableChange(
  _pagination: unknown,
  _filters: unknown,
  sorter:
    | { columnKey?: number | string; order?: null | string }
    | { columnKey?: number | string; order?: null | string }[],
): void {
  const active = Array.isArray(sorter) ? sorter[0] : sorter;
  const key = typeof active?.columnKey === 'string' ? active.columnKey : '';
  const sort = isSettlementSortField(key) ? key : state.value.sort;
  void applyState({
    order: active?.order === 'ascend' ? 'asc' : 'desc',
    page: 1,
    sort,
  });
}

async function openDetail(batchId: string): Promise<void> {
  detailOpen.value = true;
  detailLoading.value = true;
  detailError.value = '';
  detail.value = null;
  try {
    const result = await authStore.api.call('getSettlement', { params: { batchId } });
    detail.value = result.settlement;
  } catch (error_) {
    detailError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.detailFailed');
  } finally {
    detailLoading.value = false;
  }
}

/** 表格 bodyCell 的 record 是 antd 的宽类型，收窄一次再用，别在模板里到处断言。 */
function asSettlementBatch(record: unknown): SettlementBatch {
  return record as SettlementBatch;
}

/** 确认是不可逆动作：锁定的应付明细会退出候选，所以在弹窗里写清影响。 */
function askConfirm(row: SettlementBatch): void {
  Modal.confirm({
    cancelText: $t('finance-pages.common.cancel'),
    content: $t('finance-pages.settlements.confirmContent'),
    okText: $t('finance-pages.settlements.confirm'),
    onOk: () => submitConfirm(row.id),
    title: $t('finance-pages.settlements.confirmTitle'),
  });
}

async function submitConfirm(batchId: string): Promise<void> {
  if (actingId.value) return;
  actingId.value = batchId;
  try {
    await authStore.api.call('confirmSettlement', { params: { batchId } });
    message.success($t('finance-pages.settlements.confirmed'));
    await load();
    if (detailOpen.value && detail.value) await openDetail(detail.value.id);
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.actionFailed');
  } finally {
    actingId.value = '';
  }
}

function askCancel(row: SettlementBatch | SettlementBatchDetail): void {
  cancelTarget.value = row;
  cancelReason.value = '';
  cancelError.value = '';
  cancelOpen.value = true;
}

async function submitCancel(): Promise<void> {
  const target = cancelTarget.value;
  if (!target || cancelling.value) return;
  const reason = cancelReason.value.trim().slice(0, 500);
  if (cancelNeedsReason(target.status) && !reason) {
    cancelError.value = $t('finance-pages.settlements.cancelReasonRequired');
    return;
  }
  cancelling.value = true;
  cancelError.value = '';
  try {
    await authStore.api.call('cancelSettlement', {
      body: { ...(reason ? { reason } : {}) },
      params: { batchId: target.id },
    });
    message.success($t('finance-pages.settlements.cancelled'));
    cancelOpen.value = false;
    cancelTarget.value = null;
    await load();
    if (detailOpen.value && detail.value) await openDetail(detail.value.id);
  } catch (error_) {
    cancelError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.actionFailed');
  } finally {
    cancelling.value = false;
  }
}

function onCreated(batchId: string): void {
  message.success($t('finance-pages.settlements.created'));
  void load();
  void openDetail(batchId);
}

watch(
  () => route.query,
  (next) => {
    const parsed = readSettlementQuery(next as Record<string, unknown>);
    const same =
      parsed.order === state.value.order &&
      parsed.page === state.value.page &&
      parsed.pageSize === state.value.pageSize &&
      parsed.sort === state.value.sort &&
      parsed.status === state.value.status &&
      parsed.supplierId === state.value.supplierId;
    if (same) return;
    state.value = parsed;
    void load();
  },
);

onMounted(() => {
  void load();
  void loadSuppliers();
});

interface ColumnSpec {
  align?: 'left' | 'right';
  dataIndex: string;
  key: string;
  sorter?: boolean;
  sortOrder?: 'ascend' | 'descend' | null;
  title: string;
  width?: number;
}

const columns = computed<ColumnSpec[]>(() => {
  const sortState = { order: state.value.order as SortOrder, sort: state.value.sort };
  const sortable = (field: (typeof SETTLEMENT_SORT_FIELDS)[number]): Partial<ColumnSpec> => ({
    sorter: true,
    sortOrder: settlementSortOrderFor(sortState.sort, sortState.order, field),
  });
  return [
    {
      dataIndex: 'supplierName',
      key: 'supplierName',
      title: $t('finance-pages.settlements.colSupplier'),
      width: 170,
    },
    {
      dataIndex: 'periodMonth',
      key: 'periodMonth',
      title: $t('finance-pages.settlements.colPeriod'),
      width: 130,
      ...sortable('periodMonth'),
    },
    {
      align: 'right',
      dataIndex: 'totalAmount',
      key: 'totalAmount',
      title: $t('finance-pages.settlements.colAmount'),
      width: 140,
      ...sortable('totalAmount'),
    },
    {
      align: 'right',
      dataIndex: 'itemCount',
      key: 'itemCount',
      title: $t('finance-pages.settlements.colItems'),
      width: 90,
    },
    {
      dataIndex: 'method',
      key: 'method',
      title: $t('finance-pages.settlements.colMethod'),
      width: 110,
    },
    {
      dataIndex: 'status',
      key: 'status',
      title: $t('finance-pages.settlements.colStatus'),
      width: 100,
    },
    {
      dataIndex: 'createdAt',
      key: 'createdAt',
      title: $t('finance-pages.settlements.colCreatedAt'),
      width: 170,
      ...sortable('createdAt'),
    },
    {
      dataIndex: 'action',
      key: 'action',
      title: $t('finance-pages.settlements.colAction'),
      width: 190,
    },
  ];
});

const detailItems = computed(() => detail.value?.items ?? []);

interface DetailColumnSpec {
  align?: 'left' | 'right';
  dataIndex: string;
  key: string;
  title: string;
  width?: number;
}

const detailColumns: DetailColumnSpec[] = [
  {
    dataIndex: 'orderNumber',
    key: 'orderNumber',
    title: $t('finance-pages.settlements.itemOrder'),
    width: 160,
  },
  { dataIndex: 'payableName', key: 'payableName', title: $t('finance-pages.settlements.itemName') },
  {
    align: 'right',
    dataIndex: 'amount',
    key: 'amount',
    title: $t('finance-pages.settlements.itemAmount'),
    width: 130,
  },
  {
    dataIndex: 'confirmed',
    key: 'confirmed',
    title: $t('finance-pages.settlements.itemLocked'),
    width: 100,
  },
];

function methodLabel(method: PaymentMethod | string): string {
  const key = PAYMENT_METHOD_LABEL_KEYS[method as PaymentMethod];
  return key ? $t(key) : String(method);
}

function statusLabel(status: SettlementStatus): string {
  return $t(SETTLEMENT_STATUS_LABEL_KEYS[status]);
}
</script>

<template>
  <div class="target-page settlements-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-journal-check"></i></span>
      <div>
        <h5>{{ $t('finance-pages.menu.batchSettle') }}</h5>
        <p>{{ $t('finance-pages.settlements.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead || viewState === 'forbidden'" class="alert alert-warning" role="alert">
      {{ $t('finance-pages.settlements.forbidden') }}
    </div>

    <div v-else class="card oms-card">
      <div class="card-body">
        <div
          v-if="viewState === 'error'"
          class="alert alert-danger d-flex justify-content-between align-items-center"
          role="alert"
        >
          <span>{{ errorText || $t('finance-pages.settlements.loadFailed') }}</span>
          <button type="button" class="btn btn-sm btn-outline-secondary" @click="load">
            {{ $t('finance-pages.common.retry') }}
          </button>
        </div>
        <div
          v-if="hasPresetSupplier"
          class="alert alert-info d-flex justify-content-between align-items-center mb-3"
        >
          <span>{{
            $t('finance-pages.settlements.fromPayableHint', {
              filter: presetSupplierName || state.supplierId,
            })
          }}</span>
          <button type="button" class="btn btn-sm btn-link p-0" @click="clearPresetSupplier">
            {{ $t('finance-pages.settlements.clearFilter') }}
          </button>
        </div>

        <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
          <Select
            v-model:value="state.supplierId"
            allow-clear
            class="w-56"
            :options="supplierOptions"
            :placeholder="$t('finance-pages.settlements.supplierPlaceholder')"
            show-search
            option-filter-prop="label"
            @change="onSupplierChange"
          />
          <Select
            :value="state.status === 'all' ? undefined : state.status"
            allow-clear
            class="w-44"
            :options="statusOptions"
            :placeholder="$t('finance-pages.settlements.statusPlaceholder')"
            @change="onStatusSelect"
          />
          <span class="text-muted small">{{
            $t('finance-pages.settlements.total', { total })
          }}</span>
          <button type="button" class="btn btn-primary btn-sm ms-auto" @click="createOpen = true">
            {{ $t('finance-pages.settlements.create') }}
          </button>
        </div>

        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table">
            <thead>
              <tr>
                <th v-for="column in columns" :key="column.key">
                  <button
                    v-if="column.sorter"
                    type="button"
                    class="btn btn-link btn-sm p-0 text-decoration-none"
                    @click="
                      onTableChange(null, null, {
                        columnKey: column.key,
                        order: column.sortOrder === 'ascend' ? 'descend' : 'ascend',
                      })
                    "
                  >
                    {{ column.title }}
                    {{
                      column.sortOrder === 'ascend'
                        ? '▲'
                        : column.sortOrder === 'descend'
                          ? '▼'
                          : '↕'
                    }}
                  </button>
                  <span v-else>{{ column.title }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in items" :key="row.id">
                <td v-for="column in columns" :key="column.key">
                  <a
                    v-if="column.key === 'supplierName'"
                    class="text-primary"
                    href="javascript:void(0)"
                    @click="openDetail(row.id)"
                    >{{ row.supplierName }}</a
                  >
                  <span v-else-if="column.key === 'periodMonth'">{{
                    formatPeriodMonth(row.periodMonth)
                  }}</span>
                  <span v-else-if="column.key === 'totalAmount'" class="fw-semibold">{{
                    formatMoney(row.totalAmount)
                  }}</span>
                  <span v-else-if="column.key === 'method'">{{ methodLabel(row.method) }}</span>
                  <span
                    v-else-if="column.key === 'status'"
                    class="badge bg-light text-dark border"
                    >{{ statusLabel(row.status) }}</span
                  >
                  <span v-else-if="column.key === 'createdAt'">{{
                    formatDateTime(row.createdAt)
                  }}</span>
                  <span v-else-if="column.key === 'action'" class="d-flex flex-wrap gap-1">
                    <button
                      type="button"
                      class="btn btn-sm btn-link p-0"
                      @click="openDetail(row.id)"
                    >
                      {{ $t('finance-pages.settlements.detail') }}
                    </button>
                    <button
                      v-if="canConfirmSettlement(row.status)"
                      type="button"
                      class="btn btn-sm btn-link p-0"
                      @click="askConfirm(asSettlementBatch(row))"
                    >
                      {{ $t('finance-pages.settlements.confirm') }}
                    </button>
                    <button
                      v-if="canCancelSettlement(row.status)"
                      type="button"
                      class="btn btn-sm btn-link p-0 text-danger"
                      @click="askCancel(asSettlementBatch(row))"
                    >
                      {{ $t('finance-pages.settlements.cancel') }}
                    </button>
                  </span>
                  <span v-else>{{ row[column.dataIndex as keyof SettlementBatch] }}</span>
                </td>
              </tr>
              <tr v-if="items.length === 0">
                <td :colspan="columns.length" class="text-center text-muted py-4">
                  <p class="mb-2">{{ $t('finance-pages.settlements.empty') }}</p>
                  <button type="button" class="btn btn-primary btn-sm" @click="createOpen = true">
                    {{ $t('finance-pages.settlements.create') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="total > 0" class="d-flex justify-content-end mt-3">
          <Pagination
            :current="state.page"
            :page-size="state.pageSize"
            :page-size-options="pageSizeOptions"
            :total="total"
            show-size-changer
            @change="onPageChange"
          />
        </div>
      </div>
    </div>

    <SettlementCreateModal
      v-model:open="createOpen"
      :preset-supplier-id="state.supplierId || undefined"
      :supplier-options="supplierOptions"
      @created="onCreated"
      @error="(text: string) => (errorText = text)"
    />

    <Drawer
      v-model:open="detailOpen"
      :title="$t('finance-pages.settlements.detailTitle')"
      :width="760"
    >
      <p v-if="detailLoading" class="text-muted small">
        {{ $t('finance-pages.settlements.detailLoading') }}
      </p>
      <div v-else-if="detailError" class="alert alert-danger" role="alert">{{ detailError }}</div>
      <template v-else-if="detail">
        <div class="row g-2 mb-3">
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colSupplier') }}</span>
            <div>{{ detail.supplierName }}</div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colPeriod') }}</span>
            <div>{{ formatPeriodMonth(detail.periodMonth) }}</div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colMethod') }}</span>
            <div>{{ methodLabel(detail.method) }}</div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colStatus') }}</span>
            <div>
              <span class="badge bg-light text-dark border">{{ statusLabel(detail.status) }}</span>
            </div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colAmount') }}</span>
            <div class="fw-semibold">{{ formatMoney(detail.totalAmount) }}</div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colItems') }}</span>
            <div>{{ detail.itemCount }}</div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{ $t('finance-pages.settlements.colCreatedAt') }}</span>
            <div>{{ formatDateTime(detail.createdAt) }}</div>
          </div>
          <div class="col-md-6">
            <span class="text-muted small">{{
              $t('finance-pages.settlements.colCancelReason')
            }}</span>
            <div>{{ detail.cancelReason || $t('finance-pages.common.none') }}</div>
          </div>
        </div>
        <h3 class="h6 fw-semibold mb-2">{{ $t('finance-pages.settlements.itemsSection') }}</h3>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table">
            <thead>
              <tr>
                <th v-for="column in detailColumns" :key="column.key">{{ column.title }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in detailItems" :key="item.id">
                <td>{{ item.orderNumber }}</td>
                <td>{{ item.payableName }}</td>
                <td class="text-end">{{ formatMoney(item.amount) }}</td>
                <td>
                  {{
                    item.confirmed
                      ? $t('finance-pages.settlements.itemYes')
                      : $t('finance-pages.settlements.itemNo')
                  }}
                </td>
              </tr>
              <tr v-if="detailItems.length === 0">
                <td :colspan="detailColumns.length" class="text-center text-muted">
                  {{ $t('finance-pages.common.none') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="d-flex gap-2 mt-3">
          <button
            v-if="canConfirmSettlement(detail.status)"
            type="button"
            class="btn btn-primary btn-sm"
            @click="askConfirm(detail)"
          >
            {{ $t('finance-pages.settlements.confirm') }}
          </button>
          <button
            v-if="canCancelSettlement(detail.status)"
            type="button"
            class="btn btn-outline-danger btn-sm"
            @click="askCancel(detail)"
          >
            {{ $t('finance-pages.settlements.cancel') }}
          </button>
        </div>
      </template>
    </Drawer>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :confirm-loading="cancelling"
      :mask-closable="!cancelling"
      :ok-text="$t('finance-pages.settlements.cancel')"
      :open="cancelOpen"
      :title="$t('finance-pages.settlements.cancelTitle')"
      destroy-on-close
      @cancel="cancelOpen = false"
      @ok="submitCancel"
    >
      <p class="text-muted small mb-3">{{ $t('finance-pages.settlements.cancelHint') }}</p>
      <Textarea
        v-model:value="cancelReason"
        :maxlength="500"
        :placeholder="$t('finance-pages.settlements.cancelReasonPlaceholder')"
        :rows="3"
        show-count
      />
      <div v-if="cancelError" class="alert alert-danger mt-3" role="alert">{{ cancelError }}</div>
    </Modal>
  </div>
</template>
