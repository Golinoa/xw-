<script lang="ts" setup>
import type {
  CreateOrderRequest,
  Guide,
  OrderDetail,
  OrderType,
  TourRoute,
  UpdateOrderRequest,
  UpdatePayableLineInput,
  UpdateReceivableLineInput,
} from '@erp/contracts';

import { computed, reactive, ref, watch } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  DatePicker,
  Form,
  FormItem,
  Input,
  InputNumber,
  Modal,
  RadioGroup,
  Select,
  Textarea,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  hasRequiredReceivable,
  isSubmittablePayableRow,
  requiresOrderReceivable,
  showsOrderPayables,
} from '#/views/orders/order-role-policy';

import RouteFormModal from '../routes/route-form-modal.vue';
import SupplierFormModal from '../suppliers/supplier-form-modal.vue';
import { useCustomerOptions } from './customer-options';
import {
  fetchAllPagesDetailed,
  isRouteSnapshotValue,
  isUuidValue,
  type LookupOption,
  lookupTruncatedMessageKey,
  optionsWithPins,
  partialItemsOf,
  routeNameFromSnapshotValue,
  routeSnapshotValue,
} from './lookup-options';
import { ORDER_TYPE_OPTIONS } from './order-display';

const props = defineProps<{ open: boolean; order: null | OrderDetail }>();

const emit = defineEmits<{
  saved: [order: OrderDetail];
  'update:open': [value: boolean];
}>();

interface ReceivableRow {
  amount: number | undefined;
  feeCategory?: 'other' | 'ticket' | 'total' | 'vehicle' | null;
  id?: string;
  key: number;
  name: string;
  /** 已确认 + 在途金额：禁删按钮 + 提交前挡住金额改低。 */
  paidAmount?: number;
}
interface PayableRow extends ReceivableRow {
  supplierId?: string;
}

const authStore = useAuthStore();
const saving = ref(false);
const formError = ref('');
const routeModalOpen = ref(false);
const supplierModalOpen = ref(false);
const pendingSupplierRow = ref<null | PayableRow>(null);

const currentRole = computed(() => authStore.currentOrganization?.role);
/** 基础应付成本属于计调工作：销售端不展示、不校验、不提交。 */
const showPayables = computed(() => showsOrderPayables(currentRole.value));
/** 基础应收费用对销售必填。 */
const receivablesRequired = computed(() => requiresOrderReceivable(currentRole.value));

const canCreateRoute = computed(() => {
  const role = currentRole.value;
  return role ? authorizationForRole(role).permissions.includes(PERMISSIONS.ROUTE_WRITE) : false;
});

const {
  ensure: ensureCustomer,
  load: loadCustomers,
  options: customerOptions,
  search: searchCustomers,
  select: selectCustomer,
} = useCustomerOptions();

const routeBaseOptions = ref<LookupOption[]>([]);
const supplierBaseOptions = ref<LookupOption[]>([]);
const guideBaseOptions = ref<LookupOption[]>([]);
const guidesLoading = ref(false);
const routesLoading = ref(false);
const suppliersLoading = ref(false);

/** 历史订单已选但已停用/已改名/已软删的线路、导游、供应商钉在这里，异步加载回来不会被覆盖。 */
const pinnedRoute = ref<LookupOption | null>(null);
const pinnedGuide = ref<LookupOption | null>(null);
const pinnedSuppliers = ref<LookupOption[]>([]);

const routeOptions = computed(() =>
  optionsWithPins(routeBaseOptions.value, pinnedRoute.value ? [pinnedRoute.value] : []),
);
const supplierOptions = computed(() =>
  optionsWithPins(supplierBaseOptions.value, pinnedSuppliers.value),
);
const guideOptions = computed(() =>
  optionsWithPins(guideBaseOptions.value, pinnedGuide.value ? [pinnedGuide.value] : []),
);

/** 下拉部分失败/截断的非阻塞提示；每类选项独立记录，成功的一类不会把失败的一类洗掉。 */
const lookupNotices = reactive({ guides: '', routes: '', suppliers: '' });
/** 三类下拉各自的请求序号：重复打开/重试时，慢返回的旧响应不能覆盖新一轮的选项与提示。 */
let guidesLookupSeq = 0;
let routesLookupSeq = 0;
let suppliersLookupSeq = 0;
const lookupWarning = computed(() =>
  [lookupNotices.guides, lookupNotices.routes, lookupNotices.suppliers]
    .filter(Boolean)
    .join('；'),
);

