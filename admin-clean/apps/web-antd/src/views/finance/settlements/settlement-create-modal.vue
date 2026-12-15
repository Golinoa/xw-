<script lang="ts" setup>
import type { PaymentMethod, SettlementCandidate } from '@erp/contracts';

import { computed, reactive, ref, watch } from 'vue';

import { PAYMENT_METHODS } from '@erp/contracts';
import { Button, Form, FormItem, InputNumber, Modal, Select, Upload } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { uploadToSignedUrl } from '#/lib/upload-signed';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { PAYMENT_METHOD_LABEL_KEYS } from '../finance-application-display';
import {
  buildSettlementReview,
  checkSettlementDraft,
  formatPeriodMonth,
  type SettlementReviewModel,
  sumSelectedSettlement,
  toPeriodMonthOptions,
  toSettlementDraftItems,
} from './settlement-display';
import {
  formatVoucherSize,
  SETTLEMENT_VOUCHER_ACCEPT,
  type SettlementVoucherContentType,
  settlementVoucherContentType,
  settlementVoucherRejection,
} from './settlement-voucher-options';

/** 下拉项，列表页把已加载的供应商传进来，避免弹窗里再拉一次。 */
interface SupplierOption {
  label: string;
  value: string;
}

const props = defineProps<{
  open: boolean;
  /** 从应付明细带过来的供应商，进弹窗就直接拉候选，少一次手选。 */
  presetSupplierId?: string;
  supplierOptions: SupplierOption[];
}>();

const emit = defineEmits<{
  created: [batchId: string];
  error: [message: string];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const step = ref<'fill' | 'review'>('fill');
const creating = ref(false);
const candidates = ref<SettlementCandidate[]>([]);
const candidatesLoading = ref(false);
const selectedPayableIds = ref<string[]>([]);
/** 未填就是未填，用 undefined 表示；输入框清空时不要伪造 0（0 会被校验当成金额无效）。 */
const itemAmounts = reactive<Record<string, number | undefined>>({});
const createForm = reactive({
  method: 'bank' as PaymentMethod,
  periodMonth: '',
  supplierId: undefined as string | undefined,
});
const errorText = ref('');
const review = ref<null | SettlementReviewModel>(null);

const methodOptions = computed(() =>
  PAYMENT_METHODS.map((method) => ({
    label: $t(PAYMENT_METHOD_LABEL_KEYS[method]),
    value: method,
  })),
);

/** 结算按自然月：当月往前 12 个月，不提供任意历史月份的选择困难。 */
const periodOptions = computed(() =>
  toPeriodMonthOptions(new Date(), (value) => formatPeriodMonth(value)),
);

const selectedTotal = computed(() =>
  sumSelectedSettlement(candidates.value, selectedPayableIds.value, itemAmounts),
);

const supplierName = computed(() => {
  const id = createForm.supplierId;
  if (!id) return '';
  return props.supplierOptions.find((item) => item.value === id)?.label ?? '';
});

function clearAmounts() {
  for (const key of Object.keys(itemAmounts)) delete itemAmounts[key];
}

/* 凭证：批次建成后才拿得到 batchId，所以先攒 File[]，创建成功再四步上传。 */
const voucherFiles = ref<File[]>([]);
const voucherError = ref('');

function onVoucherPick(file: File): boolean {
  voucherError.value = '';
  const rejection = settlementVoucherRejection(file);
  if (rejection === 'too_large') {
    voucherError.value = $t('finance-pages.settlements.voucherTooLarge');
    return false;
  }
  if (rejection === 'unsupported') {
    voucherError.value = $t('finance-pages.settlements.voucherTypeRejected');
    return false;
  }
  if (voucherFiles.value.length >= 20) {
    voucherError.value = $t('finance-pages.settlements.voucherLimit');
    return false;
  }
  voucherFiles.value = [...voucherFiles.value, file];
  return false;
}

function removeVoucher(index: number) {
  voucherFiles.value = voucherFiles.value.filter((_, i) => i !== index);
}

/** 与结算页同一口径：create → PUT 签名地址 → complete；单张失败只计数不抛。 */
async function uploadVouchers(batchId: string): Promise<number> {
  let uploaded = 0;
  for (const file of voucherFiles.value) {
    try {
      const created = await authStore.api.call('createTenantAttachment', {
        body: {
          byteSize: file.size,
          contentType: settlementVoucherContentType(file) as SettlementVoucherContentType,
          entityId: batchId,
          entityType: 'settlement',
          fileName: file.name,
        },
      });
      const response = await uploadToSignedUrl(created, file);
      if (!response.ok) throw new Error('upload rejected');
      await authStore.api.call('completeTenantAttachment', {
        body: { attachmentId: created.attachmentId },
        params: { attachmentId: created.attachmentId },
      });
      uploaded += 1;
    } catch {
      // 记在失败计数里，不影响批次本身
    }
  }
  return uploaded;
}

/** InputNumber 的 value 是宽类型（number|string|null）；只留数字，清空即 undefined。 */
function onAmountInput(payableId: string, value: null | number | string | undefined): void {
  if (typeof value === 'number') {
    itemAmounts[payableId] = Number.isFinite(value) ? value : undefined;
    return;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    itemAmounts[payableId] = Number.isFinite(parsed) ? parsed : undefined;
    return;
  }
  itemAmounts[payableId] = undefined;
}

function resetState() {
  step.value = 'fill';
  review.value = null;
  createForm.method = 'bank';
  createForm.periodMonth = periodOptions.value[0]?.value ?? '';
  createForm.supplierId = props.presetSupplierId || undefined;
  candidates.value = [];
  selectedPayableIds.value = [];
  errorText.value = '';
  voucherFiles.value = [];
  voucherError.value = '';
  clearAmounts();
}

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    resetState();
    if (createForm.supplierId) void loadCandidates(createForm.supplierId);
  },
  { immediate: true },
);

