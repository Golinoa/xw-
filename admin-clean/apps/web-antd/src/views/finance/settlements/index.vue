<script lang="ts" setup>
import type { SettlementBatch, SettlementCandidate } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import {
  DatePicker,
  Input,
  InputNumber,
  message,
  Modal,
  Pagination,
  Select,
  Textarea,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { PAYMENT_METHOD_LABEL_KEYS } from '../finance-application-display';
import {
  PAYMENT_METHOD_OPTIONS,
  toPaymentMethod,
} from '../receipts/receipt-page';
import {
  canCancelSettlement,
  cancelNeedsReason,
  canConfirmSettlement,
  formatPeriodMonth,
  readSettlementQuery,
  SETTLEMENT_STATUS_COLORS,
  SETTLEMENT_STATUS_LABEL_KEYS,
  sumSelectedSettlement,
  toSettlementDraftItems,
} from './settlement-display';

defineOptions({ name: 'FinanceSettlements' });

/**
 * 批量结算对齐目标站：左边勾选未付清应付明细、右边填付款日期/方式/备注，一次生成并确认一个批次。
 * 候选必须带 supplierId（契约 settlementCandidateListQuerySchema 只接受供应商），
 * 所以没选供应商时列表给的是提示，不是全量订单——页面不假装自己拿得到全量。
 */
const route = useRoute();
const authStore = useAuthStore();

const query = readSettlementQuery(route.query as Record<string, unknown>);

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.FINANCE_WRITE),
);
const canWrite = computed(() =>
  permissions.value.includes(PERMISSIONS.FINANCE_WRITE),
);

const viewState = ref<'forbidden' | 'loading' | 'ready'>('loading');

/* ---------------- 供应商 ---------------- */
const supplierOptions = ref<{ label: string; value: string }[]>([]);
const supplierId = ref<string>(query.supplierId ?? '');
const keyword = ref<string>('');

async function loadSuppliers(): Promise<void> {
  try {
    const result = await authStore.api.call('listSuppliers', {
      body: { order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
    supplierOptions.value = result.items.map((item) => ({
      label: item.name,
      value: item.id,
    }));
  } catch {
    supplierOptions.value = [];
  }
}

/* ---------------- 候选明细 ---------------- */
const candidates = ref<SettlementCandidate[]>([]);
const candidatesLoading = ref(false);
const candidatesError = ref('');
const selectedIds = ref<string[]>([]);
/** 未填就是未填：undefined 让校验区分「没填」和「填了 0」。 */
const itemAmounts = reactive<Record<string, number | undefined>>({});
const page = ref(1);
const pageSize = ref(DEFAULT_PAGE_SIZE);
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

const filteredCandidates = computed(() => {
  const text = keyword.value.trim().toLowerCase();
  if (!text) return candidates.value;
  return candidates.value.filter(
    (item) =>
      item.orderNumber.toLowerCase().includes(text) ||
      item.payableName.toLowerCase().includes(text),
  );
});

const pagedCandidates = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filteredCandidates.value.slice(start, start + pageSize.value);
});

const selectedTotal = computed(() =>
  sumSelectedSettlement(candidates.value, selectedIds.value, itemAmounts),
);

function clearAmounts(): void {
  for (const key of Object.keys(itemAmounts)) delete itemAmounts[key];
}

function onAmountInput(
  payableId: string,
  value: null | number | string | undefined,
): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    itemAmounts[payableId] = value;
    return;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    itemAmounts[payableId] = Number.isFinite(parsed) ? parsed : undefined;
    return;
  }
  itemAmounts[payableId] = undefined;
}

function toggleCandidate(item: SettlementCandidate, checked: boolean): void {
  if (checked) {
    if (!selectedIds.value.includes(item.payableId))
      selectedIds.value.push(item.payableId);
    if (typeof itemAmounts[item.payableId] !== 'number') {
      itemAmounts[item.payableId] = item.remainingAmount;
    }
  } else {
    selectedIds.value = selectedIds.value.filter((id) => id !== item.payableId);
    itemAmounts[item.payableId] = undefined;
  }
}

function isSelected(payableId: string): boolean {
  return selectedIds.value.includes(payableId);
}

function selectAllOnPage(): void {
  for (const item of pagedCandidates.value) toggleCandidate(item, true);
}

