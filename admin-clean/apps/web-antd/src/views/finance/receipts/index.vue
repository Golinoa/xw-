<script lang="ts" setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  authorizationForRole,
  PAGE_SIZE_OPTIONS,
  type OutstandingFilter,
  PERMISSIONS,
  type SortOrder,
} from '@erp/contracts';
import { InputSearch, Pagination, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  batchSettleQuery,
  type FinanceKind,
  financeDescriptionKey,
  type FinanceQueryState,
  type FinanceRow,
  type FinanceSortField,
  financeRowStatusLabelKey,
  financeRowStatusOf,
  financeSummaryLabels,
  financeTitleKey,
  OUTSTANDING_CHOICES,
  type OutstandingChoice,
  outstandingLabelKey,
  readFinanceQuery,
  readFinanceSort,
  rowOutstanding,
  sortOrderFor,
  sumFinanceRows,
  toFinanceQuery,
  toFinanceRow,
  toOutstandingFilter,
} from './finance-display';

defineOptions({ name: 'FinanceReceipts' });

/**
 * 应收与应付共用一套视图，靠路由 props 的 kind 决定列与文案。
 * 页签由路由决定，页面内部不再切换，也不把 tab 写进地址栏——一份状态只有一个真源。
 */
const props = defineProps<{ kind: FinanceKind }>();

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));

const state = ref<FinanceQueryState>(readFinanceQuery(route.query as Record<string, unknown>));
const keywordInput = ref(state.value.keyword);
const rows = ref<FinanceRow[]>([]);
const total = ref(0);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');
let requestSeq = 0;

const kind = computed<FinanceKind>(() => props.kind);
const summary = computed(() => sumFinanceRows(rows.value));
const summaryLabels = computed(() => financeSummaryLabels(kind.value));
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const outstandingOptions = computed(() =>
  OUTSTANDING_CHOICES.map((value) => ({ label: $t(outstandingLabelKey(value)), value })),
);
const outstandingSelect = computed({
  get: () => state.value.outstanding,
  set: (value: OutstandingChoice) => {
    state.value.outstanding = value;
  },
});

