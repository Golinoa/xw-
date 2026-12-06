<script lang="ts" setup>
import type { CreateOrderRequest, OrderType } from '@erp/contracts';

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

const customerOptions = useCustomerOptions();

const routeOptions = ref<LookupOption[]>([]);
const routeLoading = ref(false);
const supplierOptions = ref<LookupOption[]>([]);
const supplierLoading = ref(false);
const lookupFailed = ref('');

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
