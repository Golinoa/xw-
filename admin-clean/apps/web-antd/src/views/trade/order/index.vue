<script lang="ts" setup>
import type {
  OrderDetail,
  OrderListItem,
  OrderStatus,
  OrderType,
  Permission,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  ORDER_SORT_FIELDS,
  ORDER_STATUSES,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
  type SortOrder,
} from '@erp/contracts';
import { DatePicker, InputSearch, message, Modal, Select, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { useCustomerOptions } from './customer-options';
import OrderDetailDrawer from './order-detail-drawer.vue';
import {
  csvDocument,
  exportFilename,
  ORDER_EXPORT_COLUMNS,
  ORDER_STATUS_LABEL_KEYS,
  ORDER_STATUS_OPTIONS,
  ORDER_STATUS_TAG_COLORS,
  ORDER_TYPE_LABEL_KEYS,
  ORDER_TYPE_OPTIONS,
  orderExportCell,
} from './order-display';
import OrderFormModal from './order-form-modal.vue';

defineOptions({ name: 'TradeOrders' });

type OrderSortField = (typeof ORDER_SORT_FIELDS)[number];

interface ListState {
  customerId: string | undefined;
  departureFrom: string | undefined;
  departureTo: string | undefined;
  keyword: string;
  order: SortOrder;
  orderType: OrderType | undefined;
  page: number;
  pageSize: number;
  sort: OrderSortField;
  status: OrderStatus | undefined;
}

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));
const canApply = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_WRITE));

const {
  ensure: ensureCustomer,
  load: loadCustomers,
  options: customerOptions,
  search: searchCustomers,
  select: selectCustomer,
} = useCustomerOptions();

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}
function isSortField(value: string): value is OrderSortField {
  return (ORDER_SORT_FIELDS as readonly string[]).includes(value);
}
function isStatus(value: string): value is OrderStatus {
  return (ORDER_STATUSES as readonly string[]).includes(value);
}
function isOrderType(value: string): value is OrderType {
  return value === 'booking' || value === 'active';
}
function toPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}
function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function toIsoDate(value: string | undefined): string | undefined {
  return value && ISO_DATE.test(value) ? value : undefined;
}

function readState(): ListState {
  const sortValue = firstQuery(route.query.sort);
  const statusValue = firstQuery(route.query.status);
  const typeValue = firstQuery(route.query.orderType);
  const customerId = firstQuery(route.query.customerId);
  return {
    customerId: customerId || undefined,
    departureFrom: toIsoDate(firstQuery(route.query.departureFrom)),
    departureTo: toIsoDate(firstQuery(route.query.departureTo)),
    keyword: (firstQuery(route.query.keyword) ?? '').slice(0, 100),
    order: firstQuery(route.query.order) === 'asc' ? 'asc' : 'desc',
    orderType: typeValue && isOrderType(typeValue) ? typeValue : undefined,
    page: toPage(firstQuery(route.query.page)),
    pageSize: toPageSize(firstQuery(route.query.pageSize)),
    sort: sortValue && isSortField(sortValue) ? sortValue : 'createdAt',
    status: statusValue && isStatus(statusValue) ? statusValue : undefined,
  };
}

function stateQuery(current: ListState): Record<string, string> {
  const query: Record<string, string> = {
    order: current.order,
    page: String(current.page),
    pageSize: String(current.pageSize),
    sort: current.sort,
  };
  if (current.keyword) query.keyword = current.keyword;
  if (current.status) query.status = current.status;
  if (current.orderType) query.orderType = current.orderType;
  if (current.customerId) query.customerId = current.customerId;
  if (current.departureFrom && current.departureTo) {
    query.departureFrom = current.departureFrom;
    query.departureTo = current.departureTo;
  }
  return query;
}

