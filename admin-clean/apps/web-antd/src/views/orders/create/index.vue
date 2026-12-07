<script lang="ts" setup>
import type {
  CreateOrderRequest,
  CustomerSource,
  OrderAiFieldName,
  OrderAiFieldStatus,
  OrderAiSuggestResponse,
  OrderAiNotice,
  OrderType,
} from '@erp/contracts';

import type { OrderMeasure } from '../order-calc';

import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';

import { Page } from '@vben/common-ui';

import {
  authorizationForRole,
  createOrderRequestSchema,
  moneySchema,
  PERMISSIONS,
  TOUR_FEE_CATEGORIES,
} from '@erp/contracts';
import {
  Alert,
  Alert as AlertBox,
  AutoComplete,
  Button,
  Card,
  DatePicker,
  Empty,
  Form,
  FormItem,
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  RadioGroup,
  Select,
  Textarea,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import { useCustomerOptions } from '#/views/trade/order/customer-options';

import {
  AI_FIELD_STATUS_LABEL_KEYS,
  AI_NOTICE_LABEL_KEYS,
  customerMatchOptions,
  draftToPatch,
  isWarningNotice,
  missingRequiredFields,
  overwrittenFields,
  receivableFromDraft,
  recognizedFieldCount,
  routeMatchOptions,
} from './ai-suggest';
import {
  buildQuickCustomerRequest,
  describeQuickCustomerError,
  EMPTY_QUICK_CUSTOMER_DRAFT,
  normalizeQuickCustomerResult,
  quickCustomerSourceOptions,
  validateQuickCustomer,
} from './quick-customer';
import {
  canAppendLine,
  computeOrderMeasure,
  isReturnDateValid,
  isValidPersonCount,
  MAX_ORDER_LINES,
  MAX_PERSON_COUNT,
  toCount,
} from '../order-calc';

defineOptions({ name: 'OrdersCreate' });

type FeeCategory = 'other' | 'ticket' | 'total' | 'vehicle';

interface ReceivableDraft {
  amount: number | undefined;
  feeCategory: FeeCategory | null;
  key: number;
  name: string;
}

interface PayableDraft extends ReceivableDraft {
  supplierId: string | undefined;
}

interface LookupOption {
  label: string;
  value: string;
}

const router = useRouter();
const authStore = useAuthStore();

const permissions = computed<readonly string[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));
const canCreateCustomer = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_WRITE));

const customerOptions = useCustomerOptions();

const routeOptions = ref<LookupOption[]>([]);
const routeLoading = ref(false);
const supplierOptions = ref<LookupOption[]>([]);
const supplierLoading = ref(false);
const lookupFailed = ref('');

/**
 * AI 辅助下单（R-ORDER-AI-01）。
 *
 * 面板只做三件事：贴文本、看建议、按下确认再改表单。不自动填：解析出来的
 * 往往有一半是要改的（人数、日期口语化、线路名不规范），自动填会让人以为
 * 已经录好了。
 */
const aiRawText = ref('');
const aiAnalyzing = ref(false);
const aiFailed = ref('');
const aiResult = ref<OrderAiSuggestResponse | null>(null);

const aiNoticeKeys = computed<OrderAiNotice[]>(() => aiResult.value?.notices ?? []);
const aiFields = computed<{ key: OrderAiFieldName; status: OrderAiFieldStatus }[]>(() => {
  const fields = aiResult.value?.fields;
  if (!fields) return [];
  return (Object.keys(fields) as OrderAiFieldName[]).map((key) => ({
    key,
    status: fields[key],
  }));
});
/** 字段名直接复用表单已有的标签文案，避免同一字段在页面上出现两种叫法。 */
const aiFieldLabelKeys: Record<OrderAiFieldName, string> = {
  adultCount: 'business-orders.createOrder.fieldAdultCount',
  childCount: 'business-orders.createOrder.fieldChildCount',
  customerName: 'business-orders.createOrder.fieldCustomer',
  customerPhone: 'business-orders.createOrder.customerLabel',
  departureCity: 'business-orders.createOrder.fieldDepartureCity',
  departureDate: 'business-orders.createOrder.fieldDepartureDate',
  returnDate: 'business-orders.createOrder.fieldReturnDate',
  routeName: 'business-orders.createOrder.fieldRouteName',
  totalAmount: 'business-orders.createOrder.aiFieldTotalAmount',
};

const aiPatch = computed(() => (aiResult.value ? draftToPatch(aiResult.value.draft) : {}));
const aiOverwrites = computed(() =>
  overwrittenFields(aiPatch.value, {
    adultCount: form.adultCount,
    childCount: form.childCount,
    departureDate: form.departureDate,
    remark: form.remark === '' ? undefined : form.remark,
    returnDate: form.returnDate,
    routeName: form.routeName,
  }),
);
const aiMissing = computed(() =>
  aiResult.value ? missingRequiredFields(aiResult.value.fields) : [],
);
const aiRecognized = computed(() =>
  aiResult.value ? recognizedFieldCount(aiResult.value.fields) : 0,
);
const aiCustomerOptions = computed(() =>
  customerMatchOptions(aiResult.value?.customerMatches ?? []),
);
const aiRouteOptions = computed(() => routeMatchOptions(aiResult.value?.routeMatches ?? []));

