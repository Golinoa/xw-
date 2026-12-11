<script lang="ts" setup>
import type { GroupTourDeparture, GroupTourProduct } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  GROUP_TOUR_STATUSES,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Alert,
  DatePicker,
  Form,
  FormItem,
  Input,
  InputNumber,
  message,
  Modal,
  Select,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

defineOptions({ name: 'LocalTours' });

type DepartureStatus = GroupTourDeparture['status'];

interface ProductUpsertForm {
  isActive: boolean;
  name: string;
  price: number;
  productId: null | string;
  routeSummary: string;
}

interface DepartureUpsertForm {
  departureDate: string | undefined;
  departureId: null | string;
  /** 本地时间的 yyyy-MM-dd HH:mm:ss，提交时转成 ISO 交给契约的 datetime 校验。 */
  deadlineInput: string | undefined;
  maxParticipants: number | undefined;
  minParticipants: number;
  productId: string;
  status: DepartureStatus;
}

interface BookingForm {
  customerName: string;
  departureId: string;
  departureLabel: string;
  note: string;
  participantCount: number;
  phone: string;
}

const authStore = useAuthStore();

const permissions = computed<readonly string[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));

const loading = ref(false);
const forbidden = ref(false);
const loadFailed = ref('');
const products = ref<GroupTourProduct[]>([]);
const departures = ref<GroupTourDeparture[]>([]);

const keyword = ref('');
const activeFilter = ref<'active' | 'all' | 'inactive'>('all');
const page = ref(1);
const pageSize = ref(15);

const expandedKeys = ref<string[]>([]);

const statusLabelKeys: Record<DepartureStatus, string> = {
  cancelled: 'business-orders.localTours.statusCancelled',
  confirmed: 'business-orders.localTours.statusConfirmed',
  full: 'business-orders.localTours.statusFull',
  open: 'business-orders.localTours.statusOpen',
};
const statusColors: Record<DepartureStatus, string> = {
  cancelled: 'default',
  confirmed: 'green',
  full: 'red',
  open: 'blue',
};

const productModalOpen = ref(false);
const productSaving = ref(false);
const productError = ref('');
const productForm = reactive<ProductUpsertForm>({
  isActive: true,
  name: '',
  price: 0,
  productId: null,
  routeSummary: '',
});

const departureModalOpen = ref(false);
const departureSaving = ref(false);
const departureError = ref('');
const departureForm = reactive<DepartureUpsertForm>({
  deadlineInput: undefined,
  departureDate: undefined,
  departureId: null,
  maxParticipants: undefined,
  minParticipants: 1,
  productId: '',
  status: 'open',
});

const bookingModalOpen = ref(false);
const bookingSaving = ref(false);
const bookingError = ref('');
const bookingForm = reactive<BookingForm>({
  customerName: '',
  departureId: '',
  departureLabel: '',
  note: '',
  participantCount: 1,
  phone: '',
});

const filteredProducts = computed(() => {
  const query = keyword.value.trim().toLowerCase();
  return products.value.filter((product) => {
    if (activeFilter.value === 'active' && !product.isActive) return false;
    if (activeFilter.value === 'inactive' && product.isActive) return false;
    if (!query) return true;
    return (
      product.name.toLowerCase().includes(query) ||
      (product.routeSummary ?? '').toLowerCase().includes(query)
    );
  });
});

const pagedProducts = computed(() => {
  const start = (page.value - 1) * pageSize.value;
  return filteredProducts.value.slice(start, start + pageSize.value);
});

/** 产品列表在前端切片分页：换页只切本地数据，不重新请求。 */
function onPageChange(nextPage: number, nextPageSize: number) {
  page.value = nextPageSize === pageSize.value ? nextPage : 1;
  pageSize.value = nextPageSize;
}

function onFilterChange() {
  page.value = 1;
}

/**
 * 契约里团期不带 productId，只带产品名称快照，所以只能按名称归组。
 * 名称对不上任何产品的团期单独列在 unassignedDepartures，避免数据被静默隐藏。
 */
const departuresByProductName = computed(() => {
  const map = new Map<string, GroupTourDeparture[]>();
  for (const departure of departures.value) {
    const list = map.get(departure.name);
    if (list) {
      list.push(departure);
    } else {
      map.set(departure.name, [departure]);
    }
  }
  return map;
});