function isSameState(a: ListState, b: ListState): boolean {
  return (
    a.page === b.page &&
    a.pageSize === b.pageSize &&
    a.sort === b.sort &&
    a.order === b.order &&
    a.keyword === b.keyword &&
    a.status === b.status &&
    a.orderType === b.orderType &&
    a.customerId === b.customerId &&
    a.departureFrom === b.departureFrom &&
    a.departureTo === b.departureTo
  );
}

const state = reactive<ListState>(readState());
const keywordInput = ref(state.keyword);
const statusFilter = ref<OrderStatus | undefined>(state.status);
const typeFilter = ref<OrderType | undefined>(state.orderType);

watch(
  () => state.keyword,
  (v) => (keywordInput.value = v),
);
watch(
  () => state.status,
  (v) => (statusFilter.value = v),
);
watch(
  () => state.orderType,
  (v) => (typeFilter.value = v),
);
watch(
  () => state.customerId,
  (id) => {
    if (id) void ensureCustomer(id);
    else selectCustomer(undefined);
  },
  { immediate: true },
);

const items = ref<OrderListItem[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const forbidden = ref(false);
let requestSeq = 0;

const selectedRowKeys = ref<string[]>([]);
const batchAction = ref<'' | 'delete' | 'export' | 'lock' | 'reconcile'>('');

const batchLockOpen = ref(false);
const batchLockReason = ref('');
const batchLockError = ref('');

function clearSelection() {
  selectedRowKeys.value = [];
}

async function load() {
  if (!canRead.value) {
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
    const result = await authStore.api.call('listOrders', {
      body: {
        order: state.order,
        page: state.page,
        pageSize: state.pageSize,
        sort: state.sort,
        ...(state.keyword ? { keyword: state.keyword } : {}),
        ...(state.status ? { status: state.status } : {}),
        ...(state.orderType ? { orderType: state.orderType } : {}),
        ...(state.customerId ? { customerId: state.customerId } : {}),
        ...(state.departureFrom && state.departureTo
          ? { departureFrom: state.departureFrom, departureTo: state.departureTo }
          : {}),
      },
    });
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
    clearSelection();
    // 深链：审核工作台「查看」带 ?open=<orderId> 进来，列表命中后直接展开详情抽屉。
    const openId = firstQuery(route.query.open);
    if (openId && openId !== autoOpenedOrderId.value) {
      const hit = result.items.find((item) => item.id === openId);
      if (hit) {
        autoOpenedOrderId.value = openId;
        openDetail(hit);
      }
    }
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
        error_ instanceof ApiClientError ? error_.message : $t('shell.orders.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function applyState(patch: Partial<ListState>) {
  Object.assign(state, patch);
  if (state.page < 1) state.page = 1;
  clearSelection();
  await router.replace({ query: stateQuery(state) });
  await load();
}

watch(
  () => route.query,
  () => {
    const next = readState();
    if (isSameState(state, next)) return;
    Object.assign(state, next);
    void load();
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    void loadCustomers();
    void load();
  },
);

onMounted(() => {
  void loadCustomers();
  void load();
});

function submitKeyword() {
  void applyState({ keyword: keywordInput.value.trim().slice(0, 100), page: 1 });
}
function onStatusChange(value: unknown) {
  void applyState({
    page: 1,
    status: typeof value === 'string' && isStatus(value) ? value : undefined,
  });
}
function onTypeChange(value: unknown) {
  void applyState({
    orderType: typeof value === 'string' && isOrderType(value) ? value : undefined,
    page: 1,
  });
}
function onCustomerChange(value: unknown) {
  const customerId = typeof value === 'string' && value ? value : undefined;
  selectCustomer(customerId);
  void applyState({ customerId, page: 1 });
}
const departureRange = computed<[string, string] | undefined>(() =>
  state.departureFrom && state.departureTo ? [state.departureFrom, state.departureTo] : undefined,
);
function onDepartureChange(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2) {
    void applyState({ departureFrom: undefined, departureTo: undefined, page: 1 });
    return;
  }
  const [from, to] = value.map((item) => (typeof item === 'string' ? item : ''));
  void applyState({ departureFrom: toIsoDate(from), departureTo: toIsoDate(to), page: 1 });
}
function resetFilters() {
  keywordInput.value = '';
  statusFilter.value = undefined;
  typeFilter.value = undefined;
  selectCustomer(undefined);
  void applyState({
    customerId: undefined,
    departureFrom: undefined,
    departureTo: undefined,
    keyword: '',
    orderType: undefined,
    page: 1,
    status: undefined,
  });
}
function onPageChange(page: number, pageSize: number) {
  void applyState({ page: pageSize === state.pageSize ? page : 1, pageSize });
}

function exportQuery() {
  return {
    order: state.order,
    page: 1,
    pageSize: PAGE_SIZE_OPTIONS[PAGE_SIZE_OPTIONS.length - 1],
    sort: state.sort,
    ...(state.keyword ? { keyword: state.keyword } : {}),
    ...(state.status ? { status: state.status } : {}),
    ...(state.orderType ? { orderType: state.orderType } : {}),
    ...(state.customerId ? { customerId: state.customerId } : {}),
    ...(state.departureFrom && state.departureTo
      ? { departureFrom: state.departureFrom, departureTo: state.departureTo }
      : {}),
  };
}

function downloadCsv(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function exportOrders() {
  if (batchAction.value) return;
  batchAction.value = 'export';
  try {
    const result = await authStore.api.call('exportOrders', { body: exportQuery() });
    const header = ORDER_EXPORT_COLUMNS.map((column) => $t(column.labelKey));
    const rows = result.items.map((row) =>
      ORDER_EXPORT_COLUMNS.map((column) => orderExportCell(row, column, (key) => $t(key))),
    );
    downloadCsv(csvDocument([header, ...rows]), exportFilename(new Date()));
    if (result.truncated) {
      message.warning(
        $t('shell.orders.exportTruncated', {
          exported: result.items.length,
          total: result.total,
        }),
        8,
      );
    } else {
      message.success($t('shell.orders.exportDone', { count: result.items.length }));
    }
  } catch (error_) {
    message.error(
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.exportFailed'),
    );
  } finally {
    batchAction.value = '';
  }
}

async function reconcileSelected(reconciled: boolean) {
  const orderIds = [...selectedRowKeys.value];
  if (orderIds.length === 0 || batchAction.value) return;
  Modal.confirm({
    cancelText: $t('shell.common.cancel'),
    content: $t(
      reconciled
        ? 'shell.orders.reconcileConfirmContent'
        : 'shell.orders.unreconcileConfirmContent',
      { count: orderIds.length },
    ),
    okText: $t(reconciled ? 'shell.orders.reconcile' : 'shell.orders.unreconcile'),
    title: $t(
      reconciled ? 'shell.orders.reconcileConfirmTitle' : 'shell.orders.unreconcileConfirmTitle',
    ),
    onOk: async () => {
      batchAction.value = 'reconcile';
      try {
        const result = await authStore.api.call('reconcileOrders', {
          body: { orderIds, reconciled },
        });
        const updated = result.updatedOrderIds.length;
        if (updated === orderIds.length) {
          message.success(
            $t(reconciled ? 'shell.orders.reconcileDone' : 'shell.orders.unreconcileDone', {
              count: updated,
            }),
          );
        } else {
          message.warning(
            $t('shell.orders.reconcilePartial', {
              selected: orderIds.length,
              updated,
            }),
            8,
          );
        }
        clearSelection();
        await load();
      } catch (error_) {
        message.error(
          error_ instanceof ApiClientError ? error_.message : $t('shell.orders.reconcileFailed'),
        );
      } finally {
        batchAction.value = '';
      }
    },
  });
}

async function deleteSelected() {
  const orderIds = [...selectedRowKeys.value];
  if (orderIds.length === 0 || batchAction.value) return;
  Modal.confirm({
    cancelText: $t('shell.common.cancel'),
    content: $t('shell.orders.deleteConfirmContent', { count: orderIds.length }),
    okText: $t('shell.orders.delete'),
    title: $t('shell.orders.deleteConfirmTitle'),
    onOk: async () => {
      batchAction.value = 'delete';
      try {
        const result = await authStore.api.call('deleteOrders', { body: { orderIds } });
        const deleted = result.deletedOrderIds.length;
        if (deleted === orderIds.length) {
          message.success($t('shell.orders.deleteDone', { count: deleted }));
        } else {
          message.warning(
            $t('shell.orders.deletePartial', { deleted, selected: orderIds.length }),
            8,
          );
        }
        clearSelection();
        await load();
      } catch (error_) {
        message.error(
          error_ instanceof ApiClientError ? error_.message : $t('shell.orders.deleteFailed'),
        );
      } finally {
        batchAction.value = '';
      }
    },
  });
}

function openBatchLock() {
  if (selectedRowKeys.value.length === 0 || batchAction.value) return;
  batchLockReason.value = '';
  batchLockError.value = '';
  batchLockOpen.value = true;
}

async function submitBatchLock() {
  const orderIds = [...selectedRowKeys.value];
  if (orderIds.length === 0 || batchAction.value) return;
  const trimmed = batchLockReason.value.trim();
  if (!trimmed) {
    batchLockError.value = $t('shell.orders.reasonRequired');
    return;
  }
  batchAction.value = 'lock';
  try {
    const result = await authStore.api.call('batchLockOrders', {
      body: { orderIds, reason: trimmed },
    });
    const locked = result.lockedOrderIds.length;
    if (locked === orderIds.length) {
      message.success($t('shell.orders.batchLockDone', { count: locked }));
    } else {
      message.warning(
        $t('shell.orders.batchLockPartial', {
          locked,
          selected: orderIds.length,
        }),
        8,
      );
    }
    batchLockOpen.value = false;
    clearSelection();
    await load();
  } catch (error_) {
    batchLockError.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.batchLockFailed');
  } finally {
    batchAction.value = '';
  }
}

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const statusOptions = computed(() =>
  ORDER_STATUS_OPTIONS.map((option) => ({ label: $t(option.labelKey), value: option.value })),
);
const typeOptions = computed(() =>
  ORDER_TYPE_OPTIONS.map((option) => ({ label: $t(option.labelKey), value: option.value })),
);
const showTotal = (count: number) => $t('shell.orders.total', { total: count });

const columns = computed(() => [
  { key: 'orderNumber', title: $t('shell.orders.colOrderNumber'), width: 170, sort: 'orderNumber' },
  { key: 'customerName', title: $t('shell.orders.colCustomer'), width: 140 },
  { key: 'routeName', title: $t('shell.orders.colRoute') },
  { key: 'status', title: $t('shell.orders.colStatus'), width: 100 },
  { key: 'orderType', title: $t('shell.orders.colType'), width: 110 },
  { key: 'departureDate', title: $t('shell.orders.colDates'), width: 210, sort: 'departureDate' },
  { key: 'personCount', title: $t('shell.orders.colPeople'), width: 80, align: 'right' },
  {
    key: 'receivableTotal',
    title: $t('shell.orders.colReceivableTotal'),
    width: 140,
    align: 'right',
  },
  { key: 'payableTotal', title: $t('shell.orders.colPayableTotal'), width: 140, align: 'right' },
  { key: 'profit', title: $t('shell.orders.colProfit'), width: 140, align: 'right' },
  {
    key: 'uncollectedAmount',
    title: $t('shell.orders.colUncollected'),
    width: 130,
    align: 'right',
  },
  { key: 'unpaidAmount', title: $t('shell.orders.colUnpaid'), width: 130, align: 'right' },
  { key: 'createdAt', title: $t('shell.orders.colCreatedAt'), width: 170, sort: 'createdAt' },
]);

function onSort(field: OrderSortField) {
  if (state.sort === field) {
    void applyState({ order: state.order === 'asc' ? 'desc' : 'asc', page: 1 });
  } else {
    void applyState({ sort: field, order: 'desc', page: 1 });
  }
}

const isSelected = (id: string) => selectedRowKeys.value.includes(id);
function toggleSelected(id: string, checked: boolean) {
  selectedRowKeys.value = checked
    ? [...selectedRowKeys.value, id]
    : selectedRowKeys.value.filter((key) => key !== id);
}
const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => isSelected(item.id)),
);
function toggleAll(checked: boolean) {
  selectedRowKeys.value = checked ? items.value.map((item) => item.id) : [];
}

const detailOpen = ref(false);
const autoOpenedOrderId = ref<null | string>(null);
const detailOrderId = ref<null | string>(null);
const detailSeed = ref<null | OrderDetail>(null);
const formOpen = ref(false);
const editingOrder = ref<null | OrderDetail>(null);

function openDetail(record: OrderListItem) {
  detailSeed.value = null;
  detailOrderId.value = record.id;
  detailOpen.value = true;
}
function onDetailOpenChange(open: boolean) {
  detailOpen.value = open;
  if (!open) detailSeed.value = null;
}
function openCreate() {
  editingOrder.value = null;
  formOpen.value = true;
}
function openEdit(order: OrderDetail) {
  editingOrder.value = order;
  detailOpen.value = false;
  detailSeed.value = null;
  formOpen.value = true;
}
async function onSaved(order: OrderDetail) {
  detailSeed.value = order;
  detailOrderId.value = order.id;
  detailOpen.value = true;
  formOpen.value = false;
  await load();
}
async function onChanged() {
  await load();
}
</script>

<template>
  <div class="target-page orders-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-card-list"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.orders') }}</h5>
        <p class="mb-0">{{ $t('shell.orders.description') }}</p>
      </div>
    </div>

    <div
      v-if="!canRead || forbidden"
      class="alert alert-warning"
      data-testid="orders-no-permission"
    >
      <i class="bi bi-shield-lock me-2"></i>{{ $t('shell.orders.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-60"
              :maxlength="100"
              :placeholder="$t('shell.orders.keywordPlaceholder')"
              @search="submitKeyword"
            />
            <Select
              v-model:value="statusFilter"
              allow-clear
              class="w-36"
              :options="statusOptions"
              :placeholder="$t('shell.orders.statusPlaceholder')"
              @change="onStatusChange"
            />
            <Select
              v-model:value="typeFilter"
              allow-clear
              class="w-36"
              :options="typeOptions"
              :placeholder="$t('shell.orders.typePlaceholder')"
              @change="onTypeChange"
            />
            <Select
              :filter-option="false"
              :loading="false"
              :options="customerOptions"
              :placeholder="$t('shell.orders.customerPlaceholder')"
              :value="state.customerId"
              class="w-48"
              show-search
              allow-clear
              @change="onCustomerChange"
              @search="searchCustomers"
            />
            <DatePicker.RangePicker
              :placeholder="[$t('shell.orders.departureFrom'), $t('shell.orders.departureTo')]"
              :value="departureRange"
              value-format="YYYY-MM-DD"
              @change="onDepartureChange"
            />
            <button class="btn btn-sm btn-light" type="button" @click="resetFilters">
              {{ $t('shell.orders.resetFilters') }}
            </button>
            <span class="text-muted tx-sm">{{ $t('shell.orders.total', { total }) }}</span>
            <button
              v-if="canWrite"
              class="btn btn-sm btn-primary ms-auto"
              type="button"
              @click="openCreate"
            >
              <i class="bi bi-plus-lg me-1"></i>{{ $t('shell.orders.create') }}
            </button>
          </div>
          <p v-if="loadFailed" class="text-danger small mt-2 mb-0" role="alert">{{ loadFailed }}</p>
        </div>
      </div>

      <div class="card oms-card mb-3">
        <div class="card-body py-2 px-3 d-flex flex-wrap align-items-center gap-2">
          <span class="text-muted tx-sm">
            {{ $t('shell.orders.selectedCount', { count: selectedRowKeys.length }) }}
          </span>
          <button
            class="btn btn-sm btn-light"
            type="button"
            :disabled="selectedRowKeys.length === 0"
            @click="clearSelection"
          >
            {{ $t('shell.orders.clearSelection') }}
          </button>
          <button
            v-if="canWrite"
            class="btn btn-sm btn-light"
            type="button"
            :disabled="selectedRowKeys.length === 0 || batchAction !== ''"
            @click="reconcileSelected(true)"
          >
            {{ $t('shell.orders.reconcile') }}
          </button>
          <button
            v-if="canWrite"
            class="btn btn-sm btn-light"
            type="button"
            :disabled="selectedRowKeys.length === 0 || batchAction !== ''"
            @click="reconcileSelected(false)"
          >
            {{ $t('shell.orders.unreconcile') }}
          </button>
          <button
            v-if="canWrite"
            class="btn btn-sm btn-light"
            type="button"
            :disabled="selectedRowKeys.length === 0 || batchAction !== ''"
            @click="openBatchLock"
          >
            {{ $t('shell.orders.batchLock') }}
          </button>
          <button
            v-if="canWrite"
            class="btn btn-sm btn-outline-danger"
            type="button"
            :disabled="selectedRowKeys.length === 0 || batchAction !== ''"
            @click="deleteSelected"
          >
            {{ $t('shell.orders.delete') }}
          </button>
          <button
            class="btn btn-sm btn-light ms-auto"
            type="button"
            :disabled="batchAction !== ''"
            @click="exportOrders"
          >
            <i class="bi bi-download me-1"></i>{{ $t('shell.orders.export') }}
          </button>
        </div>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th class="oms-select-col" style="width: 40px">
                  <input
                    type="checkbox"
                    :checked="allSelected"
                    @change="toggleAll(($event.target as HTMLInputElement).checked)"
                  />
                </th>
                <th
                  v-for="col in columns"
                  :key="col.key"
                  :style="col.width ? { width: `${col.width }px` } : undefined"
                  :class="col.align === 'right' ? 'text-end' : ''"
                >
                  <button
                    v-if="col.sort"
                    type="button"
                    class="btn btn-link btn-sm p-0 text-decoration-none"
                    @click="onSort(col.sort as OrderSortField)"
                  >
                    {{ col.title }}
                    <i
                      v-if="state.sort === col.sort"
                      class="bi"
                      :class="state.order === 'asc' ? 'bi-arrow-up' : 'bi-arrow-down'"
                    ></i>
                  </button>
                  <span v-else>{{ col.title }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="record in items" :key="record.id">
                <td class="oms-select-col">
                  <input
                    type="checkbox"
                    :checked="isSelected(record.id)"
                    @change="toggleSelected(record.id, ($event.target as HTMLInputElement).checked)"
                  />
                </td>
                <td>
                  <button
                    class="btn btn-link btn-sm p-0 text-decoration-none"
                    type="button"
                    @click.stop="openDetail(record)"
                  >
                    {{ record.orderNumber }}
                  </button>
                </td>
                <td>{{ record.customerName }}</td>
                <td>{{ record.routeName ?? '—' }}</td>
                <td>
                  <span
                    class="badge"
                    :class="ORDER_STATUS_TAG_COLORS[record.status as OrderStatus]"
                  >
                    {{ $t(ORDER_STATUS_LABEL_KEYS[record.status as OrderStatus]) }}
                  </span>
                </td>
                <td>{{ $t(ORDER_TYPE_LABEL_KEYS[record.orderType as OrderType]) }}</td>
                <td>
                  <span class="d-block tx-xs"
                    >{{ $t('shell.orders.departure') }} {{ record.departureDate ?? '—' }}</span
                  >
                  <span class="d-block tx-xs"
                    >{{ $t('shell.orders.return') }} {{ record.returnDate ?? '—' }}</span
                  >
                </td>
                <td class="text-end">{{ record.personCount }}</td>
                <td class="text-end">{{ formatMoney(record.receivableTotal) }}</td>
                <td class="text-end">{{ formatMoney(record.payableTotal) }}</td>
                <td class="text-end" :class="record.profit < 0 ? 'text-danger' : 'text-success'">
                  {{ formatMoney(record.profit) }}
                </td>
                <td class="text-end">{{ formatMoney(record.uncollectedAmount) }}</td>
                <td class="text-end">{{ formatMoney(record.unpaidAmount) }}</td>
                <td>{{ formatDateTime(record.createdAt) }}</td>
              </tr>
              <tr v-if="items.length === 0 && !loading">
                <td :colspan="columns.length + 1" class="text-center text-muted py-4">
                  <i class="bi bi-inbox me-2"></i
                  >{{ canWrite ? $t('shell.orders.emptyWritable') : $t('shell.orders.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="total > 0" class="d-flex justify-content-end align-items-center gap-2 p-3">
          <span class="text-muted tx-sm text-nowrap">{{ showTotal(total) }}</span>
          <select
            class="form-select form-select-sm oms-filter-select flex-grow-0"
            style="width: 96px; min-width: 96px"
            :value="state.pageSize"
            @change="onPageChange(1, Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="size in pageSizeOptions" :key="size" :value="Number(size)">
              {{ size }}
            </option>
          </select>
          <div class="btn-group btn-group-sm">
            <button
              class="btn btn-light"
              type="button"
              :disabled="state.page <= 1"
              @click="onPageChange(state.page - 1, state.pageSize)"
            >
              <i class="bi bi-chevron-left"></i>
            </button>
            <button
              v-for="n in Math.min(Math.ceil(total / state.pageSize), 12)"
              :key="n"
              class="btn"
              :class="n === state.page ? 'btn-primary' : 'btn-light'"
              type="button"
              @click="onPageChange(n, state.pageSize)"
            >
              {{ n }}
            </button>
            <button
              class="btn btn-light"
              type="button"
              :disabled="state.page >= Math.ceil(total / state.pageSize)"
              @click="onPageChange(state.page + 1, state.pageSize)"
            >
              <i class="bi bi-chevron-right"></i>
            </button>
          </div>
        </div>
      </div>
    </template>

    <Modal
      :confirm-loading="batchAction === 'lock'"
      :open="batchLockOpen"
      :title="$t('shell.orders.batchLockTitle')"
      :ok-text="$t('shell.orders.batchLock')"
      :cancel-text="$t('shell.common.cancel')"
      @cancel="batchLockOpen = false"
      @ok="submitBatchLock"
    >
      <p class="mb-3 text-sm">
        {{ $t('shell.orders.batchLockContent', { count: selectedRowKeys.length }) }}
      </p>
      <Textarea
        v-model:value="batchLockReason"
        :maxlength="500"
        :placeholder="$t('shell.orders.reasonPlaceholder')"
        :rows="3"
        show-count
      />
      <p v-if="batchLockError" class="mt-2 text-danger tx-sm">{{ batchLockError }}</p>
    </Modal>

    <OrderDetailDrawer
      :can-apply="canApply"
      :can-write="canWrite"
      :open="detailOpen"
      :order-id="detailOrderId"
      :seed="detailSeed"
      @changed="onChanged"
      @edit="openEdit"
      @update:open="onDetailOpenChange"
    />
    <OrderFormModal v-model:open="formOpen" :order="editingOrder" @saved="onSaved" />
  </div>
</template>

<style scoped>
.orders-page .oms-select-col {
  width: 40px;
  text-align: center;
}
.orders-page .oms-data-table th button {
  color: inherit;
  font-weight: 600;
}
/* 列宽是下限而不是提示：中文在窄列里会逐字竖排，所以单元格禁止换行，超宽由 oms-table-scroll 横向滚动。 */
.orders-page .oms-data-table > :is(tbody, tfoot) > tr > td {
  white-space: nowrap;
}
</style>
