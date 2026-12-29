<script lang="ts" setup>
import type {
  FinanceApplicationItem,
  PayableItem,
  ReceivableItem,
  SortOrder,
} from '@erp/contracts';

import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { message, Pagination } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  APPLICATION_STATUS_LABEL_KEYS,
  PAYMENT_METHOD_LABEL_KEYS,
  signedAmountOf,
} from '../finance-application-display';
import {
  applyRecordFilters,
  buildRefundRequest,
  creatorOptionsOf,
  defaultReceiptQueryState,
  type FinanceRecordKind,
  groupRecordsByOrder,
  PAYMENT_METHOD_OPTIONS,
  readReceiptQuery,
  RECORD_STATUS_FILTERS,
  recordKindOfPath,
  recordKpis,
  recordPageCopy,
  type RecordStatusFilter,
  recordStatusLabelKey,
  sumApprovedAmount,
  sumSelectedRecords,
  toApplicationListBody,
  toPaymentMethod,
  toReceiptQuery,
} from './receipt-page';

defineOptions({ name: 'FinanceReceiptsPage' });

const props = withDefaults(defineProps<{ autoApply?: boolean }>(), {
  autoApply: false,
});

/**
 * 收款管理 / 付款管理（对齐目标站 /customer-payments、/supplier-payments）。
 *
 * 目标站的四件事在这里逐一落地：四张 KPI 卡、关键词 + 状态 + 创建人 + 开始/结束日期、
 * 按订单分组的表格、右上角「回收站 / 申请收款（付款）」。
 * 只有申请书写进 finance_applications：列里的「审核状态 + 创建人」只在这一张表上有。
 */

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

const kind = computed<FinanceRecordKind>(() => recordKindOfPath(route.path));
const copy = computed(() => recordPageCopy(kind.value));

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.ORDER_READ),
);
const canWrite = computed(() =>
  permissions.value.includes(PERMISSIONS.FINANCE_WRITE),
);

const initial = readReceiptQuery(route.query as Record<string, unknown>);
const keyword = ref(initial.keyword);
const status = ref<RecordStatusFilter>(initial.status);
const creatorId = ref(initial.creatorId);
const dateFrom = ref(initial.dateFrom);
const dateTo = ref(initial.dateTo);
const page = ref(initial.page);
const pageSize = ref(initial.pageSize);

const rows = ref<FinanceApplicationItem[]>([]);
const total = ref(0);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');
const selectedIds = ref<string[]>([]);
const actionError = ref('');
const submitting = ref(false);
const deleteOpen = ref(false);

const filteredRows = computed(() =>
  applyRecordFilters(
    rows.value,
    { creatorId: creatorId.value, status: status.value },
    { dateFrom: dateFrom.value, dateTo: dateTo.value },
  ),
);

const groups = computed(() =>
  groupRecordsByOrder(filteredRows.value, kind.value),
);

const kpis = computed(() =>
  recordKpis({
    approvedAmount: sumApprovedAmount(rows.value),
    pageCount: rows.value.length,
    pendingCount: rows.value.filter((item) => item.status === 'pending').length,
    total: total.value,
  }),
);

const creatorOptions = computed(() =>
  creatorOptionsOf(rows.value, 'finance-pages.receipts.filterUnknownCreator'),
);

const selection = computed(() =>
  sumSelectedRecords(filteredRows.value, selectedIds.value),
);

const currentQueryState = computed(() => ({
  creatorId: creatorId.value,
  dateFrom: dateFrom.value,
  dateTo: dateTo.value,
  keyword: keyword.value,
  page: page.value,
  pageSize: pageSize.value,
  status: status.value,
  trashed: false,
}));

async function load(): Promise<void> {
  if (!canRead.value) {
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  try {
    const result = await authStore.api.call('listFinanceApplications', {
      body: toApplicationListBody(currentQueryState.value, kind.value),
    });
    rows.value = result.items;
    total.value = result.total;
    selectedIds.value = selectedIds.value.filter((id) =>
      result.items.some((item) => item.id === id),
    );
    viewState.value = 'ready';
  } catch (error_) {
    rows.value = [];
    total.value = 0;
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
      viewState.value = 'forbidden';
      errorText.value = error_.message;
      return;
    }
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.receipts.loadFailed');
  }
}

function syncUrl(): void {
  void router.replace({ query: toReceiptQuery(currentQueryState.value) });
}