function aiFieldLabel(field: OrderAiFieldName): string {
  return $t(aiFieldLabelKeys[field]);
}

/** 补丁字段比解析字段少（不含客户与总价），标签另取一份。 */
const aiPatchFieldLabelKeys: Record<string, string> = {
  ...aiFieldLabelKeys,
  remark: 'business-orders.createOrder.fieldRemark',
};

function aiPatchFieldLabel(field: string): string {
  return $t(aiPatchFieldLabelKeys[field] ?? 'business-orders.createOrder.fieldRemark');
}

function aiFieldStatusLabel(status: OrderAiFieldStatus): string {
  return $t(AI_FIELD_STATUS_LABEL_KEYS[status]);
}

function aiNoticeLabel(notice: OrderAiNotice): string {
  return $t(AI_NOTICE_LABEL_KEYS[notice]);
}

async function analyze() {
  if (!canWrite.value || aiAnalyzing.value) return;
  aiFailed.value = '';
  aiAnalyzing.value = true;
  try {
    aiResult.value = await authStore.api.call('suggestOrderDraft', {
      body: { rawText: aiRawText.value },
    });
  } catch (error) {
    aiResult.value = null;
    aiFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-orders.createOrder.aiFailed');
  } finally {
    aiAnalyzing.value = false;
  }
}

/**
 * 应用建议：只写识别到的字段，并把总价落成一行应收。
 *
 * 总价那行只在应收为空时追加：用户可能已经手工录了拆分行（团费 + 门票），
 * 再塞一条「团款 7500」进去会让合计翻倍。
 */
function applySuggestion() {
  const result = aiResult.value;
  if (!result) return;
  const patch = draftToPatch(result.draft);
  if (patch.adultCount !== undefined) form.adultCount = patch.adultCount;
  if (patch.childCount !== undefined) form.childCount = patch.childCount;
  if (patch.departureDate !== undefined) form.departureDate = patch.departureDate;
  if (patch.returnDate !== undefined) form.returnDate = patch.returnDate;
  if (patch.routeName !== undefined) form.routeName = patch.routeName;
  if (patch.remark !== undefined) form.remark = patch.remark;

  const line = receivableFromDraft(result.draft);
  if (line && receivables.value.length === 0 && canAppendLine(0)) {
    rowSeq += 1;
    receivables.value = [
      { amount: line.amount, feeCategory: 'total', key: rowSeq, name: line.name },
    ];
  }
  clearErrors();
  message.success($t('business-orders.createOrder.aiApplied'));
}

/** 选中候选客户：走与手工选择同一条路径，客户下拉里也会跟着变。 */
function useCustomerMatch(customerId: string, name: string) {
  form.customerId = customerId;
  customerOptions.select(customerId);
  void customerOptions.ensure(customerId, name);
  message.success($t('business-orders.createOrder.aiCustomerApplied', { name }));
}

const quickCustomerOpen = ref(false);
const quickCustomerSaving = ref(false);
const quickCustomerDraft = reactive({ ...EMPTY_QUICK_CUSTOMER_DRAFT });
const quickCustomerErrors = reactive<Record<string, string>>({});
const quickCustomerFailed = ref('');
const quickCustomerSources = ref<CustomerSource[]>([]);
const quickCustomerValidation = computed(() => validateQuickCustomer(quickCustomerDraft));
const quickCustomerSourceOptionList = computed(() =>
  quickCustomerSourceOptions(
    quickCustomerSources.value,
    $t('business-orders.createOrder.quickCreateSourceDisabledSuffix'),
  ),
);

async function loadQuickCustomerSources() {
  try {
    // 来源列表失败不挡住建档：仍可用「来源 / 备注」自由输入。
    const result = await authStore.api.call('listCustomerSources', { body: {} });
    quickCustomerSources.value = result.sources;
  } catch {
    quickCustomerSources.value = [];
  }
}

function openQuickCustomer() {
  Object.assign(quickCustomerDraft, EMPTY_QUICK_CUSTOMER_DRAFT);
  for (const key of Object.keys(quickCustomerErrors)) delete quickCustomerErrors[key];
  quickCustomerFailed.value = '';
  quickCustomerOpen.value = true;
  void loadQuickCustomerSources();
}

function closeQuickCustomer() {
  if (quickCustomerSaving.value) return;
  quickCustomerOpen.value = false;
}