function noticeOfFailure(error_: unknown, partial: readonly unknown[]): string {
  if (partial.length > 0) {
    return $t('shell.common.lookupPartialFailed', { count: partial.length });
  }
  return error_ instanceof ApiClientError
    ? error_.message
    : $t('business-orders.createOrder.lookupFailed');
}

/**
 * 导游 / 线路 / 供应商三份主数据互不依赖：`loadLookups` 并行发起三路，
 * 每路内部仍是逐页串行，互不阻塞（否则三路串行翻页会让弹窗首屏等三倍时间）。
 * 任一路失败只影响它自己那一类下拉，提示也分开记，成功的一类不会把失败的一类洗掉。
 */
function loadLookups() {
  void loadGuides();
  void loadRoutes();
  if (showPayables.value) void loadSuppliers();
}

/**
 * 派团导游只列在岗的：停用的导游不能再接新团，历史订单若挂在停用导游上由 pinnedGuide 钉住。
 * 逐页拉全：单页 100 是契约上限，导游超过 100 人时后面的人也得能选到。
 * 任一页失败时保留已成功页（LookupFetchError.partial），不清空整个下拉。
 */
async function loadGuides() {
  const seq = ++guidesLookupSeq;
  guidesLoading.value = true;
  lookupNotices.guides = '';
  try {
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listGuides', {
        body: { order: 'asc', page, pageSize, sort: 'name', status: 'active' },
      }),
    );
    if (seq !== guidesLookupSeq) return;
    guideBaseOptions.value = result.items.map((guide: Guide) => ({
      label: guide.name,
      value: guide.id,
    }));
    if (result.truncated) {
      lookupNotices.guides = $t(
        lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
        { count: result.items.length },
      );
    }
  } catch (error_) {
    if (seq !== guidesLookupSeq) return;
    const partial = partialItemsOf<Guide>(error_);
    if (partial.length > 0) {
      guideBaseOptions.value = partial.map((guide) => ({ label: guide.name, value: guide.id }));
    }
    lookupNotices.guides = noticeOfFailure(error_, partial);
  } finally {
    if (seq === guidesLookupSeq) guidesLoading.value = false;
  }
}

/**
 * 线路选择器：listRoutes keyword 远程搜索（防抖 300ms、pageSize 50），value 用 routeId。
 * 不再拉全量；历史 routeName 快照以 `snapshot:<name>` 哨兵钉项。
 */
async function loadRoutes(keyword = '') {
  const seq = ++routesLookupSeq;
  routesLoading.value = true;
  lookupNotices.routes = '';
  const selectedOption = routeBaseOptions.value.find(
    (item) => item.value === form.routeKey && !isRouteSnapshotValue(item.value),
  );
  try {
    const cleaned = keyword.trim();
    const result = await authStore.api.call('listRoutes', {
      body: {
        order: 'asc',
        page: 1,
        pageSize: 50,
        sort: 'name',
        ...(cleaned ? { keyword: cleaned } : {}),
      },
    });
    if (seq !== routesLookupSeq) return;
    const options = result.items.map((item) => ({ label: item.name, value: item.id }));
    if (selectedOption && !options.some((item) => item.value === selectedOption.value)) {
      options.unshift(selectedOption);
    }
    routeBaseOptions.value = options;
  } catch {
    if (seq !== routesLookupSeq) return;
    lookupNotices.routes = $t('shell.common.lookupPartialFailed', {
      count: routeOptions.value.length,
    });
  } finally {
    if (seq === routesLookupSeq) routesLoading.value = false;
  }
}

let routeSearchTimer: null | ReturnType<typeof setTimeout> = null;

function searchRoutes(keyword: string) {
  if (routeSearchTimer) clearTimeout(routeSearchTimer);
  routeSearchTimer = setTimeout(() => {
    void loadRoutes(keyword);
  }, 300);
}

function onRouteChange() {
  const key = form.routeKey;
  if (!key) {
    form.routeName = undefined;
    return;
  }
  if (isRouteSnapshotValue(key)) {
    form.routeName = routeNameFromSnapshotValue(key);
    return;
  }
  const hit = routeOptions.value.find((item) => item.value === key);
  form.routeName = hit?.label ?? (key.trim() || undefined);
}