const productNames = computed(() => new Set(products.value.map((product) => product.name)));

const unassignedDepartures = computed(() =>
  departures.value.filter((departure) => !productNames.value.has(departure.name)),
);

const productOptions = computed(() =>
  products.value.map((product) => ({ label: product.name, value: product.id })),
);

const statusOptions = computed(() =>
  GROUP_TOUR_STATUSES.map((status) => ({ label: $t(statusLabelKeys[status]), value: status })),
);

/** Select 的 value 只接受 string|number，布尔开关用两个字符串值映射。 */
const activeSelectOptions = computed(() => [
  { label: $t('business-orders.localTours.activeLabel'), value: 'active' },
  { label: $t('business-orders.localTours.deactivate'), value: 'inactive' },
]);

function departuresOf(product: GroupTourProduct): GroupTourDeparture[] {
  return departuresByProductName.value.get(product.name) ?? [];
}

function capacityText(departure: GroupTourDeparture): string {
  const min = departure.minParticipants;
  const max = departure.maxParticipants;
  if (typeof max === 'number') {
    return `${min} / ${max}`;
  }
  return `${min} / —`;
}

function describeError(error: unknown, fallbackKey: string): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  return $t(fallbackKey);
}

async function load() {
  if (!canRead.value) {
    products.value = [];
    departures.value = [];
    loading.value = false;
    forbidden.value = true;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  forbidden.value = false;
  try {
    const result = await authStore.api.call('listGroupTours');
    products.value = result.products;
    departures.value = result.departures;
    const total = filteredProducts.value.length;
    if (total > 0 && (page.value - 1) * pageSize.value >= total) {
      page.value = 1;
    }
  } catch (error) {
    if (
      error instanceof ApiClientError &&
      (error.code === 'FORBIDDEN' || error.code === 'TENANT_SCOPE_DENIED')
    ) {
      forbidden.value = true;
    }
    loadFailed.value = describeError(error, 'business-orders.localTours.loadFailed');
  } finally {
    loading.value = false;
  }
}

function applyGroupTourResult(result: {
  departures: GroupTourDeparture[];
  products: GroupTourProduct[];
}) {
  products.value = result.products;
  departures.value = result.departures;
}

function openProductCreate() {
  productForm.productId = null;
  productForm.name = '';
  productForm.routeSummary = '';
  productForm.price = 0;
  productForm.isActive = true;
  productError.value = '';
  productModalOpen.value = true;
}

function openProductEdit(product: GroupTourProduct) {
  productForm.productId = product.id;
  productForm.name = product.name;
  productForm.routeSummary = product.routeSummary ?? '';
  productForm.price = product.price;
  productForm.isActive = product.isActive;
  productError.value = '';
  productModalOpen.value = true;
}

function validateProduct(): boolean {
  if (!productForm.name.trim()) {
    productError.value = $t('business-orders.localTours.nameRequired');
    return false;
  }
  if (!Number.isFinite(productForm.price) || productForm.price < 0) {
    productError.value = $t('business-orders.localTours.priceInvalid');
    return false;
  }
  return true;
}

async function saveProduct() {
  if (productSaving.value) return;
  productError.value = '';
  if (!validateProduct()) return;
  productSaving.value = true;
  try {
    const result = await authStore.api.call('upsertGroupTourProduct', {
      body: {
        isActive: productForm.isActive,
        name: productForm.name.trim(),
        price: productForm.price,
        productId: productForm.productId,
        routeSummary: productForm.routeSummary.trim() || null,
      },
    });
    applyGroupTourResult(result);
    productModalOpen.value = false;
    message.success($t('business-orders.localTours.saved'));
  } catch (error) {
    productError.value = describeError(error, 'business-orders.localTours.saveFailed');
  } finally {
    productSaving.value = false;
  }
}

async function toggleProductActive(product: GroupTourProduct) {
  try {
    const result = await authStore.api.call('upsertGroupTourProduct', {
      body: {
        isActive: !product.isActive,
        name: product.name,
        price: product.price,
        productId: product.id,
        routeSummary: product.routeSummary ?? null,
      },
    });
    applyGroupTourResult(result);
    message.success(
      product.isActive
        ? $t('business-orders.localTours.successDeactivated')
        : $t('business-orders.localTours.successReactivated'),
    );
  } catch (error) {
    loadFailed.value = describeError(error, 'business-orders.localTours.saveFailed');
  }
}

function openDepartureCreate(product?: GroupTourProduct) {
  departureForm.departureId = null;
  departureForm.productId = product?.id ?? products.value[0]?.id ?? '';
  departureForm.departureDate = undefined;
  departureForm.minParticipants =
    (product ? departuresOf(product)[0]?.minParticipants : undefined) ?? 1;
  departureForm.maxParticipants = undefined;
  departureForm.deadlineInput = undefined;
  departureForm.status = 'open';
  departureError.value = '';
  departureModalOpen.value = true;
}

function openDepartureEdit(product: GroupTourProduct, departure: GroupTourDeparture) {
  departureForm.departureId = departure.id;
  departureForm.productId = product.id;
  departureForm.departureDate = departure.departureDate;
  departureForm.minParticipants = departure.minParticipants;
  departureForm.maxParticipants = departure.maxParticipants ?? undefined;
  departureForm.deadlineInput = toLocalInput(departure.registrationDeadline);
  departureForm.status = departure.status;
  departureError.value = '';
  departureModalOpen.value = true;
}

/** datetime 转成 DatePicker 能显示的本地时间串；非法值按空处理。 */
function toLocalInput(value: null | string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`;
}

/** DatePicker 的本地时间串转 ISO；空值返回 null（表示清空）。 */
function toIsoDateTime(value: string | undefined): null | string {
  if (!value) return null;
  const parsed = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function validateDeparture(): boolean {
  if (!departureForm.productId) {
    departureError.value = $t('business-orders.localTours.productRequired');
    return false;
  }
  if (!departureForm.departureId && !departureForm.departureDate) {
    departureError.value = $t('business-orders.localTours.departureDateRequired');
    return false;
  }
  if (!Number.isFinite(departureForm.minParticipants) || departureForm.minParticipants < 1) {
    departureError.value = $t('business-orders.localTours.minPeopleLabel');
    return false;
  }
  if (
    typeof departureForm.maxParticipants === 'number' &&
    departureForm.maxParticipants < departureForm.minParticipants
  ) {
    departureError.value = $t('business-orders.localTours.maxPeopleInvalid');
    return false;
  }
  if (departureForm.deadlineInput && !toIsoDateTime(departureForm.deadlineInput)) {
    departureError.value = $t('business-orders.localTours.deadlineInvalid');
    return false;
  }
  return true;
}

async function saveDeparture() {
  if (departureSaving.value) return;
  departureError.value = '';
  if (!validateDeparture()) return;
  departureSaving.value = true;
  try {
    const result = await authStore.api.call('upsertGroupTourDeparture', {
      body: {
        departureDate: departureForm.departureId ? undefined : departureForm.departureDate,
        departureId: departureForm.departureId,
        maxParticipants: departureForm.maxParticipants ?? null,
        minParticipants: departureForm.minParticipants,
        productId: departureForm.productId,
        registrationDeadline: toIsoDateTime(departureForm.deadlineInput),
        status: departureForm.status,
      },
    });
    applyGroupTourResult(result);
    departureModalOpen.value = false;
    message.success($t('business-orders.localTours.saved'));
  } catch (error) {
    departureError.value = describeError(error, 'business-orders.localTours.saveFailed');
  } finally {
    departureSaving.value = false;
  }
}

function openBooking(product: GroupTourProduct, departure: GroupTourDeparture) {
  bookingForm.departureId = departure.id;
  bookingForm.departureLabel = `${product.name} · ${departure.departureDate}`;
  bookingForm.customerName = '';
  bookingForm.phone = '';
  bookingForm.note = '';
  bookingForm.participantCount = 1;
  bookingError.value = '';
  bookingModalOpen.value = true;
}

function isBookable(departure: GroupTourDeparture): boolean {
  return departure.status === 'open' || departure.status === 'confirmed';
}

async function submitBooking() {
  if (bookingSaving.value) return;
  bookingError.value = '';
  if (!bookingForm.customerName.trim()) {
    bookingError.value = $t('business-orders.localTours.customerNameRequired');
    return;
  }
  if (!Number.isFinite(bookingForm.participantCount) || bookingForm.participantCount < 1) {
    bookingError.value = $t('business-orders.localTours.peopleInvalid');
    return;
  }
  if (bookingForm.phone.trim().length > 20) {
    bookingError.value = $t('business-orders.localTours.phoneInvalid');
    return;
  }
  bookingSaving.value = true;
  try {
    const result = await authStore.api.call('createGroupTourBooking', {
      body: {
        customerName: bookingForm.customerName.trim(),
        departureId: bookingForm.departureId,
        note: bookingForm.note.trim() || null,
        participantCount: bookingForm.participantCount,
        phone: bookingForm.phone.trim() || null,
      },
    });
    applyGroupTourResult(result);
    bookingModalOpen.value = false;
    message.success($t('business-orders.localTours.booked'));
  } catch (error) {
    bookingError.value = describeError(error, 'business-orders.localTours.bookFailed');
  } finally {
    bookingSaving.value = false;
  }
}

function toggleExpand(product: GroupTourProduct) {
  expandedKeys.value = expandedKeys.value.includes(product.id)
    ? expandedKeys.value.filter((key) => key !== product.id)
    : [...expandedKeys.value, product.id];
}

const productColumns = computed(() => [
  { key: 'name', title: $t('business-orders.localTours.colName'), width: 240 },
  { key: 'route', title: $t('business-orders.localTours.colRoute') },
  {
    align: 'right' as const,
    key: 'price',
    title: $t('business-orders.localTours.colPrice'),
    width: 140,
  },
  { key: 'active', title: $t('business-orders.localTours.colActive'), width: 100 },
  { key: 'departureCount', title: $t('business-orders.localTours.departuresTitle'), width: 160 },
  { key: 'action', title: $t('business-orders.localTours.colAction'), width: 220 },
]);

const departureColumns = computed(() => [
  { key: 'departureDate', title: $t('business-orders.localTours.colDepartureDate'), width: 140 },
  { key: 'status', title: $t('business-orders.localTours.colStatus'), width: 120 },
  { key: 'capacity', title: $t('business-orders.localTours.capacityLabel'), width: 140 },
  { key: 'deadline', title: $t('business-orders.localTours.colDeadline'), width: 190 },
  { key: 'action', title: $t('business-orders.localTours.colAction'), width: 220 },
]);

onMounted(load);
</script>

<template>
  <div class="target-page local-tours-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-calendar2-week"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('business-orders.localTours.title') }}</h5>
        <p class="mb-0">{{ $t('business-orders.localTours.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-orders.localTours.forbidden') }}
    </div>

    <template v-else>
      <div v-if="loadFailed" class="alert alert-danger" role="alert">{{ loadFailed }}</div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <Input
              :value="keyword"
              allow-clear
              class="w-64"
              :placeholder="$t('business-orders.localTours.productSearch')"
              @update:value="
                (value) => {
                  keyword = String(value ?? '');
                  onFilterChange();
                }
              "
            />
            <Select
              v-model:value="activeFilter"
              class="w-40"
              @change="onFilterChange"
              :options="[
                { label: $t('business-orders.localTours.activeLabel'), value: 'all' },
                { label: $t('business-orders.localTours.deactivate'), value: 'inactive' },
                { label: $t('business-orders.localTours.reactivate'), value: 'active' },
              ]"
            />
            <span class="text-muted tx-sm">{{ $t('business-orders.localTours.activeHint') }}</span>
            <div class="ms-auto d-flex align-items-center gap-2">
              <button class="btn btn-sm btn-light" type="button" :disabled="loading" @click="load">
                <i class="bi bi-arrow-clockwise me-1"></i>{{ $t('business-orders.common.refresh') }}
              </button>
              <button
                v-if="canWrite"
                class="btn btn-sm btn-primary"
                type="button"
                @click="openProductCreate"
              >
                <i class="bi bi-plus-lg me-1"></i>{{ $t('business-orders.localTours.addProduct') }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-list-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="table-responsive oms-table-scroll">
            <table class="table oms-data-table table-hover align-middle mb-0">
              <thead>
                <tr>
                  <th
                    v-for="col in productColumns"
                    :key="col.key"
                    :style="col.width ? { width: `${col.width }px` } : undefined"
                  >
                    {{ col.title }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <template v-for="product in pagedProducts" :key="product.id">
                  <tr>
                    <td class="fw-600">{{ product.name }}</td>
                    <td>
                      {{ product.routeSummary ?? $t('business-orders.localTours.noDepartures') }}
                    </td>
                    <td>{{ formatMoney(product.price) }}</td>
                    <td>
                      <span class="badge" :class="product.isActive ? 'bg-success' : 'bg-secondary'">
                        {{
                          product.isActive
                            ? $t('business-orders.localTours.activeLabel')
                            : $t('business-orders.localTours.deactivate')
                        }}
                      </span>
                    </td>
                    <td>{{ departuresOf(product).length }}</td>
                    <td>
                      <div class="d-flex flex-wrap gap-1">
                        <button
                          class="btn btn-sm btn-outline-primary oms-action"
                          type="button"
                          @click="toggleExpand(product)"
                        >
                          {{
                            expandedKeys.includes(product.id)
                              ? $t('business-orders.localTours.collapse')
                              : $t('business-orders.localTours.expand')
                          }}
                        </button>
                        <button
                          v-if="canWrite"
                          class="btn btn-sm btn-outline-secondary oms-action"
                          type="button"
                          @click="openProductEdit(product)"
                        >
                          {{ $t('business-orders.localTours.editProduct') }}
                        </button>
                        <button
                          v-if="canWrite && product.isActive"
                          class="btn btn-sm btn-outline-warning oms-action"
                          type="button"
                          @click="toggleProductActive(product)"
                        >
                          {{ $t('business-orders.localTours.deactivate') }}
                        </button>
                        <button
                          v-else-if="canWrite"
                          class="btn btn-sm btn-outline-success oms-action"
                          type="button"
                          @click="toggleProductActive(product)"
                        >
                          {{ $t('business-orders.localTours.reactivate') }}
                        </button>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="expandedKeys.includes(product.id)">
                    <td :colspan="productColumns.length" class="bg-light">
                      <div v-if="canWrite" class="d-flex justify-content-end mb-2">
                        <button
                          class="btn btn-sm btn-outline-primary oms-action"
                          type="button"
                          @click="openDepartureCreate(product)"
                        >
                          {{ $t('business-orders.localTours.addDeparture') }}
                        </button>
                      </div>
                      <div
                        v-if="departuresOf(product).length === 0"
                        class="text-muted text-center py-3 tx-sm"
                      >
                        {{
                          canWrite
                            ? $t('business-orders.localTours.departureEmptyWritable')
                            : $t('business-orders.localTours.departureEmpty')
                        }}
                      </div>
                      <table v-else class="table oms-data-table table-sm align-middle mb-0">
                        <thead>
                          <tr>
                            <th
                              v-for="col in departureColumns"
                              :key="col.key"
                              :style="col.width ? { width: `${col.width }px` } : undefined"
                            >
                              {{ col.title }}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr v-for="departure in departuresOf(product)" :key="departure.id">
                            <td>{{ departure.departureDate }}</td>
                            <td>
                              <span
                                class="badge"
                                :class="
                                  statusColors[departure.status] === 'green'
                                    ? 'bg-success'
                                    : statusColors[departure.status] === 'red'
                                      ? 'bg-danger'
                                      : statusColors[departure.status] === 'blue'
                                        ? 'bg-primary'
                                        : 'bg-secondary'
                                "
                              >
                                {{ $t(statusLabelKeys[departure.status]) }}
                              </span>
                            </td>
                            <td>{{ capacityText(departure) }}</td>
                            <td>
                              {{
                                departure.registrationDeadline
                                  ? toLocalInput(departure.registrationDeadline)
                                  : $t('business-orders.localTours.noDepartures')
                              }}
                            </td>
                            <td>
                              <div class="d-flex flex-wrap gap-1">
                                <button
                                  class="btn btn-sm btn-outline-primary oms-action"
                                  type="button"
                                  :disabled="!isBookable(departure)"
                                  @click="openBooking(product, departure)"
                                >
                                  {{ $t('business-orders.localTours.book') }}
                                </button>
                                <button
                                  v-if="canWrite"
                                  class="btn btn-sm btn-outline-secondary oms-action"
                                  type="button"
                                  @click="openDepartureEdit(product, departure)"
                                >
                                  {{ $t('business-orders.localTours.editDeparture') }}
                                </button>
                              </div>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </td>
                  </tr>
                </template>
                <tr v-if="!loading && filteredProducts.length === 0">
                  <td :colspan="productColumns.length" class="text-center text-muted py-4">
                    <i class="bi bi-inbox me-2"></i>
                    {{
                      keyword || activeFilter !== 'all'
                        ? $t('business-orders.localTours.emptyProducts')
                        : canWrite
                          ? $t('business-orders.localTours.emptyProductsWritable')
                          : $t('business-orders.localTours.emptyCantWrite')
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            v-if="filteredProducts.length > 0"
            class="d-flex justify-content-end align-items-center gap-2 mt-3"
          >
            <span class="text-muted tx-sm">{{
              $t('business-orders.common.total', { total: filteredProducts.length })
            }}</span>
            <select
              class="form-select form-select-sm oms-filter-select flex-grow-0"
              style="width: 96px; min-width: 96px"
              :value="pageSize"
              @change="onPageChange(page, Number(($event.target as HTMLSelectElement).value))"
            >
              <option v-for="size in PAGE_SIZE_OPTIONS" :key="size" :value="size">
                {{ size }}
              </option>
            </select>
            <div class="btn-group btn-group-sm">
              <button
                class="btn btn-light"
                type="button"
                :disabled="page <= 1"
                @click="onPageChange(page - 1, pageSize)"
              >
                <i class="bi bi-chevron-left"></i>
              </button>
              <button
                v-for="n in Math.ceil(filteredProducts.length / pageSize)"
                :key="n"
                class="btn"
                :class="n === page ? 'btn-primary' : 'btn-light'"
                type="button"
                @click="onPageChange(n, pageSize)"
              >
                {{ n }}
              </button>
              <button
                class="btn btn-light"
                type="button"
                :disabled="page >= Math.ceil(filteredProducts.length / pageSize)"
                @click="onPageChange(page + 1, pageSize)"
              >
                <i class="bi bi-chevron-right"></i>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="unassignedDepartures.length > 0" class="card oms-list-card">
        <div class="card-body py-2 px-3">
          <p class="fw-600 mb-2">{{ $t('business-orders.localTours.departureEmpty') }}</p>
          <div class="table-responsive oms-table-scroll">
            <table class="table oms-data-table align-middle mb-0">
              <thead>
                <tr>
                  <th
                    v-for="col in departureColumns"
                    :key="col.key"
                    :style="col.width ? { width: `${col.width }px` } : undefined"
                  >
                    {{ col.title }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="departure in unassignedDepartures" :key="departure.id">
                  <td>{{ departure.departureDate }}</td>
                  <td>
                    <span
                      class="badge"
                      :class="
                        statusColors[departure.status] === 'green'
                          ? 'bg-success'
                          : statusColors[departure.status] === 'red'
                            ? 'bg-danger'
                            : statusColors[departure.status] === 'blue'
                              ? 'bg-primary'
                              : 'bg-secondary'
                      "
                    >
                      {{ $t(statusLabelKeys[departure.status]) }}
                    </span>
                  </td>
                  <td>{{ capacityText(departure) }}</td>
                  <td>
                    {{
                      departure.registrationDeadline
                        ? toLocalInput(departure.registrationDeadline)
                        : $t('business-orders.localTours.noDepartures')
                    }}
                  </td>
                  <td></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>

    <Modal
      v-model:open="productModalOpen"
      :cancel-text="$t('business-orders.common.cancel')"
      :closable="!productSaving"
      :confirm-loading="productSaving"
      :mask-closable="!productSaving"
      :ok-text="$t('business-orders.common.save')"
      :title="
        productForm.productId
          ? $t('business-orders.localTours.productFormTitleEdit')
          : $t('business-orders.localTours.productFormTitleCreate')
      "
      @ok="saveProduct"
    >
      <Alert
        v-if="productError"
        class="mb-3"
        role="alert"
        show-icon
        type="error"
        :message="productError"
      />
      <Form layout="vertical">
        <FormItem :label="$t('business-orders.localTours.nameLabel')" required
          >
<Input v-model:value="productForm.name" :maxlength="100"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.routeSummaryLabel')"
          >
<Input v-model:value="productForm.routeSummary" :maxlength="500"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.priceLabel')" required
          >
<InputNumber v-model:value="productForm.price" class="w-full" :min="0" :precision="2"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.activeLabel')">
          <Select
            :options="activeSelectOptions"
            :value="productForm.isActive ? 'active' : 'inactive'"
            @update:value="
              (value) => {
                productForm.isActive = value === 'active';
              }
            "
          />
          <span class="block text-xs text-muted">{{
            $t('business-orders.localTours.activeHint')
          }}</span>
        </FormItem>
      </Form>
    </Modal>

    <Modal
      v-model:open="departureModalOpen"
      :cancel-text="$t('business-orders.common.cancel')"
      :closable="!departureSaving"
      :confirm-loading="departureSaving"
      :mask-closable="!departureSaving"
      :ok-text="$t('business-orders.common.save')"
      :title="
        departureForm.departureId
          ? $t('business-orders.localTours.departureFormTitleEdit')
          : $t('business-orders.localTours.departureFormTitleCreate')
      "
      @ok="saveDeparture"
    >
      <Alert
        v-if="departureError"
        class="mb-3"
        role="alert"
        show-icon
        type="error"
        :message="departureError"
      />
      <Form layout="vertical">
        <FormItem :label="$t('business-orders.localTours.productLabel')" required>
          <Select
            v-model:value="departureForm.productId"
            :disabled="Boolean(departureForm.departureId)"
            :options="productOptions"
            show-search
            option-filter-prop="label"
          />
        </FormItem>
        <FormItem :label="$t('business-orders.localTours.departureDateLabel')" required>
          <DatePicker
            v-model:value="departureForm.departureDate"
            class="w-full"
            :disabled="Boolean(departureForm.departureId)"
            value-format="YYYY-MM-DD"
          />
        </FormItem>
        <FormItem :label="$t('business-orders.localTours.minPeopleLabel')" required
          >
<InputNumber
            v-model:value="departureForm.minParticipants"
            class="w-full"
            :min="1"
            :precision="0"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.maxPeopleLabel')"
          >
<InputNumber
            v-model:value="departureForm.maxParticipants"
            class="w-full"
            :min="1"
            :precision="0"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.deadlineLabel')"
          >
<DatePicker
            v-model:value="departureForm.deadlineInput"
            class="w-full"
            show-time
            value-format="YYYY-MM-DD HH:mm:ss"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.statusLabel')" required
          >
<Select v-model:value="departureForm.status" :options="statusOptions"
        />
</FormItem>
      </Form>
    </Modal>

    <Modal
      v-model:open="bookingModalOpen"
      :cancel-text="$t('business-orders.common.cancel')"
      :closable="!bookingSaving"
      :confirm-loading="bookingSaving"
      :mask-closable="!bookingSaving"
      :ok-text="$t('business-orders.localTours.book')"
      :title="$t('business-orders.localTours.bookingTitle')"
      @ok="submitBooking"
    >
      <Alert
        v-if="bookingError"
        class="mb-3"
        role="alert"
        show-icon
        type="error"
        :message="bookingError"
      />
      <p class="mb-3 text-sm text-muted">{{ bookingForm.departureLabel }}</p>
      <Form layout="vertical">
        <FormItem :label="$t('business-orders.localTours.customerNameLabel')" required
          >
<Input v-model:value="bookingForm.customerName" :maxlength="100"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.phoneLabel')"
          >
<Input v-model:value="bookingForm.phone" :maxlength="20"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.peopleLabel')" required
          >
<InputNumber
            v-model:value="bookingForm.participantCount"
            class="w-full"
            :min="1"
            :precision="0"
        />
</FormItem>
        <FormItem :label="$t('business-orders.localTours.noteLabel')"
          >
<Input v-model:value="bookingForm.note" :maxlength="500"
        />
</FormItem>
      </Form>
    </Modal>
  </div>
</template>
