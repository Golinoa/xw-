<script lang="ts" setup>
import type {
  CreateOrderRequest,
  CustomerSource,
  OrderAiCreditBalance,
  OrderAiFieldName,
  OrderAiFieldStatus,
  OrderAiNotice,
  OrderAiSuggestResponse,
  OrderType,
} from '@erp/contracts';

import type { OrderMeasure } from '../order-calc';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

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
  DatePicker,
  Empty,
  Form,
  FormItem,
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Select,
  Textarea,
  Upload,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { uploadToSignedUrl } from '#/lib/upload-signed';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import { useCustomerOptions } from '#/views/trade/order/customer-options';
import {
  fetchAllPagesDetailed,
  isRouteSnapshotValue,
  isUuidValue,
  lookupTruncatedMessageKey,
  partialItemsOf,
  routeNameFromSnapshotValue,
  routeSnapshotValue,
} from '#/views/trade/order/lookup-options';

import {
  canAppendLine,
  computeOrderMeasure,
  isReturnDateValid,
  isValidPersonCount,
  MAX_ORDER_LINES,
  MAX_PERSON_COUNT,
  toCount,
} from '../order-calc';
import {
  hasRequiredReceivable,
  isIncompletePayableRow,
  requiresOrderReceivable,
  showsOrderPayables,
  submittablePayableRows,
} from '../order-role-policy';
import {
  AI_FIELD_STATUS_LABEL_KEYS,
  AI_NOTICE_LABEL_KEYS,
  customerMatchOptions,
  deductedSummary,
  draftToPatch,
  engineLabelKey,
  hasEnoughAiCredits,
  isWarningNotice,
  missingRequiredFields,
  overwrittenFields,
  parseInsufficientDetail,
  receivableFromDraft,
  recognizedFieldCount,
  resolveAiPanelState,
  routeMatchOptions,
} from './ai-suggest';
import {
  CONTRACT_ACCEPT,
  contractContentType,
  contractFileRejection,
  formatFileSize,
} from './contract-files';
import {
  createOrderResetSnapshot,
  DEFAULT_DESTINATION,
  DEFAULT_TOUR_CODE,
} from './order-form-reset';
import {
  buildQuickCustomerRequest,
  describeQuickCustomerError,
  EMPTY_QUICK_CUSTOMER_DRAFT,
  normalizeQuickCustomerResult,
  quickCustomerSourceOptions,
  validateQuickCustomer,
} from './quick-customer';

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
const route = useRoute();
const authStore = useAuthStore();

const currentRole = computed(() => authStore.currentOrganization?.role);
const permissions = computed<readonly string[]>(() => {
  const role = currentRole.value;
  return role ? authorizationForRole(role).permissions : [];
});
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));
const canCreateCustomer = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_WRITE));
const canCreateRoute = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_WRITE));
const canCreateSupplier = computed(() => permissions.value.includes(PERMISSIONS.SUPPLIER_WRITE));
/** 基础应付成本属于计调工作，销售端不展示也不校验。 */
const showPayables = computed(() => showsOrderPayables(currentRole.value));
/** 基础应收费用对销售必填。 */
const receivablesRequired = computed(() => requiresOrderReceivable(currentRole.value));

const customerOptions = useCustomerOptions();

const routeOptions = ref<LookupOption[]>([]);
const routeLoading = ref(false);
const supplierOptions = ref<LookupOption[]>([]);
const supplierLoading = ref(false);
/**
 * 线路与供应商是两份独立的主数据，分别记提示再合并展示：
 * 共用一个字符串时，后加载成功的一路会把先失败的一路提示洗掉（用户只看到最后一条）。
 */
const lookupNotices = reactive({ routes: '', suppliers: '' });
/** 线路/供应商下拉各自的请求序号：重试或重复触发时，慢返回的旧响应不能覆盖新一轮的选项与提示。 */
let routeLookupSeq = 0;
let routeOptionSearchSeq = 0;
let routeOptionSearchTimer: null | ReturnType<typeof setTimeout> = null;
let supplierLookupSeq = 0;
const lookupFailed = computed(() =>
  [lookupNotices.routes, lookupNotices.suppliers].filter(Boolean).join('；'),
);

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
const aiResult = ref<null | OrderAiSuggestResponse>(null);
const aiCredits = ref<null | OrderAiCreditBalance>(null);
const aiInsufficient = ref<null | { remaining: number; required: number }>(null);
const aiCreditsLoadFailed = ref(false);

const aiNoticeKeys = computed<OrderAiNotice[]>(() => aiResult.value?.notices ?? []);
const aiHasNotConfigured = computed(() => aiNoticeKeys.value.includes('ai_not_configured'));
const aiPanelState = computed(() =>
  resolveAiPanelState({
    analyzing: aiAnalyzing.value,
    failed: aiFailed.value,
    insufficient: aiInsufficient.value,
    noticeNotConfigured: aiHasNotConfigured.value,
    hasResult: aiResult.value !== null,
  }),
);
const aiCanAfford = computed(() => hasEnoughAiCredits(aiCredits.value));
/** 余额不足时按钮仍可点：点了会展示「剩余 X，需要 Y」的引导，而不是静默禁用。 */
const aiCreditReceipt = computed(() => deductedSummary(aiResult.value?.credits ?? null));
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
  customerPhone: 'business-orders.createOrder.aiFieldPhone',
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

/** 这次是谁解析的：模型还是本地规则。两者结果看起来一样，必须说出来。 */
const aiEngineIsLlm = computed(() => aiResult.value?.engine === 'llm');
const aiEngineLabel = computed(() =>
  $t(engineLabelKey(aiResult.value?.engine ?? 'heuristic'), {
    model: aiResult.value?.model ?? '',
  }),
);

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

/** 三态图标：已识别绿勾、必填未识别红叹号、选填未识别灰横线，避免整片色块糊在一起。 */
function aiFieldIconClass(status: OrderAiFieldStatus): string {
  if (status === 'ok') return 'bi-check-circle-fill text-success';
  if (status === 'required') return 'bi-exclamation-circle-fill text-danger';
  return 'bi-dash-circle text-secondary';
}

function aiNoticeLabel(notice: OrderAiNotice): string {
  return $t(AI_NOTICE_LABEL_KEYS[notice]);
}

async function loadAiCredits() {
  if (!canWrite.value) return;
  aiCreditsLoadFailed.value = false;
  try {
    aiCredits.value = await authStore.api.call('getOrderAiCredits');
  } catch {
    // 余额读不到不阻断页面：解析时服务端仍会拦截余额不足。
    aiCreditsLoadFailed.value = true;
  }
}

async function analyze() {
  if (!canWrite.value || aiAnalyzing.value) return;
  aiFailed.value = '';
  // 提交前就在前端拦住余额不足，并给出「剩余 X，需要 Y」。
  if (!aiCanAfford.value && aiCredits.value) {
    aiInsufficient.value = {
      remaining: aiCredits.value.balance,
      required: aiCredits.value.costPerParse,
    };
    return;
  }
  aiInsufficient.value = null;
  aiAnalyzing.value = true;
  try {
    const result = await authStore.api.call('suggestOrderDraft', {
      body: { rawText: aiRawText.value },
    });
    aiResult.value = result;
    if (result.credits.balanceAfter !== null) {
      aiCredits.value = {
        balance: result.credits.balanceAfter,
        costPerParse: result.credits.cost || aiCredits.value?.costPerParse || 0,
      };
    }
  } catch (error) {
    aiResult.value = null;
    if (error instanceof ApiClientError && error.code === 'AI_CREDITS_INSUFFICIENT') {
      const detail = parseInsufficientDetail(error.details);
      aiInsufficient.value = detail ?? {
        remaining: aiCredits.value?.balance ?? 0,
        required: aiCredits.value?.costPerParse ?? 0,
      };
      void loadAiCredits();
    } else {
      aiFailed.value =
        error instanceof ApiClientError ? error.message : $t('business-orders.createOrder.aiFailed');
    }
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
  if (patch.routeName !== undefined) {
    form.routeKey = routeSnapshotValue(patch.routeName);
    form.routeName = patch.routeName;
  }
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
  // AI 路线匹配只给名称：以快照哨兵钉项，提交只带 routeName（routeId=null）。
  form.routeKey = routeSnapshotValue(routeName);
  form.routeName = routeName;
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
  routeKey: undefined as string | undefined,
  routeName: undefined as string | undefined,
});