/** 远程搜索时隐藏历史快照钉项（选中值仍保留在 options 里以回显名称），无匹配时下拉为空。 */
function filterRouteOption(input: string, option?: { value?: unknown }) {
  if (!input) return true;
  return !isRouteSnapshotValue(String(option?.value ?? ''));
}

async function loadSuppliers() {
  const seq = ++suppliersLookupSeq;
  suppliersLoading.value = true;
  lookupNotices.suppliers = '';
  try {
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listSuppliers', {
        body: { order: 'asc', page, pageSize, sort: 'name' },
      }),
    );
    if (seq !== suppliersLookupSeq) return;
    supplierBaseOptions.value = result.items.map((item) => ({ label: item.name, value: item.id }));
    if (result.truncated) {
      lookupNotices.suppliers = $t(
        lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
        { count: result.items.length },
      );
    }
  } catch (error_) {
    if (seq !== suppliersLookupSeq) return;
    const partial = partialItemsOf<{ id: string; name: string }>(error_);
    if (partial.length > 0) {
      supplierBaseOptions.value = partial.map((item) => ({ label: item.name, value: item.id }));
    }
    lookupNotices.suppliers = noticeOfFailure(error_, partial);
  } finally {
    if (seq === suppliersLookupSeq) suppliersLoading.value = false;
  }
}

function retryLookups() {
  lookupNotices.guides = '';
  lookupNotices.routes = '';
  lookupNotices.suppliers = '';
  loadLookups();
}

const form = reactive({
  adultCount: 1 as number | undefined,
  childCount: 0 as number | undefined,
  customerId: undefined as string | undefined,
  departureDate: undefined as string | undefined,
  guideId: undefined as string | undefined,
  orderType: 'booking' as OrderType,
  remark: '',
  returnDate: undefined as string | undefined,
  routeKey: undefined as string | undefined,
  routeName: undefined as string | undefined,
});

const baseReceivables = ref<ReceivableRow[]>([]);
const otherReceivables = ref<ReceivableRow[]>([]);
const basePayables = ref<PayableRow[]>([]);
const otherPayables = ref<PayableRow[]>([]);

const isEditing = computed(() => props.order !== null);
/** 人数是服务端生成列，这里只实时显示，不进提交体。 */
const personCount = computed(() => (form.adultCount ?? 0) + (form.childCount ?? 0));

const typeOptions = computed(() =>
  ORDER_TYPE_OPTIONS.map((option) => ({ label: $t(option.labelKey), value: option.value })),
);

let rowSeq = 0;
const feeCategoryOptions = [
  { label: $t('shell.orders.feeCategoryTotal'), value: 'total' },
  { label: $t('shell.orders.feeCategoryVehicle'), value: 'vehicle' },
  { label: $t('shell.orders.feeCategoryTicket'), value: 'ticket' },
  { label: $t('shell.orders.feeCategoryOther'), value: 'other' },
];

function newReceivableRow(): ReceivableRow {
  return { amount: undefined, feeCategory: null, key: ++rowSeq, name: '' };
}
function newPayableRow(): PayableRow {
  return { amount: undefined, key: ++rowSeq, name: '', supplierId: undefined };
}