async function search(): Promise<void> {
  page.value = 1;
  syncUrl();
  await load();
}

async function reset(): Promise<void> {
  const fresh = defaultReceiptQueryState();
  keyword.value = fresh.keyword;
  status.value = fresh.status;
  creatorId.value = fresh.creatorId;
  dateFrom.value = fresh.dateFrom;
  dateTo.value = fresh.dateTo;
  page.value = fresh.page;
  pageSize.value = fresh.pageSize;
  selectedIds.value = [];
  syncUrl();
  await load();
}

function onPageChange(next: number, size: number): void {
  page.value = next;
  pageSize.value = size;
  syncUrl();
  void load();
}

function isSelected(id: string): boolean {
  return selectedIds.value.includes(id);
}

function toggleRow(id: string, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const next = selectedIds.value.filter((value) => value !== id);
  selectedIds.value = checked ? [...next, id] : next;
}

function toggleAll(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  selectedIds.value = checked ? filteredRows.value.map((item) => item.id) : [];
}

function clearSelection(): void {
  selectedIds.value = [];
}

/** 目标站的「批量删除」= 软删除进回收站，恢复与彻底删除在 /review/trash 里。 */
async function confirmDelete(): Promise<void> {
  if (submitting.value || selectedIds.value.length === 0) return;
  submitting.value = true;
  actionError.value = '';
  try {
    const result = await authStore.api.call('batchFinanceApplications', {
      body: { action: 'delete', ids: [...selectedIds.value] },
    });
    clearSelection();
    deleteOpen.value = false;
    await load();
    if (result.affected === 0) {
      actionError.value = $t('finance-pages.receipts.deleteFailed');
    }
  } catch (error_) {
    actionError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.receipts.deleteFailed');
  } finally {
    submitting.value = false;
  }
}

function openTrash(): void {
  // 契约里没有 /customer-payments/trash 这条路由，两页共用一个回收站。
  void router.push('/review/trash');
}

function viewOrder(row: FinanceApplicationItem): void {
  void router.push({ path: '/orders', query: { keyword: row.orderNumber } });
}

/* ------------------------------------------------------------ 申请收款 / 付款 */

interface ApplyLine {
  availableAmount: number;
  lineId: string;
  name: string;
  orderId: string;
  orderNumber: string;
  partyName: string;
}

const applyOpen = ref(false);
const applyKeyword = ref('');
const applyLines = ref<ApplyLine[]>([]);
const applyLineId = ref('');
const applyAmount = ref('');
const applyMethodKey = ref('ccb');
const applyDate = ref(new Date().toISOString().slice(0, 10));
const applyRemark = ref('');
const applyLoading = ref(false);
const applyError = ref('');

const selectedApplyLine = computed(() =>
  applyLines.value.find((line) => line.lineId === applyLineId.value),
);

function openApply(): void {
  if (!canWrite.value) return;
  applyKeyword.value = '';
  applyLines.value = [];
  applyLineId.value = '';
  applyAmount.value = '';
  applyMethodKey.value = 'ccb';
  applyDate.value = new Date().toISOString().slice(0, 10);
  applyRemark.value = '';
  applyError.value = '';
  applyOpen.value = true;
  void searchApplyLines();
}

/** 关闭申请弹框；独立 create 入口关闭后回到对应的收/付款列表页。 */
function closeApply(): void {
  applyOpen.value = false;
  if (props.autoApply) {
    void router.replace(
      kind.value === 'payment' ? '/supplier-payments' : '/customer-payments',
    );
  }
}

/** 可申请额度来自应收 / 应付明细的 availableAmount（服务端算好的余额），页面不做减法。 */
async function searchApplyLines(): Promise<void> {
  if (!canWrite.value) return;
  applyLoading.value = true;
  applyError.value = '';
  try {
    const query = {
      keyword: applyKeyword.value.trim() || undefined,
      order: 'desc' as SortOrder,
      outstanding: 'true' as const,
      page: 1,
      pageSize: 20,
      sort: 'createdAt' as const,
    };
    if (kind.value === 'receipt') {
      const result = await authStore.api.call('listReceivables', {
        body: query,
      });
      applyLines.value = (result.items as ReceivableItem[]).map((item) => ({
        availableAmount: item.availableAmount,
        lineId: item.id,
        name: item.name,
        orderId: item.orderId,
        orderNumber: item.orderNumber,
        partyName: item.customerName,
      }));
    } else {
      const result = await authStore.api.call('listPayables', {
        body: query,
      });
      applyLines.value = (result.items as PayableItem[]).map((item) => ({
        availableAmount: item.availableAmount,
        lineId: item.id,
        name: item.name,
        orderId: item.orderId,
        orderNumber: item.orderNumber,
        partyName: item.supplierName,
      }));
    }
    if (applyLines.value.length === 0) {
      applyError.value = $t('finance-pages.receipts.applyEmpty');
    }
  } catch (error_) {
    applyLines.value = [];
    applyError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.receipts.applyFailed');
  } finally {
    applyLoading.value = false;
  }
}

