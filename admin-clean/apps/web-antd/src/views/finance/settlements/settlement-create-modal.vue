<script lang="ts" setup>
import type { PaymentMethod, SettlementCandidate } from '@erp/contracts';

import { computed, reactive, ref, watch } from 'vue';

import { PAYMENT_METHODS } from '@erp/contracts';
import {
  Alert,
  Button,
  Form,
  FormItem,
  InputNumber,
  Modal,
  Select,
  Table,
  Tag,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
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

const rowSelection = computed(() => ({
  onChange: (keys: (number | string)[]) => {
    selectedPayableIds.value = keys.map((key) => String(key));
  },
  selectedRowKeys: selectedPayableIds.value,
}));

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

const columns = computed(() => [
  { dataIndex: 'orderNumber', key: 'orderNumber', title: $t('finance-pages.settlements.itemOrder'), width: 160 },
  { dataIndex: 'payableName', key: 'payableName', title: $t('finance-pages.settlements.itemName') },
  {
    align: 'right' as const,
    dataIndex: 'payableAmount',
    key: 'payableAmount',
    title: $t('finance-pages.receipts.colPayableAmount'),
    width: 120,
  },
  {
    align: 'right' as const,
    dataIndex: 'settledAmount',
    key: 'settledAmount',
    title: $t('finance-pages.receipts.colConfirmedOut'),
    width: 120,
  },
  {
    align: 'right' as const,
    dataIndex: 'remainingAmount',
    key: 'remainingAmount',
    title: $t('finance-pages.settlements.itemRemaining'),
    width: 120,
  },
  {
    align: 'right' as const,
    dataIndex: 'amountInput',
    key: 'amountInput',
    title: $t('finance-pages.settlements.itemAmount'),
    width: 150,
  },
]);
</script>

<template>
  <Modal
    :cancel-text="step === 'review' ? $t('finance-pages.settlements.reviewCancel') : $t('finance-pages.common.cancel')"
    :confirm-loading="creating"
    :mask-closable="!creating"
    :ok-text="step === 'review' ? $t('finance-pages.settlements.reviewOk') : $t('finance-pages.settlements.stepReview')"
    :open="open"
    :title="step === 'review' ? $t('finance-pages.settlements.reviewTitle') : $t('finance-pages.settlements.createTitle')"
    :width="860"
    destroy-on-close
    @cancel="step === 'review' ? backToFill() : close()"
    @ok="step === 'review' ? submitCreate() : goReview()"
  >
    <Alert
      v-if="errorText"
      class="mb-3"
      :message="errorText"
      show-icon
      type="error"
    />

    <template v-if="step === 'fill'">
      <p class="mb-3 text-sm text-muted-foreground">
        {{ $t('finance-pages.settlements.stepFill') }}
      </p>
      <Form layout="vertical">
        <div class="grid gap-3 sm:grid-cols-3">
          <FormItem html-for="batch-supplier" :label="$t('finance-pages.settlements.colSupplier')" required>
            <Select
              v-model:value="createForm.supplierId"
              :options="supplierOptions"
              :placeholder="$t('finance-pages.settlements.supplierPlaceholder')"
              show-search
              option-filter-prop="label"
            />
          </FormItem>
          <FormItem html-for="batch-period" :label="$t('finance-pages.settlements.colPeriod')" required>
            <Select
              v-model:value="createForm.periodMonth"
              :options="periodOptions"
              :placeholder="$t('finance-pages.settlements.periodPlaceholder')"
            />
          </FormItem>
          <FormItem html-for="batch-method" :label="$t('finance-pages.settlements.colMethod')" required>
            <Select
              v-model:value="createForm.method"
              :options="methodOptions"
              :placeholder="$t('finance-pages.settlements.methodPlaceholder')"
            />
          </FormItem>
        </div>
      </Form>

      <p class="mb-2 text-sm font-medium">
        {{ $t('finance-pages.settlements.candidatesSection') }}
      </p>
      <Alert
        v-if="!candidatesLoading && createForm.supplierId && candidates.length === 0"
        class="mb-3"
        :message="$t('finance-pages.settlements.noCandidates')"
        :description="$t('finance-pages.settlements.emptyCandidatesHint')"
        show-icon
        type="info"
      />

      <Table
        :columns="columns"
        :data-source="candidates"
        :loading="candidatesLoading"
        :pagination="false"
        :row-selection="rowSelection"
        row-key="payableId"
        size="small"
      >
        <template #emptyText>
          <div class="py-6 text-center text-sm text-muted-foreground">
            {{ $t('finance-pages.settlements.empty') }}
          </div>
        </template>
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'payableAmount'">
            {{ formatMoney(record.payableAmount) }}
          </template>
          <template v-else-if="column.key === 'settledAmount'">
            {{ formatMoney(record.settledAmount) }}
          </template>
          <template v-else-if="column.key === 'remainingAmount'">
            <span class="font-medium">{{ formatMoney(record.remainingAmount) }}</span>
          </template>
          <template v-else-if="column.key === 'amountInput'">
            <span v-if="!selectedPayableIds.includes(record.payableId)" class="text-xs text-muted-foreground">
              {{ $t('finance-pages.common.none') }}
            </span>
            <InputNumber
              v-else
              :max="record.remainingAmount"
              :min="0.01"
              :precision="2"
              :value="itemAmounts[record.payableId]"
              class="w-full"
              size="small"
              @update:value="onAmountInput(record.payableId, $event)"
            />
          </template>
        </template>
      </Table>

      <p class="mt-3 text-sm">
        {{
          $t('finance-pages.settlements.selectedTotal', {
            count: selectedTotal.count,
            total: formatMoney(selectedTotal.total),
          })
        }}
      </p>
    </template>

    <template v-else-if="review">
      <p class="mb-3 text-sm text-muted-foreground">
        {{ $t('finance-pages.settlements.stepReview') }}
      </p>
      <Alert class="mb-3" :message="$t('finance-pages.settlements.reviewNote')" show-icon type="warning" />
      <div class="mb-3 grid gap-3 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div class="text-xs text-muted-foreground">{{ $t('finance-pages.settlements.colSupplier') }}</div>
          <div class="font-medium">{{ review.supplierName }}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground">{{ $t('finance-pages.settlements.colPeriod') }}</div>
          <div class="font-medium">{{ review.periodMonth }}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground">{{ $t('finance-pages.settlements.colMethod') }}</div>
          <div class="font-medium">{{ review.method }}</div>
        </div>
        <div>
          <div class="text-xs text-muted-foreground">{{ $t('finance-pages.settlements.batchTotal') }}</div>
          <div class="text-lg font-semibold">{{ formatMoney(review.total) }}</div>
        </div>
      </div>
      <p class="mb-2 text-sm font-medium">
        {{ $t('finance-pages.settlements.batchSummary', { count: review.count }) }}
      </p>
      <Table
        :columns="columns.filter((column) => column.key !== 'amountInput')"
        :data-source="candidates.filter((item) => selectedPayableIds.includes(item.payableId))"
        :pagination="false"
        row-key="payableId"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'payableAmount'">
            {{ formatMoney(record.payableAmount) }}
          </template>
          <template v-else-if="column.key === 'settledAmount'">
            {{ formatMoney(record.settledAmount) }}
          </template>
          <template v-else-if="column.key === 'remainingAmount'">
            <Tag>{{ formatMoney(itemAmounts[record.payableId] ?? 0) }}</Tag>
          </template>
        </template>
      </Table>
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