async function submitQuickCustomer() {
  if (quickCustomerSaving.value || !canCreateCustomer.value) return;
  const validation = quickCustomerValidation.value;
  for (const field of ['name', 'nameTooLong', 'phone', 'email', 'remarkTooLong']) {
    delete quickCustomerErrors[field];
  }
  if (validation.name) {
    quickCustomerErrors.name =
      validation.name === 'name'
        ? $t('business-orders.createOrder.quickCreateNameRequired')
        : $t('business-orders.createOrder.quickCreateNameTooLong');
  }
  if (validation.phone)
    quickCustomerErrors.phone = $t('business-orders.createOrder.quickCreatePhoneInvalid');
  if (validation.email)
    quickCustomerErrors.email = $t('business-orders.createOrder.quickCreateEmailInvalid');
  if (validation.remark)
    quickCustomerErrors.remark = $t('business-orders.createOrder.quickCreateSourceNoteTooLong');
  if (!validation.valid) return;
  quickCustomerSaving.value = true;
  quickCustomerFailed.value = '';
  try {
    const body = buildQuickCustomerRequest(quickCustomerDraft);
    const result = await authStore.api.call('createCustomer', { body });
    const outcome = normalizeQuickCustomerResult(
      result,
      $t('business-orders.createOrder.quickCreateDuplicate'),
      $t('business-orders.createOrder.quickCreateFailed'),
    );
    if (outcome.kind !== 'created') {
      quickCustomerFailed.value = outcome.message;
      return;
    }
    form.customerId = outcome.customer.id;
    customerOptions.select(outcome.customer.id);
    void customerOptions.ensure(outcome.customer.id, outcome.customer.name);
    quickCustomerOpen.value = false;
    message.success(
      $t('business-orders.createOrder.quickCreateSuccess', { name: outcome.customer.name }),
    );
  } catch (error) {
    quickCustomerFailed.value = describeQuickCustomerError(
      error,
      $t('business-orders.createOrder.quickCreateConflict'),
      $t('business-orders.createOrder.quickCreateFailed'),
    );
  } finally {
    quickCustomerSaving.value = false;
  }
}

function useRouteMatch(routeName: string) {
  form.routeName = routeName;
  if (!routeOptions.value.some((item) => item.value === routeName)) {
    routeOptions.value = [{ label: routeName, value: routeName }, ...routeOptions.value];
  }
}

function resetSuggestion() {
  aiRawText.value = '';
  aiResult.value = null;
  aiFailed.value = '';
}

const submitting = ref(false);
const submitFailed = ref('');
const fieldErrors = reactive<Record<string, string>>({});

const form = reactive({
  adultCount: 1 as number | undefined,
  childCount: 0 as number | undefined,
  customerId: undefined as string | undefined,
  departureDate: undefined as string | undefined,
  orderType: 'booking' as OrderType,
  remark: '',
  returnDate: undefined as string | undefined,
  routeName: undefined as string | undefined,
});

let rowSeq = 0;
const receivables = ref<ReceivableDraft[]>([]);
const payables = ref<PayableDraft[]>([]);

const feeCategoryLabelKeys: Record<FeeCategory, string> = {
  other: 'business-orders.createOrder.feeCategoryOther',
  ticket: 'business-orders.createOrder.feeCategoryTicket',
  total: 'business-orders.createOrder.feeCategoryTotal',
  vehicle: 'business-orders.createOrder.feeCategoryVehicle',
};

function newReceivableRow(): ReceivableDraft {
  rowSeq += 1;
  return { amount: undefined, feeCategory: null, key: rowSeq, name: '' };
}

function newPayableRow(): PayableDraft {
  rowSeq += 1;
  return { amount: undefined, feeCategory: null, key: rowSeq, name: '', supplierId: undefined };
}

const measure = computed<OrderMeasure>(() =>
  computeOrderMeasure({
    adultCount: form.adultCount ?? 0,
    childCount: form.childCount ?? 0,
    // 草稿行允许空金额，汇总只按已填金额计入。
    payables: payables.value.map((row) => ({ amount: row.amount ?? 0 })),
    receivables: receivables.value.map((row) => ({ amount: row.amount ?? 0 })),
  }),
);

const personCount = computed(() => measure.value.personCount);

const feeCategoryOptions = computed(() =>
  TOUR_FEE_CATEGORIES.map((item) => ({
    label: $t(feeCategoryLabelKeys[item]),
    value: item,
  })),
);

const orderTypeOptions = computed(() => [
  { label: $t('business-orders.createOrder.orderTypeBooking'), value: 'booking' },
  { label: $t('business-orders.createOrder.orderTypeActive'), value: 'active' },
]);

const maxLines = MAX_ORDER_LINES;

function rowKey(prefix: string, index: number, field: string): string {
  return `${prefix}-${index}-${field}`;
}

function onFeeCategoryChange(row: ReceivableDraft, value: unknown) {
  row.feeCategory = (value ?? null) as FeeCategory | null;
}

/** 明细行错误：项目名优先，其次金额／供应商，一行内一次说清。 */
function receivableError(index: number): string {
  return (
    fieldErrors[rowKey('receivable', index, 'name')] ??
    fieldErrors[rowKey('receivable', index, 'amount')] ??
    ''
  );
}

function payableError(index: number): string {
  return (
    fieldErrors[rowKey('payable', index, 'supplier')] ??
    fieldErrors[rowKey('payable', index, 'name')] ??
    fieldErrors[rowKey('payable', index, 'amount')] ??
    ''
  );
}