watch(
  () => createForm.supplierId,
  (supplierId, previous) => {
    if (!props.open || supplierId === previous) return;
    candidates.value = [];
    selectedPayableIds.value = [];
    clearAmounts();
    if (!supplierId) return;
    void loadCandidates(supplierId);
  },
);

async function loadCandidates(supplierId: string) {
  candidatesLoading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('listSettlementCandidates', { body: { supplierId } });
    candidates.value = result.items;
    // 默认金额取「还能结多少」，用户可改；换供应商后勾选全部作废。
    for (const item of result.items) itemAmounts[item.payableId] = item.remainingAmount;
    selectedPayableIds.value = [];
  } catch (error_) {
    candidates.value = [];
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.loadFailed');
  } finally {
    candidatesLoading.value = false;
  }
}

/** 原生表格的勾选：勾上追加、取消则移除；提交体顺序即勾选顺序。 */
function toggleRow(payableId: string, checked: boolean) {
  selectedPayableIds.value = checked
    ? [...selectedPayableIds.value, payableId]
    : selectedPayableIds.value.filter((id) => id !== payableId);
}

function isRowSelected(payableId: string): boolean {
  return selectedPayableIds.value.includes(payableId);
}

/** 第一层：本地校验全过后才进复核，用户不会确认完再被打回。 */
function goReview() {
  const check = checkSettlementDraft(
    createForm.supplierId ?? '',
    createForm.periodMonth,
    candidates.value,
    selectedPayableIds.value,
    itemAmounts,
  );
  if (check.problem === 'supplier-required') {
    errorText.value = $t('finance-pages.settlements.supplierRequired');
    return;
  }
  if (check.problem === 'period-required') {
    errorText.value = $t('finance-pages.settlements.periodRequired');
    return;
  }
  if (check.problem === 'no-items') {
    errorText.value = $t('finance-pages.settlements.selectItemsRequired');
    return;
  }
  if (check.problem === 'amount-invalid') {
    errorText.value = $t('finance-pages.settlements.amountInvalid');
    return;
  }
  if (check.problem === 'amount-exceeds') {
    errorText.value = $t('finance-pages.settlements.amountExceeds', {
      index: check.rowIndex,
      max: formatMoney(check.max),
    });
    return;
  }
  errorText.value = '';
  review.value = buildSettlementReview({
    count: selectedTotal.value.count,
    method: $t(PAYMENT_METHOD_LABEL_KEYS[createForm.method]),
    periodMonth: createForm.periodMonth,
    supplierName: supplierName.value,
    total: selectedTotal.value.total,
  });
  step.value = 'review';
}