/** 本地求和只用于即时反馈，保留两位小数避免 0.1+0.2 浮点尾巴。 */
function sumAmounts(rows: { amount: number | undefined }[]): number {
  return Math.round(rows.reduce((sum, row) => sum + (row.amount ?? 0), 0) * 100) / 100;
}
const receivableTotal = computed(() =>
  sumAmounts([...baseReceivables.value, ...otherReceivables.value]),
);
const payableTotal = computed(() => sumAmounts([...basePayables.value, ...otherPayables.value]));
const profit = computed(() => Math.round((receivableTotal.value - payableTotal.value) * 100) / 100);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    formError.value = '';
    const order = props.order;
    form.customerId = order?.customerId;
    form.orderType = order?.orderType ?? 'booking';
    form.adultCount = order?.adultCount ?? 1;
    form.childCount = order?.childCount ?? 0;
    form.routeKey = order?.routeName ? routeSnapshotValue(order.routeName) : undefined;
    form.routeName = order?.routeName;
    form.guideId = order?.guideId;
    form.departureDate = order?.departureDate;
    form.returnDate = order?.returnDate;
    form.remark = order?.remark ?? '';
    /**
     * 契约只有一条平铺的 receivables/payables 数组，没有「基础/其他」标记。
     * 编辑时已有明细全归基础组，不凭空猜分组；保存时两组仍写回同一条数组。
     */
    baseReceivables.value = (order?.receivables ?? []).map((line) => ({
      id: line.id,
      key: ++rowSeq,
      name: line.name,
      feeCategory: line.feeCategory ?? null,
      amount: line.amount,
      paidAmount: line.confirmedAmount + line.pendingAmount || undefined,
    }));
    otherReceivables.value = [];
    basePayables.value = (order?.payables ?? []).map((line) => ({
      id: line.id,
      key: ++rowSeq,
      name: line.name,
      amount: line.amount,
      supplierId: line.supplierId,
      paidAmount: line.confirmedAmount + line.pendingAmount || undefined,
    }));
    otherPayables.value = [];

    // 历史订单可能存着没建档/已改名的线路、已停用或已删的导游/供应商：
    // 钉在 optionsWithPins 的 pinned 里，异步 load 回来由 computed 合并，不会被覆盖。
    pinnedRoute.value = order?.routeName
      ? { label: order.routeName, value: routeSnapshotValue(order.routeName) }
      : null;
    routeBaseOptions.value = [];
    pinnedGuide.value = order?.guideId
      ? { label: order.guideName ?? order.guideId.slice(0, 8), value: order.guideId }
      : null;
    pinnedSuppliers.value = (order?.payables ?? [])
      .filter((line) => Boolean(line.supplierId))
      .map((line) => ({
        label: line.supplierName || (line.supplierId as string).slice(0, 8),
        value: line.supplierId as string,
      }));

    void loadCustomers();
    if (order) void ensureCustomer(order.customerId, order.customerName);
    loadLookups();
  },
  { immediate: true },
);

function buildReceivables(): null | UpdateReceivableLineInput[] {
  if (!hasRequiredReceivable([...baseReceivables.value, ...otherReceivables.value], currentRole.value)) {
    formError.value = $t('shell.orders.receivableRequired');
    return null;
  }
  const lines: UpdateReceivableLineInput[] = [];
  const groups = [
    { key: 'shell.orders.baseReceivable', rows: baseReceivables.value },
    { key: 'shell.orders.otherReceivable', rows: otherReceivables.value },
  ];
  for (const group of groups) {
    for (const [index, row] of group.rows.entries()) {
      const name = row.name.trim();
      if (!name) {
        formError.value = $t('shell.orders.lineNameRequired', { group: $t(group.key), line: index + 1 });
        return null;
      }
      const amount = row.amount ?? 0;
      if (row.paidAmount && amount < row.paidAmount) {
        formError.value = $t('shell.orders.lineAmountBelowPaid', {
          group: $t(group.key),
          line: index + 1,
          paid: formatMoney(row.paidAmount),
        });
        return null;
      }
      lines.push({
        ...(row.id ? { id: row.id } : {}),
        amount,
        name,
        feeCategory: row.feeCategory ?? null,
      });
    }
  }
  return lines;
}

function buildPayables(): UpdatePayableLineInput[] {
  /**
   * 销售端不接触基础应付成本：
   * - 新建时没有应付行，提交空数组；
   * - 编辑已有订单时原样保留已有应付行（更新接口「请求即最终状态」，
   *   传空数组会把已有应付删掉），但不展示也不校验。
   */
  if (!showPayables.value) {
    return (props.order?.payables ?? [])
      .filter((line) => Boolean(line.supplierId))
      .map((line) => ({
        id: line.id,
        amount: line.amount,
        name: line.name,
        supplierId: line.supplierId as string,
      }));
  }

  const lines: UpdatePayableLineInput[] = [];
  const groups = [
    { key: 'shell.orders.basePayable', rows: basePayables.value },
    { key: 'shell.orders.otherPayable', rows: otherPayables.value },
  ];
  for (const group of groups) {
    for (const [index, row] of group.rows.entries()) {
      // 应付选填：留空或未选供应商都不阻塞提交，只跳过未填完整的行。
      if (!isSubmittablePayableRow(row)) continue;
      const name = row.name.trim();
      const amount = row.amount ?? 0;
      if (row.paidAmount && amount < row.paidAmount) {
        formError.value = $t('shell.orders.lineAmountBelowPaid', {
          group: $t(group.key),
          line: index + 1,
          paid: formatMoney(row.paidAmount),
        });
        return [];
      }
      lines.push({ ...(row.id ? { id: row.id } : {}), amount, name, supplierId: row.supplierId as string });
    }
  }
  return lines;
}