async function loadRoutes() {
  routeLoading.value = true;
  try {
    const result = await authStore.api.call('listRoutes', {
      body: { order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
    // 订单只保存线路名快照，因此 label 与 value 都用名称，不引用线路 id。
    routeOptions.value = result.items.map((item) => ({ label: item.name, value: item.name }));
  } catch (error) {
    lookupFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-orders.createOrder.lookupFailed');
  } finally {
    routeLoading.value = false;
  }
}

async function loadSuppliers() {
  supplierLoading.value = true;
  try {
    const result = await authStore.api.call('listSuppliers', {
      body: { order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
    supplierOptions.value = result.items.map((item) => ({ label: item.name, value: item.id }));
  } catch (error) {
    lookupFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-orders.createOrder.lookupFailed');
  } finally {
    supplierLoading.value = false;
  }
}

function clearErrors() {
  for (const key of Object.keys(fieldErrors)) {
    delete fieldErrors[key];
  }
}

function isValidAmount(value: number | undefined): boolean {
  return moneySchema.safeParse(value).success;
}

/** 提交前的前端校验；返回 true 表示可以提交。金额权威仍以服务端为准。 */
function validate(): boolean {
  clearErrors();
  if (!form.customerId) {
    fieldErrors.customerId = $t('business-orders.createOrder.customerRequired');
  }
  if (!isValidPersonCount(form.adultCount, form.childCount)) {
    fieldErrors.personCount = $t('business-orders.createOrder.personRequired');
  }
  if (!isReturnDateValid(form.departureDate, form.returnDate)) {
    fieldErrors.returnDate = $t('business-orders.createOrder.returnBeforeDeparture');
  }
  if (form.remark.trim().length > 2000) {
    fieldErrors.remark = $t('business-orders.createOrder.remarkTooLong');
  }
  if ((form.routeName ?? '').trim().length > 100) {
    fieldErrors.routeName = $t('business-orders.createOrder.routeNameTooLong');
  }
  receivables.value.forEach((row, index) => {
    if (!row.name.trim()) {
      fieldErrors[rowKey('receivable', index, 'name')] = $t(
        'business-orders.createOrder.lineNameRequired',
        { line: index + 1 },
      );
    }
    if (!isValidAmount(row.amount)) {
      fieldErrors[rowKey('receivable', index, 'amount')] = $t(
        'business-orders.createOrder.lineAmountInvalid',
        { line: index + 1 },
      );
    }
  });
  payables.value.forEach((row, index) => {
    if (!row.name.trim()) {
      fieldErrors[rowKey('payable', index, 'name')] = $t(
        'business-orders.createOrder.lineNameRequired',
        { line: index + 1 },
      );
    }
    if (!row.supplierId) {
      fieldErrors[rowKey('payable', index, 'supplier')] = $t(
        'business-orders.createOrder.lineSupplierRequired',
        { line: index + 1 },
      );
    }
    if (!isValidAmount(row.amount)) {
      fieldErrors[rowKey('payable', index, 'amount')] = $t(
        'business-orders.createOrder.lineAmountInvalid',
        { line: index + 1 },
      );
    }
  });
  const issueCount = Object.keys(fieldErrors).length;
  if (issueCount > 0) {
    submitFailed.value = $t('business-orders.createOrder.validationFailed', {
      count: issueCount,
    });
    return false;
  }
  return true;
}

function buildBody(): CreateOrderRequest {
  return {
    adultCount: toCount(form.adultCount),
    childCount: toCount(form.childCount),
    customerId: form.customerId ?? '',
    departureDate: form.departureDate ?? null,
    orderType: form.orderType,
    payables: payables.value.map((row) => ({
      amount: row.amount ?? 0,
      name: row.name.trim(),
      supplierId: row.supplierId ?? '',
    })),
    receivables: receivables.value.map((row) => ({
      amount: row.amount ?? 0,
      feeCategory: row.feeCategory,
      name: row.name.trim(),
    })),
    remark: form.remark.trim() || null,
    returnDate: form.returnDate ?? null,
    routeName: (form.routeName ?? '').trim() || null,
  };
}

/** 把契约 zod 校验结果映射到具体字段，避免只报一句「参数不合法」。 */
function applyContractIssues(body: CreateOrderRequest): number {
  const parsed = createOrderRequestSchema.safeParse(body);
  if (parsed.success) {
    return 0;
  }
  let mapped = 0;
  for (const issue of parsed.error.issues) {
    const head = String(issue.path[0] ?? '');
    const index = typeof issue.path[1] === 'number' ? issue.path[1] : undefined;
    const tail = typeof issue.path[2] === 'string' ? issue.path[2] : '';
    let key = head;
    if (index !== undefined && tail) {
      const prefix = head === 'payables' ? 'payable' : 'receivable';
      const field = tail === 'supplierId' ? 'supplier' : tail;
      key = rowKey(prefix, index, field);
    }
    if (!fieldErrors[key]) {
      fieldErrors[key] = issue.message;
      mapped += 1;
    }
  }
  return mapped;
}

function describeError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  return $t('business-orders.createOrder.createFailed');
}

async function submit() {
  if (!canWrite.value || submitting.value) {
    return;
  }
  submitFailed.value = '';
  if (!validate()) {
    return;
  }
  const body = buildBody();
  const issueCount = applyContractIssues(body);
  if (issueCount > 0) {
    submitFailed.value = $t('business-orders.createOrder.validationFailed', {
      count: issueCount,
    });
    return;
  }
  submitting.value = true;
  try {
    await authStore.api.call('createOrder', { body });
    message.success($t('business-orders.createOrder.created'));
    await router.push('/orders');
  } catch (error) {
    submitFailed.value = describeError(error);
  } finally {
    submitting.value = false;
  }
}

function appendReceivable() {
  if (!canAppendLine(receivables.value.length)) {
    message.warning($t('business-orders.createOrder.maxLinesReached'));
    return;
  }
  receivables.value = [...receivables.value, newReceivableRow()];
}

function appendPayable() {
  if (!canAppendLine(payables.value.length)) {
    message.warning($t('business-orders.createOrder.maxLinesReached'));
    return;
  }
  payables.value = [...payables.value, newPayableRow()];
}

function removeReceivable(index: number) {
  receivables.value = receivables.value.filter((_row, at) => at !== index);
}

function removePayable(index: number) {
  payables.value = payables.value.filter((_row, at) => at !== index);
}

function resetForm() {
  form.adultCount = 1;
  form.childCount = 0;
  form.customerId = undefined;
  form.departureDate = undefined;
  form.orderType = 'booking';
  form.remark = '';
  form.returnDate = undefined;
  form.routeName = undefined;
  receivables.value = [];
  payables.value = [];
  clearErrors();
  submitFailed.value = '';
  customerOptions.select(undefined);
}

function back() {
  void router.push('/orders');
}

onMounted(() => {
  void customerOptions.load();
  void loadRoutes();
  void loadSuppliers();
});
</script>

<template>
  <Page
    :description="$t('business-orders.createOrder.description')"
    :title="$t('business-orders.createOrder.title')"
  >
    <Alert
      v-if="!canWrite"
      class="mb-4"
      show-icon
      type="warning"
      :message="$t('business-orders.createOrder.submitBlockedNoPermission')"
    />

    <Alert
      v-if="submitFailed"
      class="mb-4"
      role="alert"
      show-icon
      type="error"
      :message="submitFailed"
    />

    <Alert v-if="lookupFailed" class="mb-4" show-icon type="warning" :message="lookupFailed" />

    <Card class="mb-4" :title="$t('business-orders.createOrder.aiTitle')">
      <p class="mb-3 text-xs text-muted-foreground">
        {{ $t('business-orders.createOrder.aiDescription') }}
      </p>
      <Textarea
        v-model:value="aiRawText"
        :disabled="!canWrite || aiAnalyzing"
        :placeholder="$t('business-orders.createOrder.aiPlaceholder')"
        :rows="4"
        data-testid="ai-raw-text"
        show-count
      />
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <Button
          :disabled="!canWrite || aiAnalyzing || aiRawText.trim() === ''"
          :loading="aiAnalyzing"
          data-testid="ai-analyze"
          type="primary"
          @click="analyze"
        >
          {{
            aiAnalyzing
              ? $t('business-orders.createOrder.aiAnalyzing')
              : $t('business-orders.createOrder.aiAnalyze')
          }}
        </Button>
        <Button v-if="aiResult" :disabled="aiAnalyzing" @click="resetSuggestion">
          {{ $t('business-orders.common.reset') }}
        </Button>
      </div>

      <Alert
        v-if="aiFailed"
        class="mt-3"
        data-testid="ai-failed"
        role="alert"
        show-icon
        type="error"
        :message="aiFailed"
      />

      <template v-if="aiResult">
        <div class="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span class="text-muted-foreground">
            {{
              $t('business-orders.createOrder.aiRecognizedCount', {
                count: aiRecognized,
              })
            }}
          </span>
          <span
            v-for="field in aiFields"
            :key="field.key"
            class="rounded border px-2 py-0.5"
            :class="
              field.status === 'ok'
                ? 'border-green-600 text-green-700'
                : field.status === 'required'
                  ? 'border-red-600 text-red-700'
                  : 'border-gray-300 text-muted-foreground'
            "
          >
            {{ aiFieldLabel(field.key) }}：{{ aiFieldStatusLabel(field.status) }}
          </span>
        </div>

        <AlertBox
          v-for="notice in aiNoticeKeys"
          :key="notice"
          class="mt-3"
          show-icon
          :type="isWarningNotice(notice) ? 'warning' : 'info'"
          :message="aiNoticeLabel(notice)"
        />

        <Alert
          v-if="aiRecognized === 0"
          class="mt-3"
          data-testid="ai-empty"
          show-icon
          type="info"
          :message="$t('business-orders.createOrder.aiNothingRecognized')"
        />

        <p v-if="aiMissing.length > 0" class="mt-3 text-xs text-red-600" data-testid="ai-missing">
          {{
            $t('business-orders.createOrder.aiMissingRequired', {
              fields: aiMissing.map(aiFieldLabel).join('、'),
            })
          }}
        </p>

        <p v-if="aiOverwrites.length > 0" class="mt-1 text-xs text-orange-600" data-testid="ai-overwrite">
          {{
            $t('business-orders.createOrder.aiOverwriteWarning', {
              fields: aiOverwrites.map(aiPatchFieldLabel).join('、'),
            })
          }}
        </p>

        <div
          v-if="aiCustomerOptions.length > 0"
          class="mt-3 rounded border p-2"
          data-testid="ai-customer-matches"
        >
          <p class="mb-1 text-xs font-semibold">
            {{ $t('business-orders.createOrder.aiCustomerMatches') }}
          </p>
          <div
            v-for="item in aiResult.customerMatches"
            :key="item.id"
            class="flex items-center justify-between gap-2 py-0.5 text-xs"
          >
            <span>{{ item.name }}（{{ item.phoneMasked }}）</span>
            <Button size="small" type="link" @click="useCustomerMatch(item.id, item.name)">
              {{ $t('business-orders.createOrder.aiUseCustomer') }}
            </Button>
          </div>
        </div>

        <div
          v-if="aiRouteOptions.length > 0"
          class="mt-3 rounded border p-2"
          data-testid="ai-route-matches"
        >
          <p class="mb-1 text-xs font-semibold">
            {{ $t('business-orders.createOrder.aiRouteMatches') }}
          </p>
          <div
            v-for="item in aiRouteOptions"
            :key="item.value"
            class="flex items-center justify-between gap-2 py-0.5 text-xs"
          >
            <span>{{ item.label }}</span>
            <Button size="small" type="link" @click="useRouteMatch(item.value)">
              {{ $t('business-orders.createOrder.aiUseRoute') }}
            </Button>
          </div>
        </div>

        <div class="mt-3">
          <Button :disabled="!canWrite" data-testid="ai-apply" type="primary" @click="applySuggestion">
            {{ $t('business-orders.createOrder.aiApply') }}
          </Button>
        </div>
      </template>
    </Card>

    <Modal
      :open="quickCustomerOpen"
      :title="$t('business-orders.createOrder.quickCreateTitle')"
      :confirm-loading="quickCustomerSaving"
      :ok-text="$t('business-orders.createOrder.quickCreate')"
      data-testid="quick-customer-modal"
      destroy-on-close
      @ok="submitQuickCustomer"
      @cancel="closeQuickCustomer"
    >
      <p class="mb-3 text-xs text-muted-foreground">
        {{ $t('business-orders.createOrder.quickCreateDescription') }}
      </p>
      <Alert
        v-if="quickCustomerFailed"
        class="mb-3"
        role="alert"
        type="warning"
        :message="quickCustomerFailed"
      />
      <Form layout="vertical">
        <FormItem :label="$t('business-orders.createOrder.quickCreateName')" required>
          <Input
            v-model:value="quickCustomerDraft.name"
            data-testid="quick-customer-name"
            :maxlength="100"
            :placeholder="$t('business-orders.createOrder.quickCreateNamePlaceholder')"
          />
          <span v-if="quickCustomerErrors.name" class="text-xs text-red-600">{{ quickCustomerErrors.name }}</span>
        </FormItem>
        <FormItem :label="$t('business-orders.createOrder.quickCreatePhone')">
          <Input
            v-model:value="quickCustomerDraft.phone"
            data-testid="quick-customer-phone"
            :maxlength="32"
            :placeholder="$t('business-orders.createOrder.quickCreatePhonePlaceholder')"
          />
          <span v-if="quickCustomerErrors.phone" class="text-xs text-red-600">{{ quickCustomerErrors.phone }}</span>
        </FormItem>
        <FormItem :label="$t('business-orders.createOrder.quickCreateEmail')">
          <Input
            v-model:value="quickCustomerDraft.email"
            data-testid="quick-customer-email"
            :placeholder="$t('business-orders.createOrder.quickCreateEmailPlaceholder')"
          />
          <span v-if="quickCustomerErrors.email" class="text-xs text-red-600">{{ quickCustomerErrors.email }}</span>
        </FormItem>
        <FormItem :label="$t('business-orders.createOrder.quickCreateSource')">
          <Select
            v-model:value="quickCustomerDraft.sourceId"
            :options="quickCustomerSourceOptionList"
            :placeholder="$t('business-orders.createOrder.quickCreateSourcePlaceholder')"
            allow-clear
            data-testid="quick-customer-source"
          />
        </FormItem>
        <FormItem :label="$t('business-orders.createOrder.quickCreateSourceNote')">
          <Textarea
            v-model:value="quickCustomerDraft.remark"
            :auto-size="{ minRows: 2, maxRows: 4 }"
            data-testid="quick-customer-remark"
            :maxlength="2000"
            :placeholder="$t('business-orders.createOrder.quickCreateSourceNotePlaceholder')"
          />
          <span v-if="quickCustomerErrors.remark" class="text-xs text-red-600">{{ quickCustomerErrors.remark }}</span>
        </FormItem>
      </Form>
    </Modal>

    <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card>
        <Form layout="vertical" :model="form">
          <h4 class="mb-3 mt-2 text-sm font-semibold">
            {{ $t('business-orders.createOrder.groupCustomer') }}
          </h4>
          <div class="grid grid-cols-2 gap-x-4">
            <FormItem
              class="col-span-2"
              :label="$t('business-orders.createOrder.fieldCustomer')"
              required
            >
              <Select
                v-model:value="form.customerId"
                :filter-option="false"
                :loading="customerOptions.loading.value"
                :not-found-content="$t('business-orders.createOrder.customerSearchEmpty')"
                :options="customerOptions.options.value"
                :placeholder="$t('business-orders.createOrder.customerPlaceholder')"
                show-search
                @change="(value) => customerOptions.select(value as string | undefined)"
                @search="customerOptions.search"
              />
              <div class="flex items-center gap-2">
                <Button
                  :disabled="!canCreateCustomer"
                  data-testid="quick-customer-button"
                  size="small"
                  type="link"
                  @click="openQuickCustomer"
                >
                  {{ $t('business-orders.createOrder.quickCreate') }}
                </Button>
                <span class="text-xs text-muted-foreground">
                  {{ $t('business-orders.createOrder.quickCreateDescription') }}
                </span>
              </div>
              <span v-if="fieldErrors.customerId" class="text-xs text-red-600">
                {{ fieldErrors.customerId }}
              </span>
            </FormItem>
            <FormItem :label="$t('business-orders.createOrder.fieldOrderType')" required>
              <RadioGroup
                v-model:value="form.orderType"
                :options="orderTypeOptions"
                option-type="button"
              />
              <span class="block text-xs text-muted-foreground">
                {{ $t('business-orders.createOrder.orderTypeHint') }}
              </span>
            </FormItem>
            <FormItem :label="$t('business-orders.createOrder.personCountLabel')">
              <span class="font-semibold">{{ personCount }}</span>
              <span class="block text-xs text-muted-foreground">
                {{ $t('business-orders.createOrder.personCountHint') }}
              </span>
              <span v-if="fieldErrors.personCount" class="text-xs text-red-600">
                {{ fieldErrors.personCount }}
              </span>
            </FormItem>
            <FormItem :label="$t('business-orders.createOrder.fieldAdultCount')" required>
              <InputNumber
                v-model:value="form.adultCount"
                class="w-full"
                :max="MAX_PERSON_COUNT"
                :min="0"
                :precision="0"
              />
            </FormItem>
            <FormItem :label="$t('business-orders.createOrder.fieldChildCount')" required>
              <InputNumber
                v-model:value="form.childCount"
                class="w-full"
                :max="MAX_PERSON_COUNT"
                :min="0"
                :precision="0"
              />
            </FormItem>
          </div>

          <h4 class="mb-3 mt-4 text-sm font-semibold">
            {{ $t('business-orders.createOrder.groupRoute') }}
          </h4>
          <div class="grid grid-cols-2 gap-x-4">
            <FormItem class="col-span-2" :label="$t('business-orders.createOrder.fieldRouteName')">
              <AutoComplete
                v-model:value="form.routeName"
                class="w-full"
                :options="routeOptions"
                :placeholder="$t('business-orders.createOrder.routeNamePlaceholder')"
              />
              <span v-if="routeLoading" class="block text-xs text-muted-foreground">
                {{ $t('business-orders.common.loading') }}
              </span>
              <span v-if="fieldErrors.routeName" class="text-xs text-red-600">
                {{ fieldErrors.routeName }}
              </span>
            </FormItem>
            <FormItem :label="$t('business-orders.createOrder.fieldDepartureDate')">
              <DatePicker
                v-model:value="form.departureDate"
                class="w-full"
                :placeholder="$t('business-orders.createOrder.datePlaceholder')"
                value-format="YYYY-MM-DD"
              />
            </FormItem>
            <FormItem :label="$t('business-orders.createOrder.fieldReturnDate')">
              <DatePicker
                v-model:value="form.returnDate"
                class="w-full"
                :placeholder="$t('business-orders.createOrder.datePlaceholder')"
                value-format="YYYY-MM-DD"
              />
              <span v-if="fieldErrors.returnDate" class="text-xs text-red-600">
                {{ fieldErrors.returnDate }}
              </span>
            </FormItem>
          </div>

          <h4 class="mb-3 mt-4 text-sm font-semibold">
            {{ $t('business-orders.createOrder.groupReceivable') }}
          </h4>
          <Empty
            v-if="receivables.length === 0"
            class="py-6"
            :description="$t('business-orders.createOrder.emptyReceivable')"
          />
          <div
            v-for="(row, index) in receivables"
            :key="row.key"
            class="mb-2 flex flex-wrap items-start gap-2"
          >
            <Input
              v-model:value="row.name"
              class="min-w-40 flex-1"
              :maxlength="100"
              :placeholder="$t('business-orders.createOrder.lineNamePlaceholder')"
            />
            <Select
              class="w-32"
              :options="feeCategoryOptions"
              :placeholder="$t('business-orders.createOrder.feeCategoryUnclassified')"
              :value="row.feeCategory ?? undefined"
              allow-clear
              @update:value="onFeeCategoryChange(row, $event)"
            />
            <InputNumber
              v-model:value="row.amount"
              class="w-36"
              :max="999999999999.99"
              :min="0"
              :placeholder="$t('business-orders.createOrder.lineAmountLabel')"
              :precision="2"
            />
            <Popconfirm
              :cancel-text="$t('business-orders.common.cancel')"
              :ok-text="$t('business-orders.createOrder.removeLine')"
              :title="$t('business-orders.createOrder.removeLineConfirm')"
              @confirm="removeReceivable(index)"
            >
              <Button danger size="small" type="text">
                {{ $t('business-orders.createOrder.removeLine') }}
              </Button>
            </Popconfirm>
            <span
              v-if="receivableError(index)"
              class="w-full text-xs text-red-600"
            >
              {{ receivableError(index) }}
            </span>
          </div>
          <Button
            class="mt-2"
            :disabled="receivables.length >= maxLines"
            size="small"
            type="dashed"
            @click="appendReceivable"
          >
            {{ $t('business-orders.createOrder.addReceivable') }}
          </Button>

          <h4 class="mb-3 mt-6 text-sm font-semibold">
            {{ $t('business-orders.createOrder.groupPayable') }}
          </h4>
          <Empty
            v-if="payables.length === 0"
            class="py-6"
            :description="$t('business-orders.createOrder.emptyPayable')"
          />
          <div
            v-for="(row, index) in payables"
            :key="row.key"
            class="mb-2 flex flex-wrap items-start gap-2"
          >
            <Select
              v-model:value="row.supplierId"
              class="w-44"
              :loading="supplierLoading"
              :options="supplierOptions"
              :placeholder="$t('business-orders.createOrder.lineSupplierPlaceholder')"
              show-search
            />
            <Input
              v-model:value="row.name"
              class="min-w-40 flex-1"
              :maxlength="100"
              :placeholder="$t('business-orders.createOrder.lineNamePlaceholder')"
            />
            <InputNumber
              v-model:value="row.amount"
              class="w-36"
              :max="999999999999.99"
              :min="0"
              :placeholder="$t('business-orders.createOrder.lineAmountLabel')"
              :precision="2"
            />
            <Popconfirm
              :cancel-text="$t('business-orders.common.cancel')"
              :ok-text="$t('business-orders.createOrder.removeLine')"
              :title="$t('business-orders.createOrder.removeLineConfirm')"
              @confirm="removePayable(index)"
            >
              <Button danger size="small" type="text">
                {{ $t('business-orders.createOrder.removeLine') }}
              </Button>
            </Popconfirm>
            <span v-if="payableError(index)" class="w-full text-xs text-red-600">
              {{ payableError(index) }}
            </span>
          </div>
          <Button
            class="mt-2"
            :disabled="payables.length >= maxLines"
            size="small"
            type="dashed"
            @click="appendPayable"
          >
            {{ $t('business-orders.createOrder.addPayable') }}
          </Button>

          <h4 class="mb-3 mt-6 text-sm font-semibold">
            {{ $t('business-orders.createOrder.groupRemark') }}
          </h4>
          <FormItem :label="$t('business-orders.createOrder.fieldRemark')">
            <Textarea
              v-model:value="form.remark"
              :maxlength="2000"
              :placeholder="$t('business-orders.createOrder.remarkPlaceholder')"
              :rows="3"
              show-count
            />
            <span v-if="fieldErrors.remark" class="text-xs text-red-600">
              {{ fieldErrors.remark }}
            </span>
          </FormItem>
        </Form>

        <div class="mt-4 flex flex-wrap items-center gap-2">
          <Button :disabled="submitting" type="primary" @click="submit">
            {{
              submitting
                ? $t('business-orders.createOrder.submitting')
                : $t('business-orders.createOrder.submit')
            }}
          </Button>
          <Button :disabled="submitting" @click="back">
            {{ $t('business-orders.createOrder.backToList') }}
          </Button>
          <Popconfirm
            :cancel-text="$t('business-orders.common.cancel')"
            :ok-text="$t('business-orders.createOrder.resetForm')"
            :title="$t('business-orders.createOrder.resetConfirm')"
            @confirm="resetForm"
          >
            <Button :disabled="submitting" type="text">
              {{ $t('business-orders.createOrder.resetForm') }}
            </Button>
          </Popconfirm>
        </div>
      </Card>

      <Card
        class="h-fit lg:sticky lg:top-4"
        :title="$t('business-orders.createOrder.summaryTitle')"
      >
        <dl class="space-y-2 text-sm">
          <div class="flex items-center justify-between">
            <dt class="text-muted-foreground">
              {{ $t('business-orders.createOrder.summaryReceivable') }}
            </dt>
            <dd class="font-semibold">{{ formatMoney(measure.receivableTotal) }}</dd>
          </div>
          <div class="flex items-center justify-between">
            <dt class="text-muted-foreground">
              {{ $t('business-orders.createOrder.summaryPayable') }}
            </dt>
            <dd class="font-semibold">{{ formatMoney(measure.payableTotal) }}</dd>
          </div>
          <div class="flex items-center justify-between">
            <dt class="text-muted-foreground">
              {{ $t('business-orders.createOrder.summaryProfit') }}
            </dt>
            <dd
              class="font-semibold"
              :class="measure.profit < 0 ? 'text-red-600' : 'text-green-600'"
            >
              {{ formatMoney(measure.profit) }}
            </dd>
          </div>
          <div class="flex items-center justify-between">
            <dt class="text-muted-foreground">
              {{ $t('business-orders.createOrder.summaryGrossMargin') }}
            </dt>
            <dd class="font-semibold">{{ formatRatio(measure.grossMargin) }}</dd>
          </div>
          <div class="flex items-center justify-between">
            <dt class="text-muted-foreground">
              {{ $t('business-orders.createOrder.summaryPeople') }}
            </dt>
            <dd class="font-semibold">{{ measure.personCount }}</dd>
          </div>
          <div class="flex items-center justify-between">
            <dt class="text-muted-foreground">
              {{ $t('business-orders.createOrder.summaryAverage') }}
            </dt>
            <dd class="font-semibold">{{ formatMoney(measure.averageOrderValue) }}</dd>
          </div>
        </dl>
        <p class="mt-3 text-xs text-muted-foreground">
          {{ $t('business-orders.createOrder.summaryNotice') }}
        </p>
        <p class="mt-1 text-xs text-muted-foreground">
          {{ $t('business-orders.createOrder.summaryZeroHint') }}
        </p>
      </Card>
    </div>
  </Page>
</template>