async function loadCandidates(): Promise<void> {
  if (!supplierId.value) {
    candidates.value = [];
    return;
  }
  candidatesLoading.value = true;
  candidatesError.value = '';
  try {
    const result = await authStore.api.call('listSettlementCandidates', {
      body: { supplierId: supplierId.value },
    });
    candidates.value = result.items;
    selectedIds.value = [];
    clearAmounts();
    page.value = 1;
  } catch (error_) {
    candidates.value = [];
    candidatesError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.loadFailed');
  } finally {
    candidatesLoading.value = false;
  }
}

function applyFilters(): void {
  page.value = 1;
  void loadCandidates();
}

function resetFilters(): void {
  supplierId.value = '';
  keyword.value = '';
  candidates.value = [];
  selectedIds.value = [];
  clearAmounts();
  page.value = 1;
}

/* ---------------- 右侧结算表单 ---------------- */
const paymentDate = ref<string>('');
// 下拉里是目标站的 16 个具体渠道，落库时由 toPaymentMethod 收敛到 5 个枚举；
// 默认值必须取目录里的 key，写 'bank' 会落不到任何选项、提交时被拦下。
const method = ref<string>(PAYMENT_METHOD_OPTIONS[0]!.key);
const note = ref<string>('');
const submitError = ref('');
const submitting = ref(false);

const methodOptions = PAYMENT_METHOD_OPTIONS.map((option) => ({
  label: $t(option.labelKey),
  value: option.key,
}));

const supplierName = computed(
  () =>
    supplierOptions.value.find((item) => item.value === supplierId.value)
      ?.label ?? '',
);

async function submitSettle(): Promise<void> {
  if (submitting.value) return;
  submitError.value = '';
  if (!supplierId.value) {
    submitError.value = $t('finance-pages.settlements.supplierRequired');
    return;
  }
  if (selectedIds.value.length === 0) {
    submitError.value = $t('finance-pages.settlements.selectItemsRequired');
    return;
  }
  if (!paymentDate.value) {
    submitError.value = $t('finance-pages.settlements.periodRequired');
    return;
  }
  const wireMethod = toPaymentMethod(method.value);
  if (!wireMethod) {
    submitError.value = $t('finance-pages.settlements.amountInvalid');
    return;
  }
  const items = toSettlementDraftItems(selectedIds.value, itemAmounts);
  for (const item of items) {
    const source = candidates.value.find(
      (candidate) => candidate.payableId === item.payableId,
    );
    if (!Number.isFinite(item.amount) || item.amount <= 0) {
      submitError.value = $t('finance-pages.settlements.amountInvalid');
      return;
    }
    if (source && item.amount > source.remainingAmount) {
      submitError.value = $t('finance-pages.settlements.amountExceeds', {
        max: formatMoney(source.remainingAmount),
      });
      return;
    }
  }
  const periodMonth = paymentDate.value.slice(0, 7);
  submitting.value = true;
  try {
    const created = await authStore.api.call('createSettlement', {
      body: {
        items,
        method: wireMethod,
        periodMonth,
        supplierId: supplierId.value,
        ...(note.value.trim() ? { note: note.value.trim().slice(0, 500) } : {}),
      },
    });
    const batchId = created.settlement.id;
    await authStore.api.call('confirmSettlement', { params: { batchId } });
    message.success(
      $t('finance-pages.settlements.settledCreated', {
        batchId,
        count: items.length,
        total: formatMoney(selectedTotal.value.total),
      }),
    );
    selectedIds.value = [];
    clearAmounts();
    note.value = '';
    await Promise.all([loadCandidates(), loadRecords()]);
  } catch (error_) {
    submitError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.createFailed');
  } finally {
    submitting.value = false;
  }
}

/* ---------------- 批量结算记录 ---------------- */
const recordsOpen = ref(false);
const records = ref<SettlementBatch[]>([]);
const recordsTotal = ref(0);
const recordsState = ref<'error' | 'loading' | 'ready'>('loading');
const recordsError = ref('');
const recordPage = ref(1);
const recordPageSize = ref(DEFAULT_PAGE_SIZE);
const actingId = ref('');

async function loadRecords(): Promise<void> {
  recordsState.value = 'loading';
  recordsError.value = '';
  try {
    const result = await authStore.api.call('listSettlements', {
      body: {
        order: 'desc',
        page: recordPage.value,
        pageSize: recordPageSize.value,
        sort: 'createdAt',
      },
    });
    records.value = result.items;
    recordsTotal.value = result.total;
    recordsState.value = 'ready';
  } catch (error_) {
    records.value = [];
    recordsState.value = 'error';
    recordsError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.loadFailed');
  }
}

function openRecords(): void {
  recordsOpen.value = true;
  recordPage.value = 1;
  void loadRecords();
}