function describeError(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    if (cause.code === 'ORDER_STATE_CONFLICT') return $t('shell.orders.lockedCannotEdit');
    if (cause.code === 'CONFLICT') return $t('shell.orders.changedByOthers');
    return cause.message;
  }
  return $t('shell.orders.saveFailed');
}

async function submit() {
  if (saving.value) return;
  formError.value = '';
  if (!form.customerId) {
    formError.value = $t('shell.orders.customerRequired');
    return;
  }
  if (form.departureDate && form.returnDate && form.returnDate < form.departureDate) {
    formError.value = $t('shell.orders.returnBeforeDeparture');
    return;
  }
  if (form.remark.length > 2000) {
    formError.value = $t('shell.orders.remarkTooLong');
    return;
  }
  const receivables = buildReceivables();
  if (!receivables) return;
  const payables = buildPayables();
  if (formError.value) return;

  const routeKey = form.routeKey;
  const routeId = isUuidValue(routeKey) ? (routeKey as string) : null;
  const routeName = (form.routeName ?? '').trim() || null;
  const body: CreateOrderRequest = {
    adultCount: Math.max(0, Math.trunc(form.adultCount ?? 0)),
    childCount: Math.max(0, Math.trunc(form.childCount ?? 0)),
    customerId: form.customerId,
    guideId: form.guideId ?? null,
    orderType: form.orderType,
    payables,
    receivables,
    // 契约用 null = 清空；编辑时清掉线路/日期/备注必须显式传 null。
    departureDate: form.departureDate ?? null,
    remark: form.remark.trim() || null,
    returnDate: form.returnDate ?? null,
    routeName,
  };

  saving.value = true;
  try {
    const result = props.order
      ? await authStore.api.call('updateOrder', {
          body: { ...body, version: props.order.version } satisfies UpdateOrderRequest,
          params: { orderId: props.order.id },
        })
      : await authStore.api.call('createOrder', { body: { ...body, routeId } });
    emit('saved', result.order);
    emit('update:open', false);
  } catch (error) {
    formError.value = describeError(error);
  } finally {
    saving.value = false;
  }
}

function close() {
  if (saving.value) return;
  emit('update:open', false);
}

function openSupplierModal(row: PayableRow) {
  pendingSupplierRow.value = row;
  supplierModalOpen.value = true;
}

function onRouteSaved(route: TourRoute) {
  routeBaseOptions.value = [
    { label: route.name, value: route.id },
    ...routeBaseOptions.value.filter((item) => item.value !== route.id),
  ];
  form.routeKey = route.id;
  form.routeName = route.name;
  routeModalOpen.value = false;
}

function onSupplierSaved(supplier: { id: string; name: string }) {
  supplierBaseOptions.value = [
    { label: supplier.name, value: supplier.id },
    ...supplierBaseOptions.value.filter((item) => item.value !== supplier.id),
  ];
  if (pendingSupplierRow.value) pendingSupplierRow.value.supplierId = supplier.id;
  pendingSupplierRow.value = null;
  supplierModalOpen.value = false;
}
</script>