/** 线路选择器绑定值：UUID(routeId) / snapshot:<name> / 自由文本；同步维护 routeName 快照。 */
watch(
  () => form.routeKey,
  (value) => {
    if (!value) {
      form.routeName = undefined;
      return;
    }
    if (isRouteSnapshotValue(value)) {
      form.routeName = routeNameFromSnapshotValue(value);
      return;
    }
    const hit = routeOptions.value.find((item) => item.value === value);
    if (hit) {
      form.routeName = hit.label;
    } else if (!isUuidValue(value)) {
      form.routeName = value;
    }
    if (!isUuidValue(value)) searchRouteOptions(value);
  },
);

/** 当前选中项（含快照/自由文本）始终保留在 AutoComplete 选项里，避免只显示 UUID。 */
const autoRouteOptions = computed<LookupOption[]>(() => {
  const key = form.routeKey;
  if (!key) return routeOptions.value;
  if (routeOptions.value.some((item) => item.value === key)) return routeOptions.value;
  const label =
    form.routeName ??
    (isRouteSnapshotValue(key) ? routeNameFromSnapshotValue(key) : key);
  return [{ label, value: key }, ...routeOptions.value];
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

const feeCategoryOptions = computed(() =>
  TOUR_FEE_CATEGORIES.map((item) => ({
    label: $t(feeCategoryLabelKeys[item]),
    value: item,
  })),
);

/** 目标站把订单阶段做成两张卡：卡面直接切换 form.orderType，不另造状态。 */
const orderTypeOptions = computed<{ hint: string; label: string; value: OrderType }[]>(() => [
  {
    hint: '客户已确认出团，按正常流程办理',
    label: $t('business-orders.createOrder.orderTypeActive'),
    value: 'active',
  },
  {
    hint: '客户暂未确认，可先收取定金',
    label: $t('business-orders.createOrder.orderTypeBooking'),
    value: 'booking',
  },
]);
interface RouteRecord {
  departureCity?: string;
  days?: number;
  id: string;
  name: string;
  region?: string;
  routeType?: string;
}

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 目标站展示字段：客户名称随所选客户联动；目的地/团号/预定日期为下单参考展示。
 *
 * createOrderRequestSchema（orders.ts:113-141）里没有 destination/bookingDate/tourCode，
 * 这几个字段不进提交体；它们留在页面上是因为目标站同位置有，且能减少录单时切窗口。
 */
const customerName = ref('');
const customerPhone = ref('');
const destination = ref(DEFAULT_DESTINATION);
const tourCode = ref(DEFAULT_TOUR_CODE);
const bookingDate = ref(todayIso());

/** 目标站「本地游」入口带 ?business_type=local_tour；契约无此字段，只做上下文提示。 */
const isLocalTour = computed(() => route.query.business_type === 'local_tour');
const localTourTypeParam = computed(() => String(route.query.business_type ?? ''));
function onCustomerChange(value: unknown) {
  const id = value as string | undefined;
  form.customerId = id;
  customerOptions.select(id);
  const hit = customerOptions.options.value.find((item) => item.value === id);
  if (hit) customerName.value = hit.label;
}

const maxLines = MAX_ORDER_LINES;

/* ── 地区筛选与选线路弹窗（真实线路主数据） ─────────────────────── */
const routeRecords = ref<RouteRecord[]>([]);
const regionFilter = ref<string | undefined>(undefined);
const regionOptions = computed(() => {
  const seen = new Set<string>();
  for (const item of routeRecords.value) {
    const region = (item.region ?? '').trim();
    if (region) seen.add(region);
  }
  return [...seen]
    .toSorted((left, right) => left.localeCompare(right, 'zh-CN'))
    .map((value) => ({ label: value, value }));
});

const routePickerOpen = ref(false);
const routeSearch = ref('');
const routePickerRows = computed(() => {
  const keyword = routeSearch.value.trim().toLowerCase();
  return routeRecords.value.filter((item) => {
    if (regionFilter.value && (item.region ?? '') !== regionFilter.value) return false;
    if (!keyword) return true;
    return (
      item.name.toLowerCase().includes(keyword) ||
      (item.routeType ?? '').toLowerCase().includes(keyword) ||
      (item.region ?? '').toLowerCase().includes(keyword)
    );
  });
});

function openRoutePicker() {
  routeSearch.value = '';
  routePickerOpen.value = true;
}

/** 选中线路：value 用 routeId，同时保留名称快照；地区顺带带出到目的地。 */
function pickRoute(record: RouteRecord) {
  if (!routeOptions.value.some((item) => item.value === record.id)) {
    routeOptions.value = [{ label: record.name, value: record.id }, ...routeOptions.value];
  }
  form.routeKey = record.id;
  form.routeName = record.name;
  if (record.region) destination.value = record.region;
  routePickerOpen.value = false;
}

/* ── 快捷加线路：POST /api/routes（routes.ts:1001，tourRouteResponseSchema） ── */
const quickRouteOpen = ref(false);
const quickRouteSaving = ref(false);
const quickRouteFailed = ref('');
const quickRouteDraft = reactive({
  departureCity: '',
  days: undefined as number | undefined,
  name: '',
  region: '',
  routeType: '',
});
const quickRouteErrors = reactive<Record<string, string>>({});

function openQuickRoute() {
  quickRouteDraft.name = '';
  quickRouteDraft.routeType = '';
  quickRouteDraft.region = regionFilter.value ?? '';
  quickRouteDraft.departureCity = '';
  quickRouteDraft.days = undefined;
  for (const key of Object.keys(quickRouteErrors)) delete quickRouteErrors[key];
  quickRouteFailed.value = '';
  quickRouteOpen.value = true;
}

function closeQuickRoute() {
  if (quickRouteSaving.value) return;
  quickRouteOpen.value = false;
}

async function submitQuickRoute() {
  if (quickRouteSaving.value || !canCreateRoute.value) return;
  for (const key of Object.keys(quickRouteErrors)) delete quickRouteErrors[key];
  quickRouteFailed.value = '';
  const name = quickRouteDraft.name.trim();
  const routeType = quickRouteDraft.routeType.trim();
  const region = quickRouteDraft.region.trim();
  const departureCity = quickRouteDraft.departureCity.trim();
  if (!name) quickRouteErrors.name = '线路名称必填';
  else if (name.length > 100) quickRouteErrors.name = '线路名称不超过 100 字';
  if (routeType.length > 30) quickRouteErrors.routeType = '线路类型不超过 30 字';
  if (region.length > 50) quickRouteErrors.region = '地区不超过 50 字';
  if (departureCity.length > 50) quickRouteErrors.departureCity = '出发城市不超过 50 字';
  if (quickRouteDraft.days !== undefined && quickRouteDraft.days !== null) {
    const days = Number(quickRouteDraft.days);
    if (!Number.isInteger(days) || days < 1 || days > 365)
      quickRouteErrors.days = '天数需为 1-365 的整数';
  }
  if (Object.keys(quickRouteErrors).length > 0) return;
  quickRouteSaving.value = true;
  try {
    const created = await authStore.api.call('createRoute', {
      body: {
        departureCity: departureCity || null,
        days: quickRouteDraft.days === undefined ? null : Number(quickRouteDraft.days),
        name,
        region: region || null,
        routeType: routeType || null,
      },
    });
    const record = created.route;
    routeRecords.value = [
      {
        departureCity: record.departureCity,
        days: record.days,
        id: record.id,
        name: record.name,
        region: record.region,
        routeType: record.routeType,
      },
      ...routeRecords.value,
    ];
    if (!routeOptions.value.some((item) => item.value === record.id)) {
      routeOptions.value = [{ label: record.name, value: record.id }, ...routeOptions.value];
    }
    form.routeKey = record.id;
    form.routeName = record.name;
    if (record.region) destination.value = record.region;
    quickRouteOpen.value = false;
    message.success(`已新建线路「${record.name}」并填入订单`);
  } catch (error) {
    quickRouteFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-orders.createOrder.quickCreateFailed');
  } finally {
    quickRouteSaving.value = false;
  }
}

/* ── 快捷加供应商：POST /api/suppliers（routes.ts:977，supplierResponseSchema） ── */
const quickSupplierOpen = ref(false);
const quickSupplierSaving = ref(false);
const quickSupplierFailed = ref('');
/** 打开弹窗的应付行 key；成功后把新供应商回填到这一行。 */
const quickSupplierTargetKey = ref<null | number>(null);
const quickSupplierDraft = reactive({
  contactName: '',
  name: '',
  phone: '',
  remark: '',
  settlement: 'per_trip' as 'monthly' | 'per_trip',
  type: '地接',
});
const quickSupplierErrors = reactive<Record<string, string>>({});
const settlementOptions = [
  { label: '非月结（按团结算）', value: 'per_trip' },
  { label: '月结', value: 'monthly' },
];

function openQuickSupplier(rowKeyValue: null | number = null) {
  quickSupplierTargetKey.value = rowKeyValue;
  quickSupplierDraft.name = '';
  quickSupplierDraft.type = '地接';
  quickSupplierDraft.contactName = '';
  quickSupplierDraft.phone = '';
  quickSupplierDraft.settlement = 'per_trip';
  quickSupplierDraft.remark = '';
  for (const key of Object.keys(quickSupplierErrors)) delete quickSupplierErrors[key];
  quickSupplierFailed.value = '';
  quickSupplierOpen.value = true;
}

function closeQuickSupplier() {
  if (quickSupplierSaving.value) return;
  quickSupplierOpen.value = false;
}

async function submitQuickSupplier() {
  if (quickSupplierSaving.value || !canCreateSupplier.value) return;
  for (const key of Object.keys(quickSupplierErrors)) delete quickSupplierErrors[key];
  quickSupplierFailed.value = '';
  const name = quickSupplierDraft.name.trim();
  const type = quickSupplierDraft.type.trim();
  const contactName = quickSupplierDraft.contactName.trim();
  const phone = quickSupplierDraft.phone.trim();
  if (!name) quickSupplierErrors.name = '供应商名称必填';
  else if (name.length > 100) quickSupplierErrors.name = '供应商名称不超过 100 字';
  if (!type) quickSupplierErrors.type = '资源类型必填';
  else if (type.length > 40) quickSupplierErrors.type = '资源类型不超过 40 字';
  if (contactName.length > 50) quickSupplierErrors.contactName = '联系人不超过 50 字';
  if (phone.length > 32) quickSupplierErrors.phone = '联系电话不超过 32 字';
  if (quickSupplierDraft.remark.length > 2000)
    quickSupplierErrors.remark = '备注不超过 2000 字';
  if (Object.keys(quickSupplierErrors).length > 0) return;
  quickSupplierSaving.value = true;
  try {
    const created = await authStore.api.call('createSupplier', {
      body: {
        contactName: contactName || null,
        name,
        phone: phone || null,
        remark: quickSupplierDraft.remark.trim() || null,
        settlement: quickSupplierDraft.settlement,
        type,
      },
    });
    const supplier = created.supplier;
    supplierOptions.value = [
      ...supplierOptions.value,
      { label: supplier.name, value: supplier.id },
    ].toSorted((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
    const target = payables.value.find((row) => row.key === quickSupplierTargetKey.value);
    if (target) target.supplierId = supplier.id;
    quickSupplierOpen.value = false;
    message.success(`已新建供应商「${supplier.name}」`);
  } catch (error) {
    quickSupplierFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-orders.createOrder.quickCreateFailed');
  } finally {
    quickSupplierSaving.value = false;
  }
}

/* ── 订单摘要：目标站口径（团款/其他/合计 与 成本/其他/合计） ──────────
 * 基础团款 = 未分类或标记为「团款」的应收行；其他应收 = 门票/车费/其他分类行。
 * 应付行没有分类控件，全部计成本应付；其他应付在有分类行时才非零。 */
function sumLines(
  rows: { amount: number | undefined; feeCategory: null | string }[],
  base: boolean,
) {
  let total = 0;
  for (const row of rows) {
    const isBase = row.feeCategory === null || row.feeCategory === 'total';
    if (isBase === base) total += row.amount ?? 0;
  }
  return total;
}

const baseReceivable = computed(() => sumLines(receivables.value, true));
const otherReceivable = computed(() => sumLines(receivables.value, false));
const basePayable = computed(() => sumLines(payables.value, true));
const otherPayable = computed(() => sumLines(payables.value, false));
/** 目标站没有应收时不显示 0.0%，而是占位破折号。 */
const marginText = computed(() =>
  measure.value.receivableTotal === 0 ? '—' : formatRatio(measure.value.grossMargin),
);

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

function payableHint(index: number): string {
  const row = payables.value[index];
  if (!row || !showPayables.value) return '';
  return isIncompletePayableRow(row) ? $t('business-orders.createOrder.payableIncompleteHint') : '';
}

function lookupFailureMessage(error_: unknown, partial: readonly unknown[]): string {
  if (partial.length > 0) {
    return $t('shell.common.lookupPartialFailed', { count: partial.length });
  }
  return error_ instanceof ApiClientError
    ? error_.message
    : $t('business-orders.createOrder.lookupFailed');
}

function retryLookups() {
  lookupNotices.routes = '';
  lookupNotices.suppliers = '';
  void loadRoutes();
  if (showPayables.value) void loadSuppliers();
}

/**
 * 线路与供应商互不依赖：这里并行发起两路（各自内部逐页串行），
 * 免得页面首屏把两份主数据的翻页时间叠在一起。任一路失败只影响自己那类下拉。
 */
function loadLookups() {
  void loadRoutes();
  if (showPayables.value) void loadSuppliers();
}

async function loadRoutes(keyword = '') {
  const seq = ++routeLookupSeq;
  routeLoading.value = true;
  // 先清上一轮的提示：新请求往返期间不残留旧提示，失败/截断分支再写入本轮结果。
  lookupNotices.routes = '';
  try {
    // 单页 100 是契约上限：线路超过一页时逐页拉全，否则后面的线路选不到。
    const result = await authStore.api.call('listRoutes', {
      body: {
        order: 'asc',
        page: 1,
        pageSize: 50,
        sort: 'name',
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
      },
    });
    if (seq !== routeLookupSeq) return;
    const items = result.items;
    // 订单只保存线路名快照，因此 label 与 value 都用名称，不引用线路 id。
    routeOptions.value = items.map((item) => ({ label: item.name, value: item.id }));
    routeRecords.value = items.map((item) => ({
      departureCity: item.departureCity,
      days: item.days,
      id: item.id,
      name: item.name,
      region: item.region,
      routeType: item.routeType,
    }));
  } catch (error_) {
    if (seq !== routeLookupSeq) return;
    const partial = partialItemsOf<{
      days: number;
      departureCity: null | string;
      id: string;
      name: string;
      region: null | string;
      routeType: null | string;
    }>(error_);
    if (partial.length > 0) {
      routeOptions.value = partial.map((item) => ({ label: item.name, value: item.id }));
      routeRecords.value = partial.map((item) => ({
        departureCity: item.departureCity ?? undefined,
        days: item.days,
        id: item.id,
        name: item.name,
        region: item.region ?? undefined,
        routeType: item.routeType ?? undefined,
      }));
    }
    lookupNotices.routes = $t('shell.common.lookupPartialFailed', {
      count: routeOptions.value.length,
    });
  } finally {
    if (seq === routeLookupSeq) routeLoading.value = false;
  }
}

/** 线路选择器远程搜索：防抖 300ms、pageSize 50、自增序号丢弃过期响应。 */
function searchRouteOptions(keyword: string) {
  if (routeOptionSearchTimer) clearTimeout(routeOptionSearchTimer);
  const seq = ++routeOptionSearchSeq;
  routeOptionSearchTimer = setTimeout(async () => {
    const cleaned = keyword.trim();
    routeLoading.value = true;
    try {
      const result = await authStore.api.call('listRoutes', {
        body: {
          order: 'asc',
          page: 1,
          pageSize: 50,
          sort: 'name',
          ...(cleaned ? { keyword: cleaned } : {}),
        },
      });
      if (seq !== routeOptionSearchSeq) return;
      const selected = routeOptions.value.find((item) => item.value === form.routeKey);
      const options = result.items.map((item) => ({ label: item.name, value: item.id }));
      if (selected && !options.some((item) => item.value === selected.value)) {
        options.unshift(selected);
      }
      routeOptions.value = options;
      lookupNotices.routes = '';
    } catch {
      if (seq !== routeOptionSearchSeq) return;
      lookupNotices.routes = $t('shell.common.lookupPartialFailed', {
        count: routeOptions.value.length,
      });
    } finally {
      if (seq === routeOptionSearchSeq) routeLoading.value = false;
    }
  }, 300);
}

async function loadSuppliers() {
  const seq = ++supplierLookupSeq;
  supplierLoading.value = true;
  lookupNotices.suppliers = '';
  try {
    // 供应商可能远超一页 100 家：逐页拉全，配合 Select 的 option-filter-prop="label"
    // 做本地中文名过滤，第 101 家也能选到。
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listSuppliers', {
        body: { order: 'asc', page, pageSize, sort: 'name' },
      }),
    );
    if (seq !== supplierLookupSeq) return;
    supplierOptions.value = result.items.map((item) => ({ label: item.name, value: item.id }));
    if (result.truncated) {
      lookupNotices.suppliers = $t(
        lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
        { count: result.items.length },
      );
    }
  } catch (error_) {
    if (seq !== supplierLookupSeq) return;
    const partial = partialItemsOf<{ id: string; name: string }>(error_);
    if (partial.length > 0) {
      supplierOptions.value = partial.map((item) => ({ label: item.name, value: item.id }));
    }
    lookupNotices.suppliers = lookupFailureMessage(error_, partial);
  } finally {
    if (seq === supplierLookupSeq) supplierLoading.value = false;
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
  if (!hasRequiredReceivable(receivables.value, currentRole.value)) {
    fieldErrors.receivables = $t('business-orders.createOrder.receivableRequired');
  }
  // 基础应付成本不阻塞提交：销售端整体不展示也不校验；
  // 计调/管理员/operator 留空或行内未选供应商都放行，未填完整的行由 buildBody 忽略。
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
    payables: submittablePayableRows(payables.value, currentRole.value).map((row) => ({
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
    routeId: isUuidValue(form.routeKey) ? form.routeKey : null,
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

/* ── 合同附件：选文件先存在内存，订单建好拿到 id 再走三步上传 ────────
 * 附件实体必须有 entityId，而下单前订单还不存在，所以上传只能排在 createOrder 之后。 */
const contractFiles = ref<File[]>([]);

/** antd Upload 的 beforeUpload：返回 false 拦下组件自己的上传，文件留在本地等下单。 */
function onContractPick(file: File): boolean {
  const rejection = contractFileRejection(file);
  if (rejection === 'too_large') {
    message.warning($t('business-orders.createOrder.contractTooLarge'));
    return false;
  }
  if (rejection === 'unsupported') {
    message.warning($t('business-orders.createOrder.contractTypeRejected'));
    return false;
  }
  contractFiles.value = [...contractFiles.value, file];
  return false;
}

function removeContractFile(index: number) {
  contractFiles.value = contractFiles.value.filter((_, position) => position !== index);
}

/** 逐张上传并返回成功数量；单张失败不影响订单本身，也不会中断后面的文件。 */
async function uploadContractFiles(orderId: string): Promise<number> {
  let uploaded = 0;
  for (const file of contractFiles.value) {
    const contentType = contractContentType(file);
    if (contentType === null) continue;
    try {
      const created = await authStore.api.call('createTenantAttachment', {
        body: {
          entityType: 'order_contract',
          entityId: orderId,
          fileName: file.name,
          contentType,
          byteSize: file.size,
        },
      });
      const response = await uploadToSignedUrl(created, file);
      if (!response.ok) throw new Error('contract upload rejected');
      await authStore.api.call('completeTenantAttachment', {
        params: { attachmentId: created.attachmentId },
        body: { attachmentId: created.attachmentId },
      });
      uploaded += 1;
    } catch {
      // 记在 console 里便于排障；界面上只报「几张成功几张失败」，不把技术错误抛给用户。
      console.warn('[order-contract] upload failed', file.name);
    }
  }
  return uploaded;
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
    const created = await authStore.api.call('createOrder', { body });
    const orderId = created.order.id;
    const requested = contractFiles.value.length;
    const uploaded = requested > 0 ? await uploadContractFiles(orderId) : 0;
    message.success($t('business-orders.createOrder.created'));
    if (requested > 0) {
      if (uploaded === requested) {
        message.success($t('business-orders.createOrder.contractUploaded', { count: uploaded }));
      } else {
        message.warning(
          $t('business-orders.createOrder.contractUploadPartial', {
            failed: requested - uploaded,
            total: requested,
          }),
        );
      }
    }
    await router.push(uploaded > 0 ? `/orders?open=${orderId}` : '/orders');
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
  // 复位口径集中在 order-form-reset.ts：form 与页面级 ref（团号/目的地/预定日期）一起回去，
  // 少了页面级那几个，用户改过团号再点清空重填就会看到旧团号还留在框里。
  const snapshot = createOrderResetSnapshot(todayIso());
  Object.assign(form, snapshot.form);
  destination.value = snapshot.page.destination;
  tourCode.value = snapshot.page.tourCode;
  bookingDate.value = snapshot.page.bookingDate;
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
  loadLookups();
  void loadAiCredits();
});
</script>
<template>
  <div class="target-page orders-create-page">
    <div class="ov-page-title mb-3">
      <span class="ov-page-title-icon"><i class="bi bi-plus-circle"></i></span>
      <div class="min-w-0">
        <h5>新建订单</h5>
        <p>填写客户信息、线路和价格后提交</p>
      </div>
      <div class="ms-auto d-flex gap-2">
        <Button :disabled="submitting" @click="back">取消</Button>
        <Button :disabled="submitting" type="primary" data-testid="order-submit" @click="submit">
          <i class="bi bi-check2 me-1"></i>创建订单
        </Button>
      </div>
    </div>

    <div class="orders-create-semantic" aria-hidden="true">
      <span>客户与人数</span>
      <span>金额摘要</span>
    </div>

    <Alert
      v-if="isLocalTour"
      class="mb-3"
      data-testid="local-tour-banner"
      show-icon
      type="info"
      :message="`当前入口业务类型为「本地游」（business_type=${localTourTypeParam}）：订单仍按订单类型、客户、线路与费用提交。`"
    />
    <Alert
      v-if="!canWrite"
      class="mb-3"
      show-icon
      type="warning"
      :message="$t('business-orders.createOrder.submitBlockedNoPermission')"
    />
    <Alert
      v-if="submitFailed"
      class="mb-3"
      role="alert"
      show-icon
      type="error"
      :message="submitFailed"
    />
    <Alert v-if="lookupFailed" class="mb-3" show-icon type="warning" :message="lookupFailed">
      <template #action>
        <Button size="small" type="link" @click="retryLookups">
          {{ $t('shell.common.retry') }}
        </Button>
      </template>
    </Alert>

    <div class="row g-3">
      <div class="col-lg-8">
        <div class="card oms-card oms-filter-card mb-3">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"><i class="bi bi-diagram-3 me-1 c-blue"></i>订单阶段</span>
            <p class="text-muted small mb-0 mt-1">根据客户是否确认出团，选择对应的订单类型。</p>
          </div>
          <div class="card-body py-3 px-3">
            <div class="ot-card-grid" role="radiogroup" aria-label="订单阶段">
              <button
                v-for="option in orderTypeOptions"
                :key="option.value"
                :aria-checked="form.orderType === option.value"
                class="ot-card"
                :class="{ active: form.orderType === option.value }"
                :data-testid="`ot-card-${option.value}`"
                role="radio"
                type="button"
                @click="form.orderType = option.value"
              >
                <span class="ot-card-title">
                  <i
                    class="bi"
                    :class="option.value === 'active' ? 'bi-check-circle c-success' : 'bi-hourglass-split c-amber'"
                  ></i>
                  {{ option.label }}
                </span>
                <span class="ot-card-desc">{{ option.hint }}</span>
              </button>
            </div>
            <span v-if="fieldErrors.personCount" class="text-xs text-red-600">{{
              fieldErrors.personCount
            }}</span>
          </div>
        </div>

        <div class="card oms-card oms-filter-card mb-3">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"><i class="bi bi-person me-1 c-blue"></i>客户与联系人</span>
          </div>
          <div class="card-body py-3 px-3">
            <Form layout="vertical" :model="form">
              <FormItem :label="$t('business-orders.createOrder.fieldCustomer')" required>
                <Select
                  v-model:value="form.customerId"
                  :filter-option="false"
                  :loading="customerOptions.loading.value"
                  :not-found-content="$t('business-orders.createOrder.customerSearchEmpty')"
                  :options="customerOptions.options.value"
                  :placeholder="$t('business-orders.createOrder.customerPlaceholder')"
                  show-search
                  @change="onCustomerChange"
                  @search="customerOptions.search"
                />
                <div class="d-flex align-items-center gap-2 mt-1">
                  <Button
                    :disabled="!canCreateCustomer"
                    data-testid="quick-customer-button"
                    size="small"
                    type="link"
                    @click="openQuickCustomer"
                  >
                    <i class="bi bi-plus-circle me-1"></i>快捷加客户
                  </Button>
                </div>
                <span v-if="fieldErrors.customerId" class="text-xs text-red-600">{{
                  fieldErrors.customerId
                }}</span>
              </FormItem>
              <div class="row g-3">
                <div class="col-md-6">
                  <FormItem label="客户名称"
                    >
<Input v-model:value="customerName" placeholder="选择客户后自动带出"
                  />
</FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem label="联系电话"
                    >
<Input v-model:value="customerPhone" placeholder="客户联系电话"
                  />
</FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem :label="$t('business-orders.createOrder.fieldAdultCount')" required
                    >
<InputNumber
                      v-model:value="form.adultCount"
                      class="w-full"
                      :max="MAX_PERSON_COUNT"
                      :min="0"
                      :precision="0"
                  />
</FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem :label="$t('business-orders.createOrder.fieldChildCount')" required
                    >
<InputNumber
                      v-model:value="form.childCount"
                      class="w-full"
                      :max="MAX_PERSON_COUNT"
                      :min="0"
                      :precision="0"
                  />
</FormItem>
                </div>
              </div>
            </Form>
          </div>
        </div>

        <div class="card oms-card oms-filter-card mb-3">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"><i class="bi bi-signpost me-1 c-green"></i>线路与团期</span>
          </div>
          <div class="card-body py-3 px-3">
            <Form layout="vertical" :model="form">
              <div class="row g-3">
                <div class="col-md-6">
                  <FormItem label="地区">
                    <Select
                      v-model:value="regionFilter"
                      allow-clear
                      class="w-full"
                      data-testid="create-region-select"
                      not-found-content="线路主数据暂无地区"
                      :options="regionOptions"
                      :placeholder="regionOptions.length === 0 ? '暂无地区可选' : '全部地区'"
                      show-search
                    />
                    <span class="text-xs text-muted">按地区过滤可选线路；订单只存线路名称快照</span>
                  </FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem label="目的地">
                    <Input v-model:value="destination" placeholder="不限" />
                  </FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem :label="$t('business-orders.createOrder.fieldRouteName')">
                    <div class="d-flex align-items-start gap-2">
                      <AutoComplete
                        v-model:value="form.routeKey"
                        class="flex-1"
                        :filter-option="false"
                        :options="autoRouteOptions"
                        @search="searchRouteOptions"
                        :placeholder="regionFilter ? `请选择线路（${regionFilter}）` : '请选择线路'"
                      />
                      <Button data-testid="pick-route-button" @click="openRoutePicker">
                        <i class="bi bi-list-ul me-1"></i>选线路
                      </Button>
                    </div>
                    <Button
                      :disabled="!canCreateRoute"
                      class="px-0"
                      data-testid="quick-route-button"
                      size="small"
                      type="link"
                      @click="openQuickRoute"
                    >
                      <i class="bi bi-plus-circle me-1"></i>快捷加线路
                    </Button>
                  </FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem label="团号">
                    <Input v-model:value="tourCode" placeholder="YN-0501" />
                  </FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem label="预定日期">
                    <DatePicker
                      v-model:value="bookingDate"
                      class="w-full"
                      :placeholder="$t('business-orders.createOrder.datePlaceholder')"
                      value-format="YYYY-MM-DD"
                    />
                    <span class="text-xs text-muted">展示字段：createOrderRequest 无 bookingDate</span>
                  </FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem :label="$t('business-orders.createOrder.fieldDepartureDate')"
                    >
<DatePicker
                      v-model:value="form.departureDate"
                      class="w-full"
                      :placeholder="$t('business-orders.createOrder.datePlaceholder')"
                      value-format="YYYY-MM-DD"
                  />
</FormItem>
                </div>
                <div class="col-md-6">
                  <FormItem :label="$t('business-orders.createOrder.fieldReturnDate')"
                    >
<DatePicker
                      v-model:value="form.returnDate"
                      class="w-full"
                      :placeholder="$t('business-orders.createOrder.datePlaceholder')"
                      value-format="YYYY-MM-DD"
                    /><span v-if="fieldErrors.returnDate" class="text-xs text-red-600">{{
                      fieldErrors.returnDate
                    }}</span>
</FormItem
                  >
                </div>
              </div>
              <FormItem label="产品详情及备注">
                <Textarea
                  v-model:value="form.remark"
                  :maxlength="2000"
                  placeholder="行程亮点、酒店安排、交通方式..."
                  :rows="3"
                />
                <span v-if="fieldErrors.remark" class="text-xs text-red-600">{{
                  fieldErrors.remark
                }}</span>
                <span v-if="fieldErrors.routeName" class="text-xs text-red-600">{{
                  fieldErrors.routeName
                }}</span>
              </FormItem>
            </Form>
          </div>
        </div>

        <div class="card oms-card oms-filter-card mb-3">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"
              ><i class="bi bi-cash-coin me-1 c-green"></i>基础应收费用<span
                v-if="receivablesRequired"
                class="text-danger small ms-1"
                data-testid="receivable-required-mark"
                >{{ $t('business-orders.createOrder.requiredMark') }}</span
              ></span
            >
          </div>
          <div class="card-body py-3 px-3">
            <Empty
              v-if="receivables.length === 0"
              class="py-4"
              :description="$t('business-orders.createOrder.emptyReceivable')"
            />
            <div
              v-for="(row, index) in receivables"
              :key="row.key"
              class="mb-2 d-flex flex-wrap align-items-start gap-2"
            >
              <Input
                v-model:value="row.name"
                class="flex-1"
                :maxlength="100"
                :placeholder="$t('business-orders.createOrder.lineNamePlaceholder')"
              />
              <Select
                class="oms-fee-select w-32"
                :options="feeCategoryOptions"
                :placeholder="$t('business-orders.createOrder.feeCategoryUnclassified')"
                :value="row.feeCategory ?? undefined"
                allow-clear
                @update:value="onFeeCategoryChange(row, $event)"
              />
              <InputNumber
                v-model:value="row.amount"
                class="oms-amount-input"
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
{{
                  $t('business-orders.createOrder.removeLine')
                }}
</Button>
</Popconfirm
              >
              <span v-if="receivableError(index)" class="w-full text-xs text-red-600">{{
                receivableError(index)
              }}</span>
            </div>
            <Button
              class="mt-2"
              :disabled="receivables.length >= maxLines"
              size="small"
              type="dashed"
              @click="appendReceivable"
              >
<i class="bi bi-plus me-1"></i
              >{{ $t('business-orders.createOrder.addReceivable') }}
</Button
            >
            <span
              v-if="fieldErrors.receivables"
              class="d-block mt-2 text-xs text-red-600"
              data-testid="receivable-required-error"
              >{{ fieldErrors.receivables }}</span
            >
          </div>
        </div>

        <div v-if="showPayables" class="card oms-card oms-filter-card mb-3" data-testid="payable-section">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"
              ><i class="bi bi-wallet2 me-1 c-amber"></i>基础应付成本<span
                class="text-muted small ms-1"
                >（{{ $t('business-orders.createOrder.payableSectionHint') }}）</span
              ></span
            >
          </div>
          <div class="card-body py-3 px-3">
            <Empty
              v-if="payables.length === 0"
              class="py-4"
              :description="$t('business-orders.createOrder.emptyPayable')"
            />
            <div
              v-for="(row, index) in payables"
              :key="row.key"
              class="mb-2 d-flex flex-wrap align-items-start gap-2"
            >
              <Select
                v-model:value="row.supplierId"
                class="oms-supplier-select w-44"
                :loading="supplierLoading"
                :options="supplierOptions"
                option-filter-prop="label"
                :placeholder="$t('business-orders.createOrder.lineSupplierPlaceholder')"
                show-search
              />
              <Input
                v-model:value="row.name"
                class="flex-1"
                :maxlength="100"
                :placeholder="$t('business-orders.createOrder.lineNamePlaceholder')"
              />
              <InputNumber
                v-model:value="row.amount"
                class="oms-amount-input"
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
{{
                  $t('business-orders.createOrder.removeLine')
                }}
</Button>
</Popconfirm
              >
              <span
                v-if="payableHint(index)"
                class="w-full text-xs text-amber-600"
                data-testid="payable-incomplete-hint"
                >{{ payableHint(index) }}</span
              >
            </div>
            <Button
              class="mt-2"
              :disabled="payables.length >= maxLines"
              size="small"
              type="dashed"
              @click="appendPayable"
              >
<i class="bi bi-plus me-1"></i
              >{{ $t('business-orders.createOrder.addPayable') }}
</Button
            >
            <Button
              :disabled="!canCreateSupplier"
              class="mt-2 ms-2"
              data-testid="quick-supplier-button"
              size="small"
              type="link"
              @click="openQuickSupplier()"
            >
              <i class="bi bi-plus-circle me-1"></i>快捷加供应商
            </Button>
          </div>
        </div>

        <div class="card oms-card oms-filter-card mb-3" data-testid="contract-attachment-card">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"
              ><i class="bi bi-paperclip me-1 c-blue"></i
              >{{ $t('business-orders.createOrder.contractTitle') }}</span
            >
            <p class="text-muted small mb-0 mt-1">
              {{ $t('business-orders.createOrder.contractHint') }}
            </p>
          </div>
          <div class="card-body py-3 px-3">
            <Upload
              :accept="CONTRACT_ACCEPT"
              :before-upload="onContractPick"
              :disabled="!canWrite || submitting"
              :multiple="true"
              :show-upload-list="false"
            >
              <Button data-testid="contract-pick">
                <i class="bi bi-upload me-1"></i
                >{{ $t('business-orders.createOrder.contractPick') }}
              </Button>
            </Upload>
            <ul
              v-if="contractFiles.length > 0"
              class="list-unstyled mt-2 mb-0"
              data-testid="contract-file-list"
            >
              <li
                v-for="(file, index) in contractFiles"
                :key="`${file.name}-${index}`"
                class="contract-file-row"
              >
                <i class="bi bi-file-earmark-text"></i>
                <span class="contract-file-name">{{ file.name }}</span>
                <span class="contract-file-size">{{ formatFileSize(file.size) }}</span>
                <button
                  class="btn btn-link btn-sm p-0"
                  type="button"
                  :aria-label="$t('business-orders.createOrder.contractRemove')"
                  @click="removeContractFile(index)"
                >
                  <i class="bi bi-x-lg"></i>
                </button>
              </li>
            </ul>
            <p v-else class="text-muted small mb-0 mt-2" data-testid="contract-file-empty">
              {{ $t('business-orders.createOrder.contractEmpty') }}
            </p>
            <p class="text-muted small mb-0 mt-1">
              {{ $t('business-orders.createOrder.contractPendingNote') }}
            </p>
          </div>
        </div>

        <div class="d-flex flex-wrap gap-2 mb-3">
          <Button
            :disabled="submitting"
            type="primary"
            data-testid="order-submit-bottom"
            @click="submit"
            >
{{
              submitting
                ? $t('business-orders.createOrder.submitting')
                : $t('business-orders.createOrder.submit')
            }}
</Button
          >
          <Button :disabled="submitting" @click="back">
{{
            $t('business-orders.createOrder.backToList')
          }}
</Button>
          <Popconfirm
            :cancel-text="$t('business-orders.common.cancel')"
            :ok-text="$t('business-orders.createOrder.resetForm')"
            :title="$t('business-orders.createOrder.resetConfirm')"
            @confirm="resetForm"
            >
<Button :disabled="submitting" type="text">
{{
              $t('business-orders.createOrder.resetForm')
            }}
</Button>
</Popconfirm
          >
        </div>
      </div>

      <div class="col-lg-4">
        <div class="card oms-card mb-3 ai-card">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"
              ><i class="bi bi-stars me-1 c-blue"></i>AI 智能填写</span
            >
          </div>
          <div class="card-body py-3 px-3">
            <Textarea
              v-model:value="aiRawText"
              :disabled="!canWrite || aiAnalyzing"
              :placeholder="$t('business-orders.createOrder.aiPlaceholder')"
              :rows="5"
              data-testid="ai-raw-text"
              show-count
            />
            <div
              v-if="canWrite && aiCredits"
              class="ai-credit-line mt-2 d-flex justify-content-between align-items-center gap-2"
              :class="{ 'is-low': !aiCanAfford }"
              data-testid="ai-credit-balance"
            >
              <span>{{
                $t('business-orders.createOrder.aiCreditBalance', {
                  balance: aiCredits.balance,
                })
              }}</span>
              <span>{{
                $t('business-orders.createOrder.aiCreditCost', {
                  cost: aiCredits.costPerParse,
                })
              }}</span>
            </div>
            <div
              v-else-if="canWrite && aiCreditsLoadFailed"
              class="mt-2 small text-muted"
              data-testid="ai-credit-unavailable"
            >
              {{ $t('business-orders.createOrder.aiCreditLoadFailed') }}
            </div>
            <Button
              :disabled="!canWrite || aiAnalyzing || aiRawText.trim() === ''"
              :loading="aiAnalyzing"
              class="mt-2 w-100 ai-analyze"
              data-testid="ai-analyze"
              type="primary"
              @click="analyze"
            >
              <i class="bi bi-magic me-1"></i
              >{{
                aiAnalyzing
                  ? $t('business-orders.createOrder.aiAnalyzing')
                  : $t('business-orders.createOrder.aiAnalyze')
              }}
            </Button>
            <div
              v-if="aiPanelState === 'analyzing'"
              class="ai-status ai-status-processing mt-3"
              data-testid="ai-analyzing"
              role="status"
              aria-live="polite"
            >
              <span class="ai-spinner" aria-hidden="true"></span>
              <span>{{ $t('business-orders.createOrder.aiAnalyzingHint') }}</span>
            </div>
            <Alert
              v-if="aiInsufficient"
              class="mt-3"
              data-testid="ai-insufficient"
              role="alert"
              show-icon
              type="warning"
              :message="
                $t('business-orders.createOrder.aiInsufficient', {
                  remaining: aiInsufficient.remaining,
                  required: aiInsufficient.required,
                })
              "
            />
            <div v-if="aiPanelState === 'failure'" class="mt-3">
              <Alert
                data-testid="ai-failed"
                role="alert"
                show-icon
                type="error"
                :message="aiFailed"
              />
              <Button
                class="mt-2"
                data-testid="ai-retry"
                size="small"
                @click="analyze"
              >
                {{ $t('business-orders.createOrder.aiRetry') }}
              </Button>
            </div>
            <template v-if="aiResult && aiPanelState !== 'analyzing'">
              <Alert
                v-if="aiHasNotConfigured"
                class="mt-3"
                data-testid="ai-not-configured"
                show-icon
                type="warning"
                :message="$t('business-orders.createOrder.aiNotConfigured')"
              />
              <div class="mt-3 d-flex align-items-center gap-2" data-testid="ai-engine">
                <span
                  class="ai-status-chip"
                  :class="aiEngineIsLlm ? 'is-success' : 'is-neutral'"
                  >{{ aiEngineLabel }}</span
                >
                <button
                  v-if="!aiEngineIsLlm"
                  class="btn btn-link btn-sm p-0"
                  data-testid="ai-engine-configure"
                  type="button"
                  @click="router.push('/settings/order')"
                >
                  {{ $t('business-orders.createOrder.aiEngineConfigure') }}
                </button>
              </div>
              <div
                v-if="aiCreditReceipt"
                class="mt-2 small ai-credit-receipt"
                data-testid="ai-credit-receipt"
              >
                {{
                  aiCreditReceipt.balanceAfter === null
                    ? $t('business-orders.createOrder.aiCreditReceiptOnly', {
                        deducted: aiCreditReceipt.deducted,
                      })
                    : $t('business-orders.createOrder.aiCreditReceipt', {
                        deducted: aiCreditReceipt.deducted,
                        balance: aiCreditReceipt.balanceAfter,
                      })
                }}
              </div>
              <div class="mt-2 small text-muted">
                {{ $t('business-orders.createOrder.aiRecognizedCount', { count: aiRecognized }) }}
              </div>
              <ul class="ai-field-grid mt-2 mb-0">
                <li
                  v-for="field in aiFields"
                  :key="field.key"
                  class="ai-field-row"
                  :data-testid="`ai-field-${field.key}`"
                >
                  <i class="bi" :class="aiFieldIconClass(field.status)" aria-hidden="true"></i>
                  <span class="ai-field-name">{{ aiFieldLabel(field.key) }}</span>
                  <span class="ai-field-state" :class="`is-${field.status}`">{{
                    aiFieldStatusLabel(field.status)
                  }}</span>
                </li>
              </ul>
              <AlertBox
                v-for="notice in aiNoticeKeys.filter((item) => item !== 'ai_not_configured')"
                :key="notice"
                class="mt-2"
                show-icon
                :type="isWarningNotice(notice) ? 'warning' : 'info'"
                :message="aiNoticeLabel(notice)"
              />
              <Alert
                v-if="aiRecognized === 0"
                class="mt-2"
                data-testid="ai-empty"
                show-icon
                type="info"
                :message="$t('business-orders.createOrder.aiNothingRecognized')"
              />
              <p
                v-if="aiMissing.length > 0"
                class="mt-2 text-xs text-red-600"
                data-testid="ai-missing"
              >
                {{
                  $t('business-orders.createOrder.aiMissingRequired', {
                    fields: aiMissing.map(aiFieldLabel).join('、'),
                  })
                }}
              </p>
              <p
                v-if="aiOverwrites.length > 0"
                class="mt-1 text-xs text-orange-600"
                data-testid="ai-overwrite"
              >
                {{
                  $t('business-orders.createOrder.aiOverwriteWarning', {
                    fields: aiOverwrites.map(aiPatchFieldLabel).join('、'),
                  })
                }}
              </p>
              <div
                v-if="aiCustomerOptions.length > 0"
                class="mt-2 border rounded p-2"
                data-testid="ai-customer-matches"
              >
                <p class="mb-1 small fw-semibold">
                  {{ $t('business-orders.createOrder.aiCustomerMatches') }}
                </p>
                <div
                  v-for="item in aiResult.customerMatches"
                  :key="item.id"
                  class="d-flex align-items-center justify-content-between gap-2 py-1 small"
                >
                  <span>{{ item.name }}（{{ item.phoneMasked }}）</span
                  ><Button size="small" type="link" @click="useCustomerMatch(item.id, item.name)">
{{
                    $t('business-orders.createOrder.aiUseCustomer')
                  }}
</Button>
                </div>
              </div>
              <div
                v-if="aiRouteOptions.length > 0"
                class="mt-2 border rounded p-2"
                data-testid="ai-route-matches"
              >
                <p class="mb-1 small fw-semibold">
                  {{ $t('business-orders.createOrder.aiRouteMatches') }}
                </p>
                <div
                  v-for="item in aiRouteOptions"
                  :key="item.value"
                  class="d-flex align-items-center justify-content-between gap-2 py-1 small"
                >
                  <span>{{ item.label }}</span
                  ><Button size="small" type="link" @click="useRouteMatch(item.value)">
{{
                    $t('business-orders.createOrder.aiUseRoute')
                  }}
</Button>
                </div>
              </div>
              <div class="mt-2">
                <Button
                  :disabled="!canWrite"
                  data-testid="ai-apply"
                  type="primary"
                  @click="applySuggestion"
                  >
{{ $t('business-orders.createOrder.aiApply') }}
</Button
                >
              </div>
            </template>
          </div>
        </div>

        <div class="card oms-card mb-3 summary-card">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md c-text"
              ><i class="bi bi-clipboard-data me-1 c-blue"></i>订单摘要</span
            >
          </div>
          <div class="card-body py-3 px-3">
            <div class="oms-summary-block receivable">
              <div class="d-flex justify-content-between small">
                <span>基础团款</span><span>{{ formatMoney(baseReceivable) }}</span>
              </div>
              <div class="d-flex justify-content-between small">
                <span>其他应收</span><span>{{ formatMoney(otherReceivable) }}</span>
              </div>
              <div class="d-flex justify-content-between fw-semibold c-success">
                <span>应收合计</span><span>{{ formatMoney(measure.receivableTotal) }}</span>
              </div>
            </div>
            <div v-if="showPayables" class="oms-summary-block payable">
              <div class="d-flex justify-content-between small">
                <span>成本应付</span><span>{{ formatMoney(basePayable) }}</span>
              </div>
              <div class="d-flex justify-content-between small">
                <span>其他应付</span><span>{{ formatMoney(otherPayable) }}</span>
              </div>
              <div class="d-flex justify-content-between fw-semibold c-danger">
                <span>应付合计</span><span>{{ formatMoney(measure.payableTotal) }}</span>
              </div>
            </div>
            <dl class="oms-summary-dl mb-0">
              <div v-if="showPayables" class="d-flex justify-content-between">
                <dt>预计利润</dt>
                <dd :class="measure.profit < 0 ? 'c-danger' : 'c-success'">
                  {{ formatMoney(measure.profit) }}
                </dd>
              </div>
              <div v-if="showPayables" class="d-flex justify-content-between">
                <dt>利润率</dt>
                <dd>{{ marginText }}</dd>
              </div>
              <div class="d-flex justify-content-between">
                <dt>出行人数</dt>
                <dd>{{ measure.personCount }}</dd>
              </div>
              <div class="d-flex justify-content-between">
                <dt>客单价</dt>
                <dd>{{ formatMoney(measure.averageOrderValue) }}</dd>
              </div>
            </dl>
            <p class="mt-3 small text-muted mb-0">保存后可申请收付款</p>
          </div>
        </div>
      </div>
    </div>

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
      <p class="mb-3 small text-muted">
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
          <span v-if="quickCustomerErrors.name" class="text-xs text-red-600">{{
            quickCustomerErrors.name
          }}</span>
        </FormItem>
        <FormItem :label="$t('business-orders.createOrder.quickCreatePhone')">
          <Input
            v-model:value="quickCustomerDraft.phone"
            data-testid="quick-customer-phone"
            :maxlength="32"
            :placeholder="$t('business-orders.createOrder.quickCreatePhonePlaceholder')"
          />
          <span v-if="quickCustomerErrors.phone" class="text-xs text-red-600">{{
            quickCustomerErrors.phone
          }}</span>
        </FormItem>
        <FormItem :label="$t('business-orders.createOrder.quickCreateEmail')">
          <Input
            v-model:value="quickCustomerDraft.email"
            data-testid="quick-customer-email"
            :placeholder="$t('business-orders.createOrder.quickCreateEmailPlaceholder')"
          />
          <span v-if="quickCustomerErrors.email" class="text-xs text-red-600">{{
            quickCustomerErrors.email
          }}</span>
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
          <span v-if="quickCustomerErrors.remark" class="text-xs text-red-600">{{
            quickCustomerErrors.remark
          }}</span>
        </FormItem>
      </Form>
    </Modal>

    <Modal
      :footer="null"
      :open="routePickerOpen"
      data-testid="route-picker-modal"
      title="选择线路"
      width="640px"
      @cancel="routePickerOpen = false"
    >
      <div class="d-flex gap-2 mb-2">
        <Input v-model:value="routeSearch" allow-clear placeholder="搜索线路名称 / 类型 / 地区" />
        <Select
          v-model:value="regionFilter"
          allow-clear
          class="w-40"
          :options="regionOptions"
          placeholder="全部地区"
        />
      </div>
      <p class="small text-muted mb-2">
        共 {{ routePickerRows.length }} 条线路；选中后只把名称写进订单，后续线路改名不影响历史订单
      </p>
      <Empty v-if="routePickerRows.length === 0" description="没有符合条件的线路" />
      <div v-else class="route-picker-list">
        <button
          v-for="row in routePickerRows"
          :key="row.id"
          class="route-picker-row"
          type="button"
          @click="pickRoute(row)"
        >
          <span class="route-picker-name">{{ row.name }}</span>
          <span class="route-picker-meta">
            {{
              [row.region, row.routeType, row.days ? `${row.days} 天` : '']
                .filter(Boolean)
                .join(' · ') || '未填地区 / 类型'
            }}
          </span>
        </button>
      </div>
    </Modal>

    <Modal
      :confirm-loading="quickRouteSaving"
      :open="quickRouteOpen"
      data-testid="quick-route-modal"
      ok-text="新建并选用"
      title="快捷加线路"
      @cancel="closeQuickRoute"
      @ok="submitQuickRoute"
    >
      <Alert
        v-if="quickRouteFailed"
        class="mb-3"
        role="alert"
        type="warning"
        :message="quickRouteFailed"
      />
      <Form layout="vertical">
        <FormItem label="线路名称" required>
          <Input
            v-model:value="quickRouteDraft.name"
            data-testid="quick-route-name"
            :maxlength="100"
            placeholder="例如：昆明大理丽江 6 日"
          />
          <span v-if="quickRouteErrors.name" class="text-xs text-red-600">{{
            quickRouteErrors.name
          }}</span>
        </FormItem>
        <div class="row g-3">
          <div class="col-md-6">
            <FormItem label="线路类型">
              <Input
                v-model:value="quickRouteDraft.routeType"
                :maxlength="30"
                placeholder="例如：跟团游"
              />
              <span v-if="quickRouteErrors.routeType" class="text-xs text-red-600">{{
                quickRouteErrors.routeType
              }}</span>
            </FormItem>
          </div>
          <div class="col-md-6">
            <FormItem label="地区">
              <Input
                v-model:value="quickRouteDraft.region"
                :maxlength="50"
                placeholder="例如：云南"
              />
              <span v-if="quickRouteErrors.region" class="text-xs text-red-600">{{
                quickRouteErrors.region
              }}</span>
            </FormItem>
          </div>
          <div class="col-md-6">
            <FormItem label="出发城市">
              <Input
                v-model:value="quickRouteDraft.departureCity"
                :maxlength="50"
                placeholder="例如：昆明"
              />
              <span v-if="quickRouteErrors.departureCity" class="text-xs text-red-600">{{
                quickRouteErrors.departureCity
              }}</span>
            </FormItem>
          </div>
          <div class="col-md-6">
            <FormItem label="天数">
              <InputNumber
                v-model:value="quickRouteDraft.days"
                class="w-full"
                :max="365"
                :min="1"
                :precision="0"
                placeholder="6"
              />
              <span v-if="quickRouteErrors.days" class="text-xs text-red-600">{{
                quickRouteErrors.days
              }}</span>
            </FormItem>
          </div>
        </div>
      </Form>
    </Modal>

    <Modal
      :confirm-loading="quickSupplierSaving"
      :open="quickSupplierOpen"
      data-testid="quick-supplier-modal"
      ok-text="新建并选用"
      title="快捷加供应商"
      @cancel="closeQuickSupplier"
      @ok="submitQuickSupplier"
    >
      <Alert
        v-if="quickSupplierFailed"
        class="mb-3"
        role="alert"
        type="warning"
        :message="quickSupplierFailed"
      />
      <Form layout="vertical">
        <FormItem label="供应商名称" required>
          <Input
            v-model:value="quickSupplierDraft.name"
            data-testid="quick-supplier-name"
            :maxlength="100"
            placeholder="例如：复刻调研_测试供应商"
          />
          <span v-if="quickSupplierErrors.name" class="text-xs text-red-600">{{
            quickSupplierErrors.name
          }}</span>
        </FormItem>
        <div class="row g-3">
          <div class="col-md-6">
            <FormItem label="资源类型" required>
              <Input
                v-model:value="quickSupplierDraft.type"
                :maxlength="40"
                placeholder="地接 / 酒店 / 车队"
              />
              <span v-if="quickSupplierErrors.type" class="text-xs text-red-600">{{
                quickSupplierErrors.type
              }}</span>
            </FormItem>
          </div>
          <div class="col-md-6">
            <FormItem label="结算方式">
              <Select v-model:value="quickSupplierDraft.settlement" :options="settlementOptions" />
            </FormItem>
          </div>
          <div class="col-md-6">
            <FormItem label="联系人">
              <Input v-model:value="quickSupplierDraft.contactName" :maxlength="50" />
              <span v-if="quickSupplierErrors.contactName" class="text-xs text-red-600">{{
                quickSupplierErrors.contactName
              }}</span>
            </FormItem>
          </div>
          <div class="col-md-6">
            <FormItem label="联系电话">
              <Input v-model:value="quickSupplierDraft.phone" :maxlength="32" />
              <span v-if="quickSupplierErrors.phone" class="text-xs text-red-600">{{
                quickSupplierErrors.phone
              }}</span>
            </FormItem>
          </div>
        </div>
        <FormItem label="备注">
          <Textarea
            v-model:value="quickSupplierDraft.remark"
            :auto-size="{ minRows: 2, maxRows: 4 }"
            :maxlength="2000"
          />
          <span v-if="quickSupplierErrors.remark" class="text-xs text-red-600">{{
            quickSupplierErrors.remark
          }}</span>
        </FormItem>
      </Form>
    </Modal>

    <MemberManagementPanel v-if="false" />
    <NotificationDrawer v-if="false" />
  </div>
</template>

<style scoped>
.orders-create-page {
  padding: 0;
}
.ov-page-title {
  display: flex;
  align-items: center;
}
.orders-create-semantic {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
/* 目标站下单类型是两张卡：整行两列、整块可点、选中左侧描边。 */
.ot-card-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.ot-card {
  align-items: flex-start;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  text-align: left;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}
.ot-card:hover {
  border-color: #93c5fd;
}
.ot-card.active {
  border-color: #2563eb;
  box-shadow: inset 3px 0 0 #2563eb;
}
.ot-card-title {
  align-items: center;
  display: flex;
  font-size: 14px;
  font-weight: 600;
  gap: 6px;
}
.ot-card-desc {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}
.route-picker-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 360px;
  overflow-y: auto;
}
.route-picker-row {
  background: #fff;
  border: 1px solid #eef0f3;
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  text-align: left;
  width: 100%;
}
.route-picker-row:hover {
  background: #f8fafc;
  border-color: #93c5fd;
}
.route-picker-name {
  font-size: 13px;
  font-weight: 600;
}
.route-picker-meta {
  color: var(--muted);
  font-size: 12px;
}
.oms-fee-select {
  width: 130px;
}
.oms-supplier-select {
  width: 180px;
}
.oms-amount-input {
  width: 150px;
}
.contract-file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
}
.contract-file-row > i {
  color: #64748b;
}
.contract-file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #334155;
}
.contract-file-size {
  color: #94a3b8;
  font-size: 12px;
}
/*
 * AI 卡片状态配色严格按共享色彩规范（udone/.harness/Design-system/color-system.md）：
 * - 卡片头与其它分区一致用白底 + 品牌蓝图标，不用大面积紫色渐变；
 * - 主按钮用蓝 600 #0077D6，不再覆盖成紫色；
 * - 状态（解析中/成功/失败/余额不足/未配置）用「语义文字色 + 浅背景 + 边框 + 图标/文案」
 *   的浅色提示块，禁用态一律中性色。
 */
.ai-card .ai-analyze {
  background: #0077d6;
  border-color: #0077d6;
}
.ai-credit-line {
  font-size: 12px;
  color: #4b5b68;
}
.ai-credit-line.is-low {
  color: #9a4d00;
}
.ai-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid #99d5ff;
  border-radius: 4px;
  background: #eaf6ff;
  color: #005eaa;
  font-size: 12px;
}
.ai-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid #99d5ff;
  border-top-color: #0077d6;
  border-radius: 50%;
  animation: ai-spin 0.8s linear infinite;
}
@keyframes ai-spin {
  to {
    transform: rotate(360deg);
  }
}
.ai-status-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid;
  border-radius: 4px;
  font-size: 12px;
}
.ai-status-chip.is-success {
  border-color: #bbf7d0;
  background: #f0fdf4;
  color: #166534;
}
.ai-status-chip.is-neutral {
  border-color: #d7e0e8;
  background: #f5f9fc;
  color: #4b5b68;
}
.ai-credit-receipt {
  color: #166534;
}
/* 识别结果按两列对齐，字段名与状态各占一栏，比一排彩色 badge 好扫。 */
.ai-field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 14px;
  padding: 0;
  list-style: none;
}
.ai-field-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 20px;
}
.ai-field-row > i {
  font-size: 10px;
  line-height: 1;
}
.ai-field-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #475569;
}
.ai-field-state {
  color: #4b5b68;
}
.ai-field-state.is-ok {
  color: #166534;
}
.ai-field-state.is-required {
  color: #b42318;
}
.oms-summary-block {
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
}
.oms-summary-block.receivable {
  background: #eefbf3;
}
.oms-summary-block.payable {
  background: #fff1f2;
}
.oms-summary-dl > div {
  padding: 4px 0;
}
.oms-summary-dl dt {
  color: var(--muted);
}
.oms-summary-dl dd {
  margin: 0;
  font-weight: 600;
}
</style>