function backToFill() {
  step.value = 'fill';
}

async function submitCreate() {
  const model = review.value;
  if (!model || creating.value) return;
  const supplierId = createForm.supplierId;
  if (!supplierId) return;
  creating.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('createSettlement', {
      body: {
        items: toSettlementDraftItems(selectedPayableIds.value, itemAmounts),
        method: createForm.method,
        periodMonth: createForm.periodMonth,
        supplierId,
      },
    });
    if (voucherFiles.value.length > 0) {
      await uploadVouchers(result.settlement.id);
      voucherFiles.value = [];
    }
    emit('created', result.settlement.id);
    emit('update:open', false);
  } catch (error_) {
    step.value = 'fill';
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.settlements.createFailed');
  } finally {
    creating.value = false;
  }
}

function close() {
  if (creating.value) return;
  emit('update:open', false);
}
</script>

<template>
  <Modal
    :cancel-text="
      step === 'review'
        ? $t('finance-pages.settlements.reviewCancel')
        : $t('finance-pages.common.cancel')
    "
    :confirm-loading="creating"
    :mask-closable="!creating"
    :ok-text="
      step === 'review'
        ? $t('finance-pages.settlements.reviewOk')
        : $t('finance-pages.settlements.stepReview')
    "
    :open="open"
    :title="
      step === 'review'
        ? $t('finance-pages.settlements.reviewTitle')
        : $t('finance-pages.settlements.createTitle')
    "
    :width="860"
    destroy-on-close
    @cancel="step === 'review' ? backToFill() : close()"
    @ok="step === 'review' ? submitCreate() : goReview()"
  >
    <div v-if="errorText" class="alert alert-danger" role="alert">{{ errorText }}</div>

    <template v-if="step === 'fill'">
      <p class="small text-muted">{{ $t('finance-pages.settlements.stepFill') }}</p>
      <Form layout="vertical">
        <div class="row g-3">
          <div class="col-12 col-sm-4">
            <FormItem
              html-for="batch-supplier"
              :label="$t('finance-pages.settlements.colSupplier')"
              required
            >
              <Select
                v-model:value="createForm.supplierId"
                :options="supplierOptions"
                :placeholder="$t('finance-pages.settlements.supplierPlaceholder')"
                option-filter-prop="label"
                show-search
              />
            </FormItem>
          </div>
          <div class="col-12 col-sm-4">
            <FormItem
              html-for="batch-period"
              :label="$t('finance-pages.settlements.colPeriod')"
              required
            >
              <Select
                v-model:value="createForm.periodMonth"
                :options="periodOptions"
                :placeholder="$t('finance-pages.settlements.periodPlaceholder')"
              />
            </FormItem>
          </div>
          <div class="col-12 col-sm-4">
            <FormItem
              html-for="batch-method"
              :label="$t('finance-pages.settlements.colMethod')"
              required
            >
              <Select
                v-model:value="createForm.method"
                :options="methodOptions"
                :placeholder="$t('finance-pages.settlements.methodPlaceholder')"
              />
            </FormItem>
          </div>
        </div>
      </Form>

      <p class="mb-2 fw-semibold small">
        {{ $t('finance-pages.settlements.candidatesSection') }}
      </p>
      <div
        v-if="!candidatesLoading && createForm.supplierId && candidates.length === 0"
        class="alert alert-info"
        role="status"
      >
        <div class="fw-semibold">{{ $t('finance-pages.settlements.noCandidates') }}</div>
        <div class="small">{{ $t('finance-pages.settlements.emptyCandidatesHint') }}</div>
      </div>

      <div class="oms-table-scroll">
        <table class="table table-hover oms-data-table mb-0">
          <thead>
            <tr>
              <th style="width: 44px"></th>
              <th style="width: 160px">{{ $t('finance-pages.settlements.itemOrder') }}</th>
              <th>{{ $t('finance-pages.settlements.itemName') }}</th>
              <th class="text-end" style="width: 120px">
                {{ $t('finance-pages.receipts.colPayableAmount') }}
              </th>
              <th class="text-end" style="width: 120px">
                {{ $t('finance-pages.receipts.colConfirmedOut') }}
              </th>
              <th class="text-end" style="width: 120px">
                {{ $t('finance-pages.settlements.itemRemaining') }}
              </th>
              <th class="text-end" style="width: 150px">
                {{ $t('finance-pages.settlements.itemAmount') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in candidates" :key="item.payableId">
              <td>
                <input
                  :checked="isRowSelected(item.payableId)"
                  aria-label="选择待结算明细"
                  type="checkbox"
                  @change="toggleRow(item.payableId, ($event.target as HTMLInputElement).checked)"
                />
              </td>
              <td>{{ item.orderNumber }}</td>
              <td>{{ item.payableName }}</td>
              <td class="text-end">{{ formatMoney(item.payableAmount) }}</td>
              <td class="text-end">{{ formatMoney(item.settledAmount) }}</td>
              <td class="text-end fw-medium">{{ formatMoney(item.remainingAmount) }}</td>
              <td class="text-end">
                <span v-if="!isRowSelected(item.payableId)" class="small text-muted">
                  {{ $t('finance-pages.common.none') }}
                </span>
                <InputNumber
                  v-else
                  :max="item.remainingAmount"
                  :min="0.01"
                  :precision="2"
                  :value="itemAmounts[item.payableId]"
                  class="w-100"
                  size="small"
                  @update:value="onAmountInput(item.payableId, $event)"
                />
              </td>
            </tr>
            <tr v-if="candidatesLoading">
              <td class="py-4 text-center text-muted" colspan="7">
                {{ $t('shell.common.loading') }}
              </td>
            </tr>
            <tr v-else-if="candidates.length === 0">
              <td class="py-4 text-center text-muted" colspan="7">
                {{ $t('finance-pages.settlements.empty') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="mt-3 mb-0 small">
        {{
          $t('finance-pages.settlements.selectedTotal', {
            count: selectedTotal.count,
            total: formatMoney(selectedTotal.total),
          })
        }}
      </p>

      <div class="mt-3">
        <div class="small text-muted">{{ $t('finance-pages.settlements.voucher') }}</div>
        <Upload
          :accept="SETTLEMENT_VOUCHER_ACCEPT"
          :before-upload="onVoucherPick"
          :disabled="creating"
          :multiple="true"
          :show-upload-list="false"
          data-testid="batch-voucher"
        >
          <button type="button" class="btn btn-outline-secondary btn-sm">
            {{ $t('finance-pages.settlements.voucherPick') }}
          </button>
        </Upload>
        <p class="small text-muted mb-0">{{ $t('finance-pages.settlements.voucherHint') }}</p>
        <p v-if="voucherFiles.length === 0" class="small text-muted mb-0">
          {{ $t('finance-pages.settlements.voucherEmpty') }}
        </p>
        <ul v-else class="list-unstyled mb-0">
          <li
            v-for="(file, index) in voucherFiles"
            :key="file.name + index"
            class="d-flex align-items-center gap-2 small"
          >
            <span class="text-truncate" style="max-width: 240px">{{ file.name }}</span>
            <span class="text-muted">{{ formatVoucherSize(file.size) }}</span>
            <button type="button" class="btn btn-link btn-sm p-0 text-danger" @click="removeVoucher(index)">
              {{ $t('finance-pages.settlements.voucherRemove') }}
            </button>
          </li>
        </ul>
        <div v-if="voucherError" class="alert alert-danger mt-2 mb-0" role="alert">
          {{ voucherError }}
        </div>
      </div>
    </template>

    <template v-else-if="review">
      <p class="small text-muted">{{ $t('finance-pages.settlements.stepReview') }}</p>
      <div class="alert alert-warning" role="status">
        {{ $t('finance-pages.settlements.reviewNote') }}
      </div>
      <div class="row g-3 rounded border p-3 mb-3">
        <div class="col-12 col-sm-6 col-lg-3">
          <div class="small text-muted">{{ $t('finance-pages.settlements.colSupplier') }}</div>
          <div class="fw-medium">{{ review.supplierName }}</div>
        </div>
        <div class="col-12 col-sm-6 col-lg-3">
          <div class="small text-muted">{{ $t('finance-pages.settlements.colPeriod') }}</div>
          <div class="fw-medium">{{ review.periodMonth }}</div>
        </div>
        <div class="col-12 col-sm-6 col-lg-3">
          <div class="small text-muted">{{ $t('finance-pages.settlements.colMethod') }}</div>
          <div class="fw-medium">{{ review.method }}</div>
        </div>
        <div class="col-12 col-sm-6 col-lg-3">
          <div class="small text-muted">{{ $t('finance-pages.settlements.batchTotal') }}</div>
          <div class="fs-5 fw-semibold">{{ formatMoney(review.total) }}</div>
        </div>
      </div>
      <p class="mb-2 fw-semibold small">
        {{ $t('finance-pages.settlements.batchSummary', { count: review.count }) }}
      </p>
      <div class="oms-table-scroll">
        <table class="table table-hover oms-data-table mb-0">
          <thead>
            <tr>
              <th style="width: 160px">{{ $t('finance-pages.settlements.itemOrder') }}</th>
              <th>{{ $t('finance-pages.settlements.itemName') }}</th>
              <th class="text-end" style="width: 120px">
                {{ $t('finance-pages.receipts.colPayableAmount') }}
              </th>
              <th class="text-end" style="width: 120px">
                {{ $t('finance-pages.receipts.colConfirmedOut') }}
              </th>
              <th class="text-end" style="width: 140px">
                {{ $t('finance-pages.settlements.itemAmount') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in candidates.filter((row) => selectedPayableIds.includes(row.payableId))"
              :key="item.payableId"
            >
              <td>{{ item.orderNumber }}</td>
              <td>{{ item.payableName }}</td>
              <td class="text-end">{{ formatMoney(item.payableAmount) }}</td>
              <td class="text-end">{{ formatMoney(item.settledAmount) }}</td>
              <td class="text-end">
                <span class="badge badge-status badge-active">
                  {{ formatMoney(itemAmounts[item.payableId] ?? 0) }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template #footer>
      <Button v-if="step === 'review' && !creating" @click="backToFill">
        {{ $t('finance-pages.settlements.reviewCancel') }}
      </Button>
      <Button v-if="step === 'fill'" @click="close">
        {{ $t('finance-pages.common.cancel') }}
      </Button>
      <Button
        :loading="creating"
        type="primary"
        @click="step === 'review' ? submitCreate() : goReview()"
      >
        {{
          step === 'review'
            ? $t('finance-pages.settlements.reviewOk')
            : $t('finance-pages.settlements.stepReview')
        }}
      </Button>
    </template>
  </Modal>
</template>