async function confirmRecord(batchId: string): Promise<void> {
  if (actingId.value) return;
  actingId.value = batchId;
  try {
    await authStore.api.call('confirmSettlement', { params: { batchId } });
    message.success($t('finance-pages.settlements.settledConfirmedOk'));
    await Promise.all([loadRecords(), loadCandidates()]);
  } catch (error_) {
    message.error(
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.actionFailed'),
    );
  } finally {
    actingId.value = '';
  }
}

/* ---------------- 作废 ---------------- */
const cancelTarget = ref<null | SettlementBatch>(null);
const cancelReason = ref('');
const cancelling = ref(false);
const cancelError = ref('');

function openCancel(row: SettlementBatch): void {
  cancelTarget.value = row;
  cancelReason.value = '';
  cancelError.value = '';
}

async function submitCancel(): Promise<void> {
  const target = cancelTarget.value;
  if (!target || cancelling.value) return;
  const reason = cancelReason.value.trim();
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
    cancelTarget.value = null;
    await loadRecords();
  } catch (error_) {
    cancelError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.actionFailed');
  } finally {
    cancelling.value = false;
  }
}

onMounted(async () => {
  if (!canRead.value) {
    viewState.value = 'forbidden';
    return;
  }
  await loadSuppliers();
  viewState.value = 'ready';
  if (supplierId.value) await loadCandidates();
});
</script>