function pickApplyLine(line: ApplyLine): void {
  applyLineId.value = line.lineId;
  applyAmount.value = String(line.availableAmount);
}

async function submitApply(): Promise<void> {
  if (submitting.value) return;
  const line = selectedApplyLine.value;
  if (!line) {
    applyError.value = $t('finance-pages.receipts.applyLineRequired');
    return;
  }
  const amount = Number(applyAmount.value);
  if (!Number.isFinite(amount) || amount <= 0) {
    applyError.value = $t('finance-pages.receipts.applyAmountInvalid');
    return;
  }
  if (amount > line.availableAmount) {
    applyError.value = $t('finance-pages.receipts.applyAmountExceeds', {
      max: formatMoney(line.availableAmount),
    });
    return;
  }
  const method = toPaymentMethod(applyMethodKey.value);
  if (!method) {
    applyError.value = $t('finance-pages.receipts.applyFailed');
    return;
  }
  submitting.value = true;
  applyError.value = '';
  try {
    const remark = applyRemark.value.trim();
    await authStore.api.call('createFinanceApplication', {
      body: {
        amount: Math.round(amount * 100) / 100,
        kind: kind.value,
        lineId: line.lineId,
        method,
        occurredOn: applyDate.value,
        orderId: line.orderId,
        ...(remark ? { remark } : {}),
      },
    });
    closeApply();
    await load();
  } catch (error_) {
    applyError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.receipts.applyFailed');
  } finally {
    submitting.value = false;
  }
}

/* ------------------------------------------------------------ 客户退款（收款页） */

const refundOpen = ref(false);
const refundRow = ref<FinanceApplicationItem | null>(null);
const refundDate = ref(new Date().toISOString().slice(0, 10));
const refundMethodKey = ref('ccb');
const refundAmount = ref('');
const refundRemark = ref('');
const refundError = ref('');
const refundSubmitting = ref(false);

function openRefund(row: FinanceApplicationItem): void {
  refundRow.value = row;
  refundDate.value = new Date().toISOString().slice(0, 10);
  refundMethodKey.value = 'ccb';
  refundAmount.value = String(row.amount);
  refundRemark.value = '';
  refundError.value = '';
  refundOpen.value = true;
}

/**
 * 客户退款：真的发一次请求。
 *
 * 退款单不是本地状态变化，它会走和收款一样的审批流（有人审、可能被驳回、能撤回），
 * 所以这里只有一条正确路径——调 createFinanceRefund 拿回申请单，关弹窗、刷新列表。
 * 服务端能拒绝的原因（原收款没通过审核、超过可退余额、已删）都在库里判断，
 * 报错原样展示给用户，不自造「大概成功」的提示。
 */
async function confirmRefund(): Promise<void> {
  if (refundSubmitting.value) return;
  const row = refundRow.value;
  if (!row) return;
  const draft = buildRefundRequest({
    amountText: refundAmount.value,
    date: refundDate.value,
    methodKey: refundMethodKey.value,
    receiptApplicationId: row.id,
    remark: refundRemark.value,
  });
  if (!draft.ok) {
    refundError.value = $t(`finance-pages.receipts.${draft.errorKey}`);
    return;
  }
  refundSubmitting.value = true;
  refundError.value = '';
  try {
    await authStore.api.call('createFinanceRefund', { body: draft.body });
    refundOpen.value = false;
    message.success($t('finance-pages.receipts.refundSubmitted'));
    await load();
  } catch (error_) {
    refundError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.receipts.refundSubmitFailed');
  } finally {
    refundSubmitting.value = false;
  }
}

onMounted(() => {
  void load();
});