<template>
  <Modal
    :confirm-loading="saving"
    :mask-closable="!saving"
    :closable="!saving"
    :cancel-text="$t('shell.common.cancel')"
    :ok-text="$t('shell.common.save')"
    :open="open"
    :title="isEditing ? $t('shell.orders.editTitle') : $t('shell.orders.createTitle')"
    :width="900"
    @cancel="close"
    @ok="submit"
  >
    <Alert v-if="formError" class="mb-4" show-icon type="error" :message="formError" role="alert" />
    <Alert v-if="lookupWarning" class="mb-4" show-icon type="warning" :message="lookupWarning">
      <template #action>
        <Button size="small" type="link" @click="retryLookups">
          {{ $t('shell.common.retry') }}
        </Button>
      </template>
    </Alert>

    <Form layout="vertical" :model="form">
      <h4 class="mb-3 mt-2 text-sm font-semibold">{{ $t('shell.orders.sectionCustomer') }}</h4>
      <div class="grid grid-cols-2 gap-x-4">
        <FormItem class="col-span-2" html-for="order-customer" :label="$t('shell.orders.colCustomer')" required>
          <Select
            id="order-customer"
            v-model:value="form.customerId"
            :filter-option="false"
            :loading="false"
            :options="customerOptions"
            show-search
            :placeholder="$t('shell.orders.customerPlaceholder')"
            @change="selectCustomer(form.customerId)"
            @search="searchCustomers"
          />
        </FormItem>
        <FormItem html-for="order-type" :label="$t('shell.orders.colType')" required>
          <RadioGroup id="order-type" v-model:value="form.orderType" :options="typeOptions" option-type="button" />
        </FormItem>
        <FormItem :label="$t('shell.orders.colPeople')">
          <span class="font-semibold">{{ personCount }} {{ $t('shell.orders.personUnit') }}</span>
          <span class="block text-xs text-muted-foreground">{{ $t('shell.orders.personHint') }}</span>
        </FormItem>
        <FormItem html-for="order-adults" :label="$t('shell.orders.colAdults')" required>
          <InputNumber id="order-adults" v-model:value="form.adultCount" class="w-full" :max="999" :min="0" :precision="0" />
        </FormItem>
        <FormItem html-for="order-children" :label="$t('shell.orders.colChildren')" required>
          <InputNumber id="order-children" v-model:value="form.childCount" class="w-full" :max="999" :min="0" :precision="0" />
        </FormItem>
      </div>

      <h4 class="mb-3 mt-4 text-sm font-semibold">{{ $t('shell.orders.sectionRoute') }}</h4>
      <div class="grid grid-cols-2 gap-x-4">
        <FormItem class="col-span-2" html-for="order-route" :label="$t('shell.orders.colRoute')">
          <div class="flex items-center gap-2">
            <Select
              id="order-route"
              v-model:value="form.routeKey"
              allow-clear
              :filter-option="filterRouteOption"
              :loading="routesLoading"
              :options="routeOptions"
              class="flex-1"
              :placeholder="$t('shell.orders.routePlaceholder')"
              show-search
              @change="onRouteChange"
              @search="searchRoutes"
            />
            <Button v-if="canCreateRoute" size="small" type="link" @click="routeModalOpen = true">
              {{ $t('shell.orders.newRoute') }}
            </Button>
          </div>
          <span class="text-xs text-muted-foreground">{{ $t('shell.orders.routeSnapshotHint') }}</span>
        </FormItem>
        <FormItem html-for="order-departure" :label="$t('shell.orders.colDepartureDate')">
          <DatePicker id="order-departure" v-model:value="form.departureDate" class="w-full" value-format="YYYY-MM-DD" />
        </FormItem>
        <FormItem html-for="order-return" :label="$t('shell.orders.colReturnDate')">
          <DatePicker id="order-return" v-model:value="form.returnDate" class="w-full" value-format="YYYY-MM-DD" />
        </FormItem>
        <FormItem class="col-span-2" html-for="order-guide" :label="$t('business-resources.guideFundRecords.formGuide')">
          <div class="flex items-center gap-2">
            <Select
              id="order-guide"
              v-model:value="form.guideId"
              allow-clear
              class="flex-1"
              :loading="guidesLoading"
              :options="guideOptions"
              option-filter-prop="label"
              :placeholder="$t('business-resources.guides.searchPlaceholder')"
              show-search
            />
          </div>
          <span class="text-xs text-muted-foreground">{{ $t('business-resources.guideSchedule.manageHint') }}</span>
        </FormItem>
      </div>

      <h4 class="mb-3 mt-4 text-sm font-semibold">
        {{ $t('shell.orders.receivablesSection') }}
        <span v-if="receivablesRequired" class="text-danger">*</span>
      </h4>
      <div