<template>
  <div class="target-page settlements-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-cash-stack"></i></span>
      <div>
        <h5>{{ $t('finance-pages.menu.batchSettle') }}</h5>
        <p>{{ $t('finance-pages.settlements.pageDesc') }}</p>
      </div>
      <button
        type="button"
        class="btn btn-outline-secondary btn-sm ms-auto"
        data-testid="settle-records"
        @click="openRecords"
      >
        {{ $t('finance-pages.settlements.recordsLink') }}
      </button>
    </div>

    <div
      v-if="!canRead || viewState === 'forbidden'"
      class="alert alert-warning"
      role="alert"
    >
      {{ $t('finance-pages.settlements.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-card mb-3">
        <div class="card-body">
          <div class="d-flex flex-wrap align-items-end gap-2">
            <div class="flex-grow-1" style="min-width: 220px">
              <Input
                v-model:value="keyword"
                :placeholder="
                  $t('finance-pages.settlements.keywordPlaceholderAll')
                "
                allow-clear
                data-testid="settle-keyword"
                @press-enter="applyFilters"
              />
            </div>
            <div style="min-width: 200px">
              <Select
                v-model:value="supplierId"
                :filter-option="true"
                :options="supplierOptions"
                :placeholder="$t('finance-pages.settlements.supplierPicker')"
                allow-clear
                data-testid="settle-supplier"
                show-search
                style="width: 100%"
                @change="applyFilters"
              />
            </div>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="settle-search"
              @click="applyFilters"
            >
              {{ $t('finance-pages.receipts.actionSearch') }}
            </button>
            <button
              type="button"
              class="btn btn-outline-secondary btn-sm"
              data-testid="settle-reset"
              @click="resetFilters"
            >
              {{ $t('finance-pages.receipts.actionReset') }}
            </button>
          </div>
          <p class="tx-xs c-muted mt-2 mb-0">
            {{ $t('finance-pages.settlements.filterGap') }}
          </p>
        </div>
      </div>

      <div class="row g-3">
        <div class="col-12 col-xl-8">
          <div class="card oms-card h-100">
            <div class="card-body">
              <div
                class="d-flex align-items-center justify-content-between mb-2"
              >
                <span class="tx-xs c-muted" data-testid="settle-count">
                  {{
                    $t('finance-pages.settlements.resultsCount', {
                      count: filteredCandidates.length,
                    })
                  }}
                </span>
                <button
                  type="button"
                  class="btn btn-link btn-sm p-0"
                  data-testid="settle-select-page"
                  @click="selectAllOnPage"
                >
                  {{ $t('finance-pages.settlements.candidatesSection') }}
                </button>
              </div>

              <div
                v-if="candidatesError"
                class="alert alert-danger"
                role="alert"
              >
                {{ candidatesError }}
              </div>
              <div
                v-else-if="!supplierId"
                class="alert alert-info mb-0"
                role="status"
              >
                {{ $t('finance-pages.settlements.supplierRequired') }}
              </div>

              <div class="oms-table-scroll">
                <table class="table table-hover oms-data-table">
                  <thead>
                    <tr>
                      <th class="rv-row-check"></th>
                      <th>{{ $t('finance-pages.settlements.itemOrder') }}</th>
                      <th>{{ $t('finance-pages.settlements.colSupplier') }}</th>
                      <th>{{ $t('finance-pages.settlements.itemName') }}</th>
                      <th class="text-end">
                        {{ $t('finance-pages.settlements.colAmount') }}
                      </th>
                      <th class="text-end">
                        {{ $t('finance-pages.settlements.itemRemaining') }}
                      </th>
                      <th class="text-end" style="width: 140px">
                        {{ $t('finance-pages.settlements.itemAmount') }}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-if="candidatesLoading">
                      <td colspan="7" class="text-center text-muted py-4">
                        {{ $t('finance-pages.common.loading') }}
                      </td>
                    </tr>
                    <tr v-else-if="!supplierId">
                      <td colspan="7" class="text-center text-muted py-4">
                        {{ $t('finance-pages.settlements.noCandidates') }}
                      </td>
                    </tr>
                    <tr v-else-if="pagedCandidates.length === 0">
                      <td colspan="7" class="text-center text-muted py-4">
                        {{ $t('finance-pages.settlements.empty') }}
                      </td>
                    </tr>
                    <tr
                      v-for="item in pagedCandidates"
                      :key="item.payableId"
                      data-testid="settle-row"
                    >
                      <td class="rv-row-check">
                        <input
                          :checked="isSelected(item.payableId)"
                          class="form-check-input"
                          type="checkbox"
                          @change="
                            toggleCandidate(
                              item,
                              ($event.target as HTMLInputElement).checked,
                            )
                          "
                        />
                      </td>
                      <td class="tx-s">{{ item.orderNumber }}</td>
                      <td class="tx-s">{{ supplierName }}</td>
                      <td class="tx-s">{{ item.payableName }}</td>
                      <td class="text-end">
                        {{ formatMoney(item.payableAmount) }}
                      </td>
                      <td class="text-end">
                        {{ formatMoney(item.remainingAmount) }}
                      </td>
                      <td class="text-end">
                        <InputNumber
                          :disabled="!isSelected(item.payableId)"
                          :max="item.remainingAmount"
                          :min="0"
                          :precision="2"
                          :value="itemAmounts[item.payableId]"
                          class="w-full"
                          size="small"
                          @update:value="
                            (value) => onAmountInput(item.payableId, value)
                          "
                        />
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div
                class="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-3"
              >
                <span class="fw-semibold" data-testid="settle-selected-summary">
                  {{
                    $t('finance-pages.settlements.selectedSummary', {
                      count: selectedTotal.count,
                      total: formatMoney(selectedTotal.total),
                    })
                  }}
                </span>
                <Pagination
                  v-model:current="page"
                  v-model:page-size="pageSize"
                  :page-size-options="pageSizeOptions"
                  :show-size-changer="true"
                  :total="filteredCandidates.length"
                  size="small"
                />
              </div>
            </div>
          </div>
        </div>

        <div class="col-12 col-xl-4">
          <div class="card oms-card h-100">
            <div class="card-body">
              <div class="mb-3">
                <label class="form-label" for="settle-date">
                  {{ $t('finance-pages.settlements.paymentDate') }}
                  <span class="c-red">*</span>
                </label>
                <DatePicker
                  id="settle-date"
                  v-model:value="paymentDate"
                  class="w-full"
                  data-testid="settle-date"
                  value-format="YYYY-MM-DD"
                />
                <p v-if="paymentDate" class="tx-xs c-muted mt-1 mb-0">
                  {{
                    $t('finance-pages.settlements.periodDerivedHint', {
                      period: formatPeriodMonth(paymentDate.slice(0, 7)),
                    })
                  }}
                </p>
              </div>
              <div class="mb-3">
                <label class="form-label" for="settle-method">
                  {{ $t('finance-pages.settlements.paymentMethod') }}
                  <span class="c-red">*</span>
                </label>
                <Select
                  id="settle-method"
                  v-model:value="method"
                  :options="methodOptions"
                  data-testid="settle-method"
                  style="width: 100%"
                />
              </div>
              <div class="mb-3">
                <label class="form-label" for="settle-note">{{
                  $t('finance-pages.settlements.noteLabel')
                }}</label>
                <Textarea
                  id="settle-note"
                  v-model:value="note"
                  :maxlength="500"
                  :placeholder="$t('finance-pages.settlements.notePlaceholder')"
                  :rows="3"
                  data-testid="settle-note"
                />
              </div>
              <div class="mb-3">
                <label class="form-label" for="settle-voucher">{{
                  $t('finance-pages.settlements.voucher')
                }}</label>
                <Input
                  id="settle-voucher"
                  :disabled="true"
                  data-testid="settle-voucher"
                />
                <p class="tx-xs c-muted mt-1 mb-0">
                  {{ $t('finance-pages.settlements.voucherGap') }}
                </p>
              </div>
              <div v-if="submitError" class="alert alert-danger" role="alert">
                {{ submitError }}
              </div>
              <button
                v-if="canWrite"
                type="button"
                class="btn btn-primary w-100"
                :disabled="submitting"
                data-testid="settle-submit"
                @click="submitSettle"
              >
                {{ $t('finance-pages.settlements.submitSettle') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <Modal
      :footer="null"
      :open="recordsOpen"
      :title="$t('finance-pages.settlements.recordsTitle')"
      :width="900"
      @cancel="recordsOpen = false"
    >
      <div v-if="recordsError" class="alert alert-danger" role="alert">
        {{ recordsError }}
      </div>
      <div class="oms-table-scroll">
        <table class="table table-hover oms-data-table">
          <thead>
            <tr>
              <th>{{ $t('finance-pages.settlements.colSupplier') }}</th>
              <th>{{ $t('finance-pages.settlements.colPeriod') }}</th>
              <th class="text-end">
                {{ $t('finance-pages.settlements.colAmount') }}
              </th>
              <th class="text-end">
                {{ $t('finance-pages.settlements.colItems') }}
              </th>
              <th>{{ $t('finance-pages.settlements.colMethod') }}</th>
              <th>{{ $t('finance-pages.settlements.colStatus') }}</th>
              <th>{{ $t('finance-pages.settlements.colCreatedAt') }}</th>
              <th>{{ $t('finance-pages.settlements.colAction') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="recordsState === 'loading'">
              <td colspan="8" class="text-center text-muted py-4">
                {{ $t('finance-pages.common.loading') }}
              </td>
            </tr>
            <tr v-else-if="records.length === 0">
              <td colspan="8" class="text-center text-muted py-4">
                {{ $t('finance-pages.settlements.recordsEmpty') }}
              </td>
            </tr>
            <tr
              v-for="record in records"
              :key="record.id"
              data-testid="settle-record-row"
            >
              <td>{{ record.supplierName }}</td>
              <td>{{ formatPeriodMonth(record.periodMonth) }}</td>
              <td class="text-end">{{ formatMoney(record.totalAmount) }}</td>
              <td class="text-end">{{ record.itemCount }}</td>
              <td>{{ $t(PAYMENT_METHOD_LABEL_KEYS[record.method]) }}</td>
              <td>
                <span
                  class="badge"
                  :class="SETTLEMENT_STATUS_COLORS[record.status]"
                >
                  {{ $t(SETTLEMENT_STATUS_LABEL_KEYS[record.status]) }}
                </span>
              </td>
              <td class="tx-s">{{ formatDateTime(record.createdAt) }}</td>
              <td>
                <button
                  v-if="canConfirmSettlement(record.status) && canWrite"
                  type="button"
                  class="btn btn-link btn-sm p-0 me-2"
                  :disabled="actingId === record.id"
                  @click="confirmRecord(record.id)"
                >
                  {{ $t('finance-pages.settlements.confirm') }}
                </button>
                <button
                  v-if="canCancelSettlement(record.status) && canWrite"
                  type="button"
                  class="btn btn-link btn-sm p-0 c-red"
                  @click="openCancel(record)"
                >
                  {{ $t('finance-pages.settlements.cancel') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="d-flex justify-content-end mt-3">
        <Pagination
          v-model:current="recordPage"
          v-model:page-size="recordPageSize"
          :page-size-options="pageSizeOptions"
          :show-size-changer="true"
          :total="recordsTotal"
          size="small"
          @change="loadRecords"
        />
      </div>
    </Modal>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :confirm-loading="cancelling"
      :mask-closable="!cancelling"
      :ok-text="$t('finance-pages.settlements.cancel')"
      :open="cancelTarget !== null"
      :title="$t('finance-pages.settlements.cancelTitle')"
      @cancel="cancelTarget = null"
      @ok="submitCancel"
    >
      <p class="tx-s">{{ $t('finance-pages.settlements.cancelHint') }}</p>
      <Textarea
        v-model:value="cancelReason"
        :maxlength="500"
        :placeholder="$t('finance-pages.settlements.cancelReasonPlaceholder')"
        :rows="3"
        data-testid="settle-cancel-reason"
      />
      <div v-if="cancelError" class="alert alert-danger mt-2" role="alert">
        {{ cancelError }}
      </div>
    </Modal>
  </div>
</template>
