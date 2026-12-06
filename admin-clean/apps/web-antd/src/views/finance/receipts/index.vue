<script lang="ts" setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { Page } from '@vben/common-ui';

import {
  authorizationForRole,
  PAGE_SIZE_OPTIONS,
  type OutstandingFilter,
  PERMISSIONS,
  type SortOrder,
} from '@erp/contracts';
import { Alert, Button, Card, InputSearch, Pagination, Select, Table, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  batchSettleQuery,
  FINANCE_ROW_STATUS_TAG_COLORS,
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

/** 表格槽位的 record 是宽类型，只在模板边界收窄一次；业务函数签名保持严格。 */
function asFinanceRow(record: unknown): FinanceRow {
  return record as FinanceRow;
}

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
  sorter: { columnKey?: number | string; order?: null | string } | { columnKey?: number | string; order?: null | string }[],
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
  <Page :description="$t(financeDescriptionKey(kind))" :title="$t(financeTitleKey(kind))">
    <Alert
      v-if="!canRead || viewState === 'forbidden'"
      :message="$t('finance-pages.receipts.forbidden')"
      show-icon
      type="warning"
    />

    <Card v-else>
      <Alert
        v-if="viewState === 'error'"
        :message="errorText || $t('finance-pages.receipts.loadFailed')"
        closable
        show-icon
        type="error"
        @close="load"
      >
        <template #action>
          <Button size="small" @click="load">{{ $t('finance-pages.common.retry') }}</Button>
        </template>
      </Alert>

      <div class="mb-4 flex flex-wrap items-center gap-3">
        <InputSearch
          v-model:value="keywordInput"
          allow-clear
          class="w-60"
          :maxlength="100"
          :placeholder="$t('finance-pages.receipts.keywordPlaceholder')"
          @search="submitKeyword"
        />
        <Select
          v-model:value="outstandingSelect"
          class="w-40"
          :options="outstandingOptions"
          @change="onOutstandingChange"
        />
        <span class="text-sm text-muted-foreground">
          {{ $t('finance-pages.receipts.totalLabel', { total }) }}
        </span>
      </div>

      <div class="mb-4 grid gap-3 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div class="text-xs text-muted-foreground">
            {{ $t(summaryLabels.amount) }}（{{ $t('finance-pages.common.pageTotal') }}）
          </div>
          <div class="text-lg font-semibold">{{ formatMoney(summary.amountTotal) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground">
            {{ $t(summaryLabels.confirmed) }}（{{ $t('finance-pages.common.pageTotal') }}）
          </div>
          <div class="text-lg font-semibold">{{ formatMoney(summary.confirmedTotal) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground">
            {{ $t(summaryLabels.outstanding) }}（{{ $t('finance-pages.common.pageTotal') }}）
          </div>
          <div class="text-lg font-semibold">{{ formatMoney(summary.outstandingTotal) }}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground">
            {{ $t('finance-pages.receipts.colPending') }}（{{ $t('finance-pages.common.pageTotal') }}）
          </div>
          <div class="text-lg font-semibold">{{ formatMoney(summary.pendingTotal) }}</div>
        </div>
      </div>

      <Table
        :columns="columns"
        :data-source="rows"
        :loading="viewState === 'loading'"
        :pagination="false"
        row-key="id"
        size="small"
        @change="onTableChange"
      >
        <template #emptyText>
          <div class="py-6 text-center text-sm text-muted-foreground">
            <p>{{ $t('finance-pages.receipts.empty') }}</p>
            <p class="mt-1 text-xs">{{ $t('finance-pages.receipts.emptyActionHint') }}</p>
            <Button class="mt-3" size="small" type="primary" @click="router.push({ path: '/orders' })">
              {{ $t('finance-pages.receipts.actionViewOrder') }}
            </Button>
          </div>
        </template>
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'orderNumber'">
            <a class="text-primary" @click="openOrder(asFinanceRow(record))">{{ record.orderNumber }}</a>
          </template>
          <template v-else-if="column.key === 'supplierName'">
            {{ record.supplierName ?? $t('finance-pages.common.none') }}
          </template>
          <template v-else-if="column.key === 'customerName'">
            {{ record.customerName || $t('finance-pages.common.none') }}
          </template>
          <template v-else-if="column.key === 'name'">
            {{ record.name || $t('finance-pages.common.none') }}
          </template>
          <template v-else-if="column.key === 'outstanding'">
            {{ formatMoney(rowOutstanding(asFinanceRow(record))) }}
          </template>
          <template
            v-else-if="
              column.key === 'amount' ||
                column.key === 'confirmedAmount' ||
                column.key === 'pendingAmount' ||
                column.key === 'availableAmount'
            "
          >
            {{ formatMoney(record[column.key as 'amount' | 'availableAmount' | 'confirmedAmount' | 'pendingAmount']) }}
          </template>
          <template v-else-if="column.key === 'status'">
            <Tag :color="FINANCE_ROW_STATUS_TAG_COLORS[financeRowStatusOf(asFinanceRow(record))]">
              {{ $t(financeRowStatusLabelKey(financeRowStatusOf(asFinanceRow(record)))) }}
            </Tag>
          </template>
          <template v-else-if="column.key === 'action'">
            <div class="flex gap-2">
              <Button size="small" type="link" @click="openOrder(asFinanceRow(record))">
                {{ $t('finance-pages.receipts.actionViewOrder') }}
              </Button>
              <Button
                v-if="kind === 'payable' && batchSettleQuery(asFinanceRow(record))"
                size="small"
                type="link"
                @click="openBatchSettle(asFinanceRow(record))"
              >
                {{ $t('finance-pages.receipts.actionBatchSettle') }}
              </Button>
            </div>
          </template>
        </template>
      </Table>

      <div v-if="total > 0" class="mt-4 flex justify-end">
        <Pagination
          :current="state.page"
          :page-size="state.pageSize"
          :page-size-options="pageSizeOptions"
          :total="total"
          show-size-changer
          @change="onPageChange"
        />
      </div>
      <p class="mt-3 text-xs text-muted-foreground">{{ $t('finance-pages.receipts.pageSummaryHint') }}</p>
      <p class="mt-1 text-xs text-muted-foreground">{{ $t('finance-pages.receipts.fullTotalGap') }}</p>
      <p class="mt-1 text-xs text-muted-foreground">{{ $t('finance-pages.receipts.serverComputedHint') }}</p>
    </Card>
  </Page>
</template>