// /customer-payments/create、/supplier-payments/create 独立入口：路由一进来就打开申请弹框。
watch(
  () => props.autoApply,
  (shouldOpen) => {
    if (shouldOpen) {
      openApply();
      return;
    }
    applyOpen.value = false;
  },
  { immediate: true },
);
</script>

<template>
  <div class="target-page">
    <div
      class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2"
    >
      <div>
        <h5 class="mb-0 fw-600 c-dark">
          <i class="bi bi-cash-coin me-2 c-blue"></i>{{ $t(copy.titleKey) }}
        </h5>
        <p class="text-muted mb-0 tx-s">{{ $t(copy.descriptionKey) }}</p>
      </div>
      <div class="d-flex gap-2">
        <button
          type="button"
          class="rv-btn-outline"
          data-testid="receipts-trash"
          @click="openTrash"
        >
          <i class="bi bi-trash3 me-1"></i
          >{{ $t('finance-pages.receipts.actionTrash') }}
        </button>
        <button
          v-if="canWrite"
          type="button"
          class="btn btn-sm btn-primary px-3"
          data-testid="receipts-apply"
          @click="openApply"
        >
          <i class="bi bi-plus-lg me-1"></i>{{ $t(copy.applyKey) }}
        </button>
      </div>
    </div>

    <div
      v-if="viewState === 'forbidden'"
      class="alert alert-warning"
      data-testid="receipts-forbidden"
    >
      <i class="bi bi-shield-lock me-2"></i
      >{{ $t('finance-pages.receipts.forbidden') }}
    </div>

    <template v-else>
      <div class="row g-3 mb-3">
        <div class="col-6 col-lg-3">
          <div class="card oms-card h-100">
            <div class="card-body py-3">
              <p class="text-muted mb-1 tx-xs">
                {{ $t(copy.confirmedKpiKey) }}
              </p>
              <h5
                class="mb-0 fw-bold c-dark"
                data-testid="receipts-kpi-confirmed"
              >
                {{ formatMoney(kpis.confirmedAmount) }}
              </h5>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg-3">
          <div class="card oms-card h-100">
            <div class="card-body py-3">
              <p class="text-muted mb-1 tx-xs">
                {{ $t('finance-pages.receipts.kpiPending') }}
              </p>
              <h5
                class="mb-0 fw-bold c-dark"
                data-testid="receipts-kpi-pending"
              >
                {{ kpis.pendingCount }}
              </h5>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg-3">
          <div class="card oms-card h-100">
            <div class="card-body py-3">
              <p class="text-muted mb-1 tx-xs">
                {{ $t('finance-pages.receipts.kpiPageRecords') }}
              </p>
              <h5 class="mb-0 fw-bold c-dark" data-testid="receipts-kpi-page">
                {{ kpis.pageCount }}
              </h5>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg-3">
          <div class="card oms-card h-100">
            <div class="card-body py-3">
              <p class="text-muted mb-1 tx-xs">
                {{ $t('finance-pages.receipts.kpiTotalRecords') }}
              </p>
              <h5 class="mb-0 fw-bold c-dark" data-testid="receipts-kpi-total">
                {{ kpis.totalCount }}
              </h5>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-card mb-3">
        <div class="card-body py-3">
          <div class="row g-2 align-items-end">
            <div class="col-12 col-lg-4">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.filterKeyword')
              }}</label>
              <input
                v-model="keyword"
                type="search"
                class="form-control form-control-sm"
                :placeholder="$t(copy.keywordPlaceholderKey)"
                data-testid="receipts-keyword"
                @keyup.enter="search"
              />
            </div>
            <div class="col-6 col-lg-2">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.colStatus')
              }}</label>
              <select
                v-model="status"
                class="form-select form-select-sm"
                data-testid="receipts-status"
              >
                <option
                  v-for="option in RECORD_STATUS_FILTERS"
                  :key="option"
                  :value="option"
                >
                  {{ $t(recordStatusLabelKey(option, kind)) }}
                </option>
              </select>
            </div>
            <div class="col-6 col-lg-2">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.filterCreator')
              }}</label>
              <select
                v-model="creatorId"
                class="form-select form-select-sm"
                data-testid="receipts-creator"
              >
                <option value="">
                  {{ $t('finance-pages.receipts.filterCreatorAll') }}
                </option>
                <option
                  v-for="option in creatorOptions"
                  :key="option.value"
                  :value="option.value"
                >
                  {{ option.label ?? $t(option.labelKey ?? '') }}
                </option>
              </select>
            </div>
            <div class="col-6 col-lg-2">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.filterDateFrom')
              }}</label>
              <input
                v-model="dateFrom"
                type="date"
                class="form-control form-control-sm"
                data-testid="receipts-date-from"
              />
            </div>
            <div class="col-6 col-lg-2">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.filterDateTo')
              }}</label>
              <input
                v-model="dateTo"
                type="date"
                class="form-control form-control-sm"
                data-testid="receipts-date-to"
              />
            </div>
          </div>
          <div class="d-flex align-items-center gap-2 mt-2">
            <button
              type="button"
              class="btn btn-sm btn-primary px-3"
              data-testid="receipts-search"
              @click="search"
            >
              {{ $t('finance-pages.receipts.actionSearch') }}
            </button>
            <button
              type="button"
              class="rv-btn-reset"
              data-testid="receipts-reset"
              @click="reset"
            >
              {{ $t('finance-pages.receipts.actionReset') }}
            </button>
            <span class="text-muted tx-xs ms-2">{{
              $t('finance-pages.receipts.dateFilterHint')
            }}</span>
          </div>
        </div>
      </div>

      <div
        v-if="viewState === 'error'"
        class="alert alert-danger py-2 px-3 mb-3"
        data-testid="receipts-error"
      >
        {{ errorText || $t('finance-pages.receipts.loadFailed') }}
      </div>

      <div
        v-if="selection.count > 0"
        class="rv-batch-bar"
        data-testid="receipts-batch-bar"
      >
        <span class="rv-batch-count">
          {{
            $t('finance-pages.receipts.batchSelected', {
              count: selection.count,
              total: formatMoney(selection.total),
            })
          }}
        </span>
        <button
          v-if="canWrite"
          type="button"
          class="rv-btn-danger"
          data-testid="receipts-batch-delete"
          :disabled="submitting"
          @click="deleteOpen = true"
        >
          <i class="bi bi-trash3 me-1"></i
          >{{ $t('finance-pages.receipts.actionBatchDelete') }}
        </button>
        <button type="button" class="rv-btn-reset" @click="clearSelection">
          {{ $t('finance-pages.receipts.actionCancelSelect') }}
        </button>
      </div>

      <div
        v-if="actionError"
        class="alert alert-danger py-2 px-3 mb-3"
        data-testid="receipts-action-error"
      >
        {{ actionError }}
      </div>

      <div class="card oms-card mb-3">
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th style="width: 4%">
                  <input
                    v-if="canWrite"
                    type="checkbox"
                    class="rv-row-check"
                    aria-label="select-all"
                    :checked="
                      filteredRows.length > 0 &&
                      selection.count === filteredRows.length
                    "
                    @change="toggleAll"
                  />
                </th>
                <th style="width: 12%">
                  {{ $t('finance-pages.receipts.colStatus') }}
                </th>
                <th style="width: 12%">
                  {{ $t('finance-pages.receipts.colAmount') }}
                </th>
                <th style="width: 10%">
                  {{ $t('finance-pages.receipts.colMethod') }}
                </th>
                <th style="width: 14%">{{ $t(copy.partyColumnKey) }}</th>
                <th style="width: 16%">
                  {{ $t('finance-pages.receipts.colPurpose') }}
                </th>
                <th style="width: 10%">
                  {{ $t('finance-pages.receipts.colDate') }}
                </th>
                <th style="width: 10%">
                  {{ $t('finance-pages.receipts.colSubmitter') }}
                </th>
                <th style="width: 8%">
                  {{ $t('finance-pages.receipts.colAudit') }}
                </th>
                <th style="width: 10%">
                  {{ $t('finance-pages.receipts.colAction') }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="viewState === 'loading'">
                <td
                  colspan="10"
                  class="text-center text-muted py-4"
                  data-testid="receipts-loading"
                >
                  <span class="spinner-border spinner-border-sm me-2"></span
                  >{{ $t('finance-pages.receipts.loading') }}
                </td>
              </tr>
              <tr v-else-if="groups.length === 0">
                <td
                  colspan="10"
                  class="text-center text-muted py-4"
                  data-testid="receipts-empty"
                >
                  <i class="bi bi-inbox me-2"></i>{{ $t(copy.emptyKey) }}
                </td>
              </tr>
              <template v-for="group in groups" :key="group.orderId">
                <tr class="rv-group-row" data-testid="receipts-group-row">
                  <td colspan="10">
                    <div class="d-flex flex-wrap align-items-center gap-2">
                      <button
                        type="button"
                        class="rv-order-link"
                        @click="viewOrder(group.items[0]!)"
                      >
                        <i class="bi bi-box-seam me-1"></i
                        >{{ group.orderNumber }}
                      </button>
                      <span class="tx-xs c-muted">{{ group.partyName }}</span>
                      <span class="badge bg-light text-dark border tx-xs">
                        {{
                          $t('finance-pages.receipts.groupCount', {
                            count: group.items.length,
                          })
                        }}
                      </span>
                      <span class="tx-xs c-muted">
                        {{
                          $t('finance-pages.receipts.groupSubtotal', {
                            amount: formatMoney(group.subtotal),
                          })
                        }}
                      </span>
                    </div>
                  </td>
                </tr>
                <tr
                  v-for="row in group.items"
                  :key="row.id"
                  data-testid="receipts-row"
                >
                  <td>
                    <input
                      v-if="canWrite"
                      type="checkbox"
                      class="rv-row-check"
                      :checked="isSelected(row.id)"
                      :aria-label="row.orderNumber"
                      @change="toggleRow(row.id, $event)"
                    />
                  </td>
                  <td>
                    <span class="badge bg-light text-dark border tx-xs">
                      {{ $t(APPLICATION_STATUS_LABEL_KEYS[row.status]) }}
                    </span>
                  </td>
                  <td
                    class="fw-semibold"
                    :class="row.kind === 'receipt' ? 'c-green' : 'c-red'"
                  >
                    {{ signedAmountOf(row) }}
                  </td>
                  <td class="tx-s">
                    {{ $t(PAYMENT_METHOD_LABEL_KEYS[row.method]) }}
                  </td>
                  <td class="tx-s">{{ group.partyName }}</td>
                  <td class="tx-xs c-muted">{{ row.lineName }}</td>
                  <td class="tx-xs c-muted">{{ row.occurredOn }}</td>
                  <td class="tx-xs c-muted">{{ row.createdByName ?? '—' }}</td>
                  <td class="tx-xs">
                    {{ $t(APPLICATION_STATUS_LABEL_KEYS[row.status]) }}
                  </td>
                  <td>
                    <button
                      v-if="
                        kind === 'receipt' &&
                        canWrite &&
                        row.status === 'approved'
                      "
                      type="button"
                      class="rv-btn-ghost"
                      data-testid="receipts-row-refund"
                      @click="openRefund(row)"
                    >
                      <i class="bi bi-arrow-return-left me-1"></i
                      >{{ $t('finance-pages.receipts.refundTitle') }}
                    </button>
                    <button
                      type="button"
                      class="rv-btn-ghost"
                      @click="viewOrder(row)"
                    >
                      {{ $t('finance-pages.receipts.actionViewOrder') }}
                    </button>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>

      <nav
        v-if="total > pageSize"
        class="d-flex justify-content-end"
        aria-label="receipts pagination"
      >
        <Pagination
          :current="page"
          :page-size="pageSize"
          :total="total"
          show-size-changer
          @change="onPageChange"
        />
      </nav>
    </template>

    <!-- 申请收款 / 申请付款 -->
    <div
      v-if="applyOpen"
      class="rv-modal-mask"
      data-testid="receipts-apply-mask"
      @click.self="closeApply"
    >
      <div class="rv-modal-card rv-modal-wide" role="dialog" aria-modal="true">
        <div class="rv-modal-header">
          <h6 class="mb-0 fw-bold">
            {{
              $t(
                kind === 'receipt'
                  ? 'finance-pages.receipts.applyTitleReceipt'
                  : 'finance-pages.receipts.applyTitlePayment',
              )
            }}
          </h6>
        </div>
        <div class="rv-modal-body">
          <div class="d-flex gap-2 mb-2">
            <input
              v-model="applyKeyword"
              type="search"
              class="form-control form-control-sm"
              :placeholder="
                $t('finance-pages.receipts.applyKeywordPlaceholder')
              "
              data-testid="receipts-apply-keyword"
              @keyup.enter="searchApplyLines"
            />
            <button
              type="button"
              class="btn btn-sm btn-primary px-3"
              @click="searchApplyLines"
            >
              {{ $t('finance-pages.receipts.actionSearch') }}
            </button>
          </div>
          <div v-if="applyLoading" class="text-muted tx-s py-2">
            <span class="spinner-border spinner-border-sm me-2"></span
            >{{ $t('finance-pages.receipts.loading') }}
          </div>
          <div v-else-if="applyLines.length > 0" class="rv-line-list mb-2">
            <button
              v-for="line in applyLines"
              :key="line.lineId"
              type="button"
              class="rv-line-item"
              :class="{ 'rv-line-item-active': line.lineId === applyLineId }"
              data-testid="receipts-apply-line"
              @click="pickApplyLine(line)"
            >
              <span class="fw-semibold">{{ line.orderNumber }}</span>
              <span class="tx-xs c-muted ms-2">{{ line.name }}</span>
              <span class="tx-xs c-muted ms-2">{{ line.partyName }}</span>
              <span class="tx-xs ms-auto">{{
                formatMoney(line.availableAmount)
              }}</span>
            </button>
          </div>
          <div class="row g-2">
            <div class="col-6">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.applyAmount')
              }}</label>
              <input
                v-model="applyAmount"
                type="number"
                min="0"
                step="0.01"
                class="form-control form-control-sm"
                data-testid="receipts-apply-amount"
              />
            </div>
            <div class="col-6">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.applyMethod')
              }}</label>
              <select
                v-model="applyMethodKey"
                class="form-select form-select-sm"
                data-testid="receipts-apply-method"
              >
                <option
                  v-for="option in PAYMENT_METHOD_OPTIONS"
                  :key="option.key"
                  :value="option.key"
                >
                  {{ $t(option.labelKey) }}
                </option>
              </select>
            </div>
            <div class="col-6">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.applyDate')
              }}</label>
              <input
                v-model="applyDate"
                type="date"
                class="form-control form-control-sm"
                data-testid="receipts-apply-date"
              />
            </div>
            <div class="col-6">
              <label class="form-label tx-xs mb-1">{{
                $t('finance-pages.receipts.applyRemark')
              }}</label>
              <input
                v-model="applyRemark"
                type="text"
                class="form-control form-control-sm"
                data-testid="receipts-apply-remark"
              />
            </div>
          </div>
          <div
            v-if="applyError"
            class="alert alert-warning py-2 px-3 mt-2 mb-0 tx-s"
            data-testid="receipts-apply-error"
          >
            {{ applyError }}
          </div>
        </div>
        <div class="rv-modal-footer">
          <button
            type="button"
            class="btn btn-sm btn-muted"
            @click="closeApply"
          >
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-primary px-4"
            :disabled="submitting"
            data-testid="receipts-apply-submit"
            @click="submitApply"
          >
            {{ $t('finance-pages.receipts.applySubmit') }}
          </button>
        </div>
      </div>
    </div>

    <!-- 客户退款：提交到 POST /api/finance-applications/refund，按 kind=refund 进入审批流 -->
    <div
      v-if="refundOpen"
      class="rv-modal-mask"
      data-testid="receipts-refund-mask"
      @click.self="refundOpen = false"
    >
      <div class="rv-modal-card" role="dialog" aria-modal="true">
        <div class="rv-modal-header">
          <h6 class="mb-0 fw-bold">
            {{ $t('finance-pages.receipts.refundTitle') }}
          </h6>
        </div>
        <div class="rv-modal-body">
          <p class="tx-xs c-muted mb-2">
            {{ refundRow?.orderNumber }} · {{ refundRow?.lineName }}
          </p>
          <div class="mb-2">
            <label class="form-label tx-xs mb-1">{{
              $t('finance-pages.receipts.refundDate')
            }}</label>
            <input
              v-model="refundDate"
              type="date"
              class="form-control form-control-sm"
              data-testid="receipts-refund-date"
            />
          </div>
          <div class="mb-2">
            <label class="form-label tx-xs mb-1">{{
              $t('finance-pages.receipts.refundMethod')
            }}</label>
            <select
              v-model="refundMethodKey"
              class="form-select form-select-sm"
              data-testid="receipts-refund-method"
            >
              <option
                v-for="option in PAYMENT_METHOD_OPTIONS"
                :key="option.key"
                :value="option.key"
              >
                {{ $t(option.labelKey) }}
              </option>
            </select>
          </div>
          <div class="mb-2">
            <label class="form-label tx-xs mb-1">{{
              $t('finance-pages.receipts.refundAmount')
            }}</label>
            <input
              v-model="refundAmount"
              type="number"
              min="0"
              step="0.01"
              class="form-control form-control-sm"
              data-testid="receipts-refund-amount"
            />
          </div>
          <div class="mb-2">
            <label class="form-label tx-xs mb-1">{{
              $t('finance-pages.receipts.refundRemark')
            }}</label>
            <input
              v-model="refundRemark"
              type="text"
              class="form-control form-control-sm"
              data-testid="receipts-refund-remark"
            />
          </div>
          <div
            v-if="refundError"
            class="alert alert-warning py-2 px-3 mb-0 tx-s"
            data-testid="receipts-refund-error"
          >
            {{ refundError }}
          </div>
        </div>
        <div class="rv-modal-footer">
          <button
            type="button"
            class="btn btn-sm btn-muted"
            @click="refundOpen = false"
          >
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-danger px-4"
            :disabled="refundSubmitting"
            data-testid="receipts-refund-submit"
            @click="confirmRefund"
          >
            {{ $t('finance-pages.receipts.refundOk') }}
          </button>
        </div>
      </div>
    </div>

    <div
      v-if="deleteOpen"
      class="rv-modal-mask"
      data-testid="receipts-delete-mask"
      @click.self="deleteOpen = false"
    >
      <div class="rv-modal-card" role="dialog" aria-modal="true">
        <div class="rv-modal-header">
          <h6 class="mb-0 fw-bold">
            {{ $t('finance-pages.receipts.deleteTitle') }}
          </h6>
        </div>
        <div class="rv-modal-body">
          <p class="text-muted mb-0 tx-s">
            {{
              $t('finance-pages.receipts.deleteContent', {
                count: selection.count,
              })
            }}
          </p>
        </div>
        <div class="rv-modal-footer">
          <button
            type="button"
            class="btn btn-sm btn-muted"
            @click="deleteOpen = false"
          >
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-danger px-4"
            :disabled="submitting"
            data-testid="receipts-delete-confirm"
            @click="confirmDelete"
          >
            {{ $t('finance-pages.receipts.deleteOk') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.target-page .rv-batch-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.75rem;
  margin-bottom: 0.75rem;
  border: 1px solid #fecaca;
  border-radius: 0.5rem;
  background: #fef2f2;
}

.target-page .rv-batch-count {
  font-size: 0.78rem;
  font-weight: 600;
  color: #b91c1c;
}

.target-page .rv-btn-danger {
  background: #dc2626;
  border: 1px solid #dc2626;
  color: #fff;
  font-size: 0.75rem;
  padding: 0.25rem 0.7rem;
  border-radius: 0.375rem;
}

.target-page .rv-btn-outline,
.target-page .rv-btn-reset {
  display: inline-flex;
  align-items: center;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  padding: 0.3rem 0.7rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: #475569;
}

.target-page .rv-btn-ghost {
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  background: #fff;
  color: #475569;
  font-size: 0.72rem;
  padding: 0.15rem 0.5rem;
  margin-right: 0.3rem;
}

.target-page .rv-row-check {
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.target-page .rv-group-row td {
  background: #f8fafc;
  padding: 0.35rem 0.5rem;
}

.target-page .rv-order-link {
  border: 0;
  background: none;
  padding: 0;
  color: #2563eb;
  font-size: 0.78rem;
  font-weight: 600;
}

.target-page .rv-line-list {
  max-height: 220px;
  overflow: auto;
  border: 1px solid #eef2f7;
  border-radius: 0.5rem;
}

.target-page .rv-line-item {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 0.25rem;
  padding: 0.35rem 0.6rem;
  border: 0;
  border-bottom: 1px solid #f1f5f9;
  background: #fff;
  font-size: 0.75rem;
  text-align: left;
}

.target-page .rv-line-item-active {
  background: #eff6ff;
}

.target-page .rv-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(15 23 42 / 45%);
}

.target-page .rv-modal-card {
  width: min(440px, 92vw);
  background: #fff;
  border-radius: 0.75rem;
  box-shadow: 0 20px 40px rgb(15 23 42 / 20%);
}

.target-page .rv-modal-wide {
  width: min(640px, 94vw);
}

.target-page .rv-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1rem;
  border-bottom: 1px solid #eef2f7;
}

.target-page .rv-modal-body {
  padding: 1rem;
}

.target-page .rv-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
  border-top: 1px solid #eef2f7;
}
</style>