v-for="group in [
        { key: 'baseReceivable', rows: baseReceivables },
        { key: 'otherReceivable', rows: otherReceivables },
      ]" :key="group.key" class="mb-3">
        <div class="mb-1 flex items-center justify-between">
          <span class="text-sm font-semibold">{{ $t(`shell.orders.${group.key}`) }}</span>
          <Button size="small" type="link" @click="group.rows.push(newReceivableRow())">
            {{ $t('shell.orders.addLine', { group: $t(`shell.orders.${group.key}`) }) }}
          </Button>
        </div>
        <div v-for="(row, index) in group.rows" :key="row.key" class="mb-2 flex items-center gap-2">
          <Input v-model:value="row.name" class="flex-1" :maxlength="100" :placeholder="$t('shell.orders.lineNamePlaceholder')" />
          <Select
            :value="row.feeCategory ?? undefined"
            class="w-32"
            :options="feeCategoryOptions"
            @update:value="(value) => { row.feeCategory = (value ?? null) as ReceivableRow['feeCategory']; }"
            :placeholder="$t('shell.orders.feeCategoryPlaceholder')"
          />
          <InputNumber v-model:value="row.amount" class="w-36" :max="999999999999.99" :min="0" :precision="2" :placeholder="$t('shell.orders.lineAmountPlaceholder')" />
          <Button
            danger
            :disabled="Boolean(row.paidAmount)"
            size="small"
            type="text"
            :title="row.paidAmount ? $t('shell.orders.lineLockedHint') : undefined"
            @click="group.rows.splice(index, 1)"
          >
            {{ $t('shell.tourists.delete') }}
          </Button>
        </div>
      </div>

      <template v-if="showPayables">
        <h4 class="mb-3 mt-4 text-sm font-semibold">{{ $t('shell.orders.payablesSection') }}</h4>
        <div
v-for="group in [
          { key: 'basePayable', rows: basePayables },
          { key: 'otherPayable', rows: otherPayables },
        ]" :key="group.key" class="mb-3">
          <div class="mb-1 flex items-center justify-between">
            <span class="text-sm font-semibold">{{ $t(`shell.orders.${group.key}`) }}</span>
            <Button size="small" type="link" @click="group.rows.push(newPayableRow())">
              {{ $t('shell.orders.addLine', { group: $t(`shell.orders.${group.key}`) }) }}
            </Button>
          </div>
          <div v-for="(row, index) in group.rows" :key="row.key" class="mb-2 flex items-center gap-2">
            <Select
              v-model:value="row.supplierId"
              class="w-44"
              :loading="suppliersLoading"
              :options="supplierOptions"
              option-filter-prop="label"
              :placeholder="$t('shell.orders.supplierPlaceholder')"
              show-search
            />
            <Input v-model:value="row.name" class="flex-1" :maxlength="100" :placeholder="$t('shell.orders.lineNamePlaceholder')" />
            <InputNumber v-model:value="row.amount" class="w-32" :max="999999999999.99" :min="0" :precision="2" />
            <Button size="small" type="link" @click="openSupplierModal(row)">{{ $t('shell.orders.newSupplier') }}</Button>
            <Button
              danger
              :disabled="Boolean(row.paidAmount)"
              size="small"
              type="text"
              @click="group.rows.splice(index, 1)"
            >
              {{ $t('shell.tourists.delete') }}
            </Button>
          </div>
        </div>
      </template>

      <div class="mb-3 flex flex-wrap gap-6 rounded bg-muted p-3">
        <div>
          <span class="block text-xs text-muted-foreground">{{ $t('shell.orders.colReceivableTotal') }}</span>
          <span class="font-semibold">{{ formatMoney(receivableTotal) }}</span>
        </div>
        <div v-if="showPayables">
          <span class="block text-xs text-muted-foreground">{{ $t('shell.orders.colPayableTotal') }}</span>
          <span class="font-semibold">{{ formatMoney(payableTotal) }}</span>
        </div>
        <div v-if="showPayables">
          <span class="block text-xs text-muted-foreground">{{ $t('shell.orders.colProfit') }}</span>
          <span :class="profit < 0 ? 'text-red-600' : 'text-green-600'" class="font-semibold">{{ formatMoney(profit) }}</span>
        </div>
      </div>
      <p class="mb-3 text-xs text-muted-foreground">{{ $t('shell.orders.amountEstimateHint') }}</p>

      <FormItem html-for="order-remark" :label="$t('shell.orders.colRemark')">
        <Textarea id="order-remark" v-model:value="form.remark" :maxlength="2000" :rows="3" show-count />
      </FormItem>
    </Form>
  </Modal>

  <SupplierFormModal v-model:open="supplierModalOpen" @saved="onSupplierSaved" />
  <RouteFormModal v-model:open="routeModalOpen" @saved="onRouteSaved" />
</template>