async function load(): Promise<void> {
  const seq = ++requestSeq;
  if (!canRead.value) {
    rows.value = [];
    total.value = 0;
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  const current = state.value;
  const outstanding: OutstandingFilter | undefined = toOutstandingFilter(current.outstanding);
  const body = {
    order: current.order,
    page: current.page,
    pageSize: current.pageSize,
    sort: current.sort,
    ...(current.keyword ? { keyword: current.keyword } : {}),
    ...(outstanding ? { outstanding } : {}),
  };
  try {
    const page =
      kind.value === 'receivable'
        ? await authStore.api.call('listReceivables', { body })
        : await authStore.api.call('listPayables', { body });
    if (seq !== requestSeq) return;
    rows.value = page.items.map((item) => toFinanceRow(item));
    total.value = page.total;
    viewState.value = 'ready';
  } catch (error_) {
    if (seq !== requestSeq) return;
    rows.value = [];
    total.value = 0;
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError ? error_.message : $t('finance-pages.receipts.loadFailed');
  }
}

async function applyState(patch: Partial<FinanceQueryState>): Promise<void> {
  state.value = { ...state.value, ...patch };
  if (state.value.page < 1) state.value.page = 1;
  await router.replace({ query: toFinanceQuery(state.value) });
  await load();
}

function submitKeyword(): void {
  void applyState({ keyword: keywordInput.value.trim().slice(0, 100), page: 1 });
}

function onOutstandingChange(): void {
  void applyState({ page: 1 });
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
  const next = readFinanceSort(sorter);
  void applyState({ order: next.order, page: 1, sort: next.sort });
}

function openOrder(row: FinanceRow): void {
  void router.push({ path: '/orders', query: { keyword: row.orderNumber } });
}

function openBatchSettle(row: FinanceRow): void {
  const query = batchSettleQuery(row);
  if (!query) return;
  void router.push({ path: '/supplier-payments/batch-settle', query });
}

watch(
  () => route.query,
  (next) => {
    const parsed = readFinanceQuery(next as Record<string, unknown>);
    const same =
      parsed.keyword === state.value.keyword &&
      parsed.order === state.value.order &&
      parsed.outstanding === state.value.outstanding &&
      parsed.page === state.value.page &&
      parsed.pageSize === state.value.pageSize &&
      parsed.sort === state.value.sort;
    if (same) return;
    state.value = parsed;
    keywordInput.value = parsed.keyword;
    void load();
  },
);

watch(
  () => state.value.keyword,
  (keyword) => {
    if (keyword !== keywordInput.value) keywordInput.value = keyword;
  },
);

onMounted(() => {
  void load();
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
  const amountSort = (field: FinanceSortField): Partial<ColumnSpec> => ({
    sorter: true,
    sortOrder: sortOrderFor(sortState, field),
  });
  const head: ColumnSpec = {
    dataIndex: 'orderNumber',
    key: 'orderNumber',
    title: $t('finance-pages.receipts.colOrderNumber'),
    width: 170,
  };
  const nameColumn: ColumnSpec = {
    dataIndex: 'name',
    key: 'name',
    title: $t('finance-pages.receipts.colName'),
  };
  const statusColumn: ColumnSpec = {
    dataIndex: 'status',
    key: 'status',
    title: $t('finance-pages.receipts.colStatus'),
    width: 110,
  };
  const actionColumn: ColumnSpec = {
    dataIndex: 'action',
    key: 'action',
    title: $t('finance-pages.receipts.colAction'),
    width: kind.value === 'payable' ? 190 : 110,
  };
  if (kind.value === 'receivable') {
    return [
      head,
      {
        dataIndex: 'customerName',
        key: 'customerName',
        title: $t('finance-pages.receipts.colCustomer'),
        width: 140,
      },
      nameColumn,
      {
        align: 'right',
        dataIndex: 'amount',
        key: 'amount',
        title: $t('finance-pages.receipts.colReceivableAmount'),
        width: 130,
        ...amountSort('amount'),
      },
      {
        align: 'right',
        dataIndex: 'confirmedAmount',
        key: 'confirmedAmount',
        title: $t('finance-pages.receipts.colConfirmedIn'),
        width: 130,
      },
      {
        align: 'right',
        dataIndex: 'pendingAmount',
        key: 'pendingAmount',
        title: $t('finance-pages.receipts.colPending'),
        width: 120,
      },
      {
        align: 'right',
        dataIndex: 'availableAmount',
        key: 'availableAmount',
        title: $t('finance-pages.receipts.colAvailable'),
        width: 130,
        ...amountSort('availableAmount'),
      },
      statusColumn,
      actionColumn,
    ];
  }
  return [
    head,
    {
      dataIndex: 'supplierName',
      key: 'supplierName',
      title: $t('finance-pages.receipts.colSupplier'),
      width: 160,
    },
    nameColumn,
    {
      align: 'right',
      dataIndex: 'amount',
      key: 'amount',
      title: $t('finance-pages.receipts.colPayableAmount'),
      width: 130,
      ...amountSort('amount'),
    },
    {
      align: 'right',
      dataIndex: 'confirmedAmount',
      key: 'confirmedAmount',
      title: $t('finance-pages.receipts.colConfirmedOut'),
      width: 130,
    },
    {
      align: 'right',
      dataIndex: 'outstanding',
      key: 'outstanding',
      title: $t('finance-pages.receipts.colUnpaid'),
      width: 130,
    },
    statusColumn,
    actionColumn,
  ];
});
</script>

<template>
  <div class="target-page receipts-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-cash-coin"></i></span>
      <div>
        <h5>{{ $t(financeTitleKey(kind)) }}</h5>
        <p>{{ $t(financeDescriptionKey(kind)) }}</p>
      </div>
    </div>

    <div v-if="!canRead || viewState === 'forbidden'" class="alert alert-warning" role="alert">
      {{ $t('finance-pages.receipts.forbidden') }}
    </div>

    <div v-else class="card oms-card">
      <div class="card-body">
        <div
          v-if="viewState === 'error'"
          class="alert alert-danger d-flex justify-content-between align-items-center"
          role="alert"
        >
          <span>{{ errorText || $t('finance-pages.receipts.loadFailed') }}</span>
          <button type="button" class="btn btn-sm btn-outline-secondary" @click="load">
            {{ $t('finance-pages.common.retry') }}
          </button>
        </div>

        <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
          <InputSearch
            v-model:value="keywordInput"
            allow-clear
            class="w-64"
            :maxlength="100"
            :placeholder="$t('finance-pages.receipts.keywordPlaceholder')"
            @search="submitKeyword"
          />
          <Select
            v-model:value="outstandingSelect"
            class="w-44"
            :options="outstandingOptions"
            @change="onOutstandingChange"
          />
          <span class="text-muted small ms-auto">{{
            $t('finance-pages.receipts.totalLabel', { total })
          }}</span>
        </div>

        <div class="row g-3 mb-3">
          <div class="col-6 col-lg-3">
            <div class="card oms-card h-100">
              <div class="card-body">
                <div class="text-muted small">
                  {{ $t(summaryLabels.amount) }}（{{ $t('finance-pages.common.pageTotal') }}）
                </div>
                <div class="fs-5 fw-semibold mt-1">{{ formatMoney(summary.amountTotal) }}</div>
              </div>
            </div>
          </div>
          <div class="col-6 col-lg-3">
            <div class="card oms-card h-100">
              <div class="card-body">
                <div class="text-muted small">
                  {{ $t(summaryLabels.confirmed) }}（{{ $t('finance-pages.common.pageTotal') }}）
                </div>
                <div class="fs-5 fw-semibold mt-1">{{ formatMoney(summary.confirmedTotal) }}</div>
              </div>
            </div>
          </div>
          <div class="col-6 col-lg-3">
            <div class="card oms-card h-100">
              <div class="card-body">
                <div class="text-muted small">
                  {{ $t(summaryLabels.outstanding) }}（{{ $t('finance-pages.common.pageTotal') }}）
                </div>
                <div class="fs-5 fw-semibold mt-1">{{ formatMoney(summary.outstandingTotal) }}</div>
              </div>
            </div>
          </div>
          <div class="col-6 col-lg-3">
            <div class="card oms-card h-100">
              <div class="card-body">
                <div class="text-muted small">
                  {{ $t('finance-pages.receipts.colPending') }}（{{
                    $t('finance-pages.common.pageTotal')
                  }}）
                </div>
                <div class="fs-5 fw-semibold mt-1">{{ formatMoney(summary.pendingTotal) }}</div>
              </div>
            </div>
          </div>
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
              <tr v-for="row in rows" :key="row.id">
                <td v-for="column in columns" :key="column.key">
                  <a
                    v-if="column.key === 'orderNumber'"
                    class="text-primary"
                    href="javascript:void(0)"
                    @click="openOrder(row)"
                    >{{ row.orderNumber }}</a
                  >
                  <span v-else-if="column.key === 'supplierName'">{{
                    row.supplierName ?? $t('finance-pages.common.none')
                  }}</span>
                  <span v-else-if="column.key === 'customerName'">{{
                    row.customerName || $t('finance-pages.common.none')
                  }}</span>
                  <span v-else-if="column.key === 'name'">{{
                    row.name || $t('finance-pages.common.none')
                  }}</span>
                  <span v-else-if="column.key === 'outstanding'">{{
                    formatMoney(rowOutstanding(row))
                  }}</span>
                  <span
                    v-else-if="
                      column.key === 'amount' ||
                      column.key === 'confirmedAmount' ||
                      column.key === 'pendingAmount' ||
                      column.key === 'availableAmount'
                    "
                    >{{ formatMoney(row[column.key]) }}</span
                  >
                  <span v-else-if="column.key === 'status'" class="badge bg-light text-dark border">
                    {{ $t(financeRowStatusLabelKey(financeRowStatusOf(row))) }}
                  </span>
                  <span v-else-if="column.key === 'action'" class="d-flex gap-2">
                    <button type="button" class="btn btn-sm btn-link p-0" @click="openOrder(row)">
                      {{ $t('finance-pages.receipts.actionViewOrder') }}
                    </button>
                    <button
                      v-if="kind === 'payable' && batchSettleQuery(row)"
                      type="button"
                      class="btn btn-sm btn-link p-0"
                      @click="openBatchSettle(row)"
                    >
                      {{ $t('finance-pages.receipts.actionBatchSettle') }}
                    </button>
                  </span>
                  <span v-else>{{ row[column.dataIndex as keyof FinanceRow] }}</span>
                </td>
              </tr>
              <tr v-if="rows.length === 0">
                <td :colspan="columns.length" class="text-center text-muted py-4">
                  <p class="mb-1">{{ $t('finance-pages.receipts.empty') }}</p>
                  <p class="small mb-2">{{ $t('finance-pages.receipts.emptyActionHint') }}</p>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    @click="router.push({ path: '/orders' })"
                  >
                    {{ $t('finance-pages.receipts.actionViewOrder') }}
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
        <p class="text-muted small mt-3 mb-1">{{ $t('finance-pages.receipts.pageSummaryHint') }}</p>
        <p class="text-muted small mb-1">{{ $t('finance-pages.receipts.fullTotalGap') }}</p>
        <p class="text-muted small mb-0">{{ $t('finance-pages.receipts.serverComputedHint') }}</p>
      </div>
    </div>
  </div>
</template>
