<script lang="ts" setup>
import type {
  GroupTourDeparture,
  LocalTourRegistration,
  LocalTourRegistrationStatus,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  LOCAL_TOUR_REGISTRATION_STATUSES,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { Alert, Form, FormItem, Input, InputNumber, InputSearch, message, Modal, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  clampPage,
  departureOptions,
  isDepartureBookable,
  pageCountOf,
  pickDefaultDepartureId,
  registrationNextAction,
  registrationNoteText,
  registrationPhoneText,
  registrationStatusBadgeClass,
  registrationStatusLabelKey,
  rosterNumbers,
} from './registration-display';

defineOptions({ name: 'LocalTourRegistrations' });

type DepartureStatus = GroupTourDeparture['status'];

interface BookingForm {
  customerName: string;
  note: string;
  participantCount: number;
  phone: string;
}

const router = useRouter();
const authStore = useAuthStore();

const permissions = computed<readonly string[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));
/** 明文电话由服务端按同一口径过滤，这里只决定是否提示「已打码」。 */
const canReadSensitivePhone = computed(() =>
  permissions.value.includes(PERMISSIONS.CUSTOMER_SENSITIVE_READ),
);

const departuresLoading = ref(false);
const loading = ref(false);
const forbidden = ref(false);
const loadFailed = ref('');
const rosterFailed = ref('');
const departures = ref<GroupTourDeparture[]>([]);
const selectedDepartureId = ref('');

const keywordInput = ref('');
const keyword = ref('');
const statusFilter = ref<LocalTourRegistrationStatus | undefined>(undefined);
const page = ref(1);
const pageSize = ref<number>(DEFAULT_PAGE_SIZE);

const items = ref<LocalTourRegistration[]>([]);
const total = ref(0);
const rosterSummary = ref<null | {
  confirmedParticipantCount: number;
  departureStatus: DepartureStatus;
  maxParticipants?: number;
  minParticipants: number;
  participantCount: number;
  registrationCount: number;
}>(null);
const statusBusyId = ref('');
/** 请求序号：切团期/翻页时旧响应回到前端不能覆盖新结果。 */
let rosterSeq = 0;

const bookingModalOpen = ref(false);
const bookingSaving = ref(false);
const bookingError = ref('');
const bookingForm = reactive<BookingForm>({
  customerName: '',
  note: '',
  participantCount: 1,
  phone: '',
});

const departureStatusLabelKeys: Record<DepartureStatus, string> = {
  cancelled: 'business-orders.registrations.statusCancelled',
  confirmed: 'business-orders.registrations.statusConfirmed',
  full: 'business-orders.registrations.statusFull',
  open: 'business-orders.registrations.statusOpen',
};
const departureBadgeClass: Record<DepartureStatus, string> = {
  cancelled: 'bg-secondary',
  confirmed: 'bg-success',
  full: 'bg-danger',
  open: 'bg-primary',
};

const selectedDeparture = computed(() =>
  departures.value.find((departure) => departure.id === selectedDepartureId.value),
);
const departureSelectOptions = computed(() => departureOptions(departures.value));
const statusFilterOptions = computed(() =>
  LOCAL_TOUR_REGISTRATION_STATUSES.map((status) => ({
    label: $t(registrationStatusLabelKey(status)),
    value: status,
  })),
);
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const totalPages = computed(() => pageCountOf(total.value, pageSize.value));
const numbers = computed(() => rosterNumbers(rosterSummary.value));
const bookable = computed(() => isDepartureBookable(selectedDeparture.value));

const columns = computed(() => [
  { key: 'name', title: $t('business-orders.registrations.colName'), width: 140 },
  { key: 'phone', title: $t('business-orders.registrations.colPhone'), width: 150 },
  { key: 'people', title: $t('business-orders.registrations.colPeople'), width: 90 },
  { key: 'status', title: $t('business-orders.registrations.colRegistrationStatus'), width: 110 },
  { key: 'createdAt', title: $t('business-orders.registrations.colCreatedAt'), width: 170 },
  { key: 'note', title: $t('business-orders.registrations.colNote') },
  { key: 'action', title: $t('business-orders.registrations.colAction'), width: 120 },
]);

const emptyText = computed(() => {
  if (!selectedDepartureId.value) return $t('business-orders.registrations.noDepartureSelected');
  if (departures.value.length === 0) {
    return canWrite.value
      ? $t('business-orders.registrations.emptyDeparturesWritable')
      : $t('business-orders.registrations.emptyDepartures');
  }
  return $t('business-orders.registrations.emptyRegistrations');
});

function describeError(error: unknown, fallbackKey: string): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  return $t(fallbackKey);
}

function isForbidden(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.code === 'FORBIDDEN' || error.code === 'TENANT_SCOPE_DENIED')
  );
}

function countText(value: null | number): string {
  return value === null ? $t('business-orders.common.none') : String(value);
}

function limitText(value: null | number): string {
  return value === null ? $t('business-orders.registrations.summaryUnlimited') : String(value);
}

function formatDeadline(value: null | string | undefined): string {
  if (!value) return $t('business-orders.common.none');
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

/** 团期列表：名单的父资源，决定下拉可选项与汇总里的成团上限。 */
async function loadDepartures() {
  if (!canRead.value) {
    departures.value = [];
    forbidden.value = true;
    return;
  }
  departuresLoading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listGroupTours');
    departures.value = result.departures;
    // 当前团期已不在列表里（被删/被筛掉）时重新给一个能看的默认值，不留空选中。
    if (!departures.value.some((departure) => departure.id === selectedDepartureId.value)) {
      selectedDepartureId.value = pickDefaultDepartureId(departures.value);
      page.value = 1;
    }
  } catch (error) {
    if (isForbidden(error)) forbidden.value = true;
    loadFailed.value = describeError(error, 'business-orders.registrations.loadFailed');
  } finally {
    departuresLoading.value = false;
  }
}

async function loadRoster() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    rosterSummary.value = null;
    forbidden.value = true;
    return;
  }
  if (!selectedDepartureId.value) {
    items.value = [];
    total.value = 0;
    rosterSummary.value = null;
    rosterFailed.value = '';
    return;
  }
  const seq = (rosterSeq += 1);
  loading.value = true;
  rosterFailed.value = '';
  try {
    const result = await authStore.api.call('listLocalTourRegistrations', {
      params: { tourId: selectedDepartureId.value },
      body: {
        order: 'desc',
        page: page.value,
        pageSize: pageSize.value,
        sort: 'created_at',
        ...(keyword.value ? { keyword: keyword.value } : {}),
        ...(statusFilter.value ? { status: statusFilter.value } : {}),
      },
    });
    if (seq !== rosterSeq) return;
    items.value = result.items;
    total.value = result.total;
    rosterSummary.value = result.summary;
    // 取消最后一条报名后总数会让当前页越界，夹回有效页再取一次，避免停在空页。
    const safePage = clampPage(page.value, result.total, pageSize.value);
    if (safePage !== page.value) {
      page.value = safePage;
      void loadRoster();
    }
  } catch (error) {
    if (seq !== rosterSeq) return;
    items.value = [];
    total.value = 0;
    rosterSummary.value = null;
    if (isForbidden(error)) forbidden.value = true;
    rosterFailed.value = describeError(error, 'business-orders.registrations.rosterLoadFailed');
  } finally {
    if (seq === rosterSeq) loading.value = false;
  }
}

async function refreshAll() {
  await loadDepartures();
  await loadRoster();
}

function onDepartureChange() {
  page.value = 1;
  void loadRoster();
}

function search() {
  keyword.value = keywordInput.value.trim();
  page.value = 1;
  void loadRoster();
}

function onStatusFilterChange() {
  page.value = 1;
  void loadRoster();
}

function resetFilters() {
  keywordInput.value = '';
  keyword.value = '';
  statusFilter.value = undefined;
  page.value = 1;
  void loadRoster();
}

function changePage(nextPage: number, nextPageSize: number) {
  page.value = nextPageSize === pageSize.value ? nextPage : 1;
  pageSize.value = nextPageSize;
  void loadRoster();
}

function openBooking() {
  if (!selectedDeparture.value) return;
  bookingForm.customerName = '';
  bookingForm.note = '';
  bookingForm.phone = '';
  bookingForm.participantCount = 1;
  bookingError.value = '';
  bookingModalOpen.value = true;
}

async function submitBooking() {
  if (bookingSaving.value) return;
  bookingError.value = '';
  const departure = selectedDeparture.value;
  if (!departure) {
    bookingError.value = $t('business-orders.registrations.noDepartureSelected');
    return;
  }
  if (!bookingForm.customerName.trim()) {
    bookingError.value = $t('business-orders.registrations.customerNameRequired');
    return;
  }
  if (!Number.isFinite(bookingForm.participantCount) || bookingForm.participantCount < 1) {
    bookingError.value = $t('business-orders.registrations.peopleInvalid');
    return;
  }
  if (bookingForm.phone.trim().length > 20) {
    bookingError.value = $t('business-orders.registrations.phoneInvalid');
    return;
  }
  bookingSaving.value = true;
  try {
    const result = await authStore.api.call('createGroupTourBooking', {
      body: {
        customerName: bookingForm.customerName.trim(),
        departureId: departure.id,
        note: bookingForm.note.trim() || null,
        participantCount: bookingForm.participantCount,
        phone: bookingForm.phone.trim() || null,
      },
    });
    departures.value = result.departures;
    bookingModalOpen.value = false;
    message.success($t('business-orders.registrations.booked'));
    // 新报名按时间倒序在最前，回到第一页才看得到刚登记的人。
    page.value = 1;
    await loadRoster();
  } catch (error) {
    bookingError.value = describeError(error, 'business-orders.registrations.bookFailed');
  } finally {
    bookingSaving.value = false;
  }
}

async function updateStatus(row: LocalTourRegistration) {
  if (!selectedDepartureId.value || statusBusyId.value) return;
  const action = registrationNextAction(row.status);
  statusBusyId.value = row.id;
  try {
    await authStore.api.call('updateLocalTourRegistrationStatus', {
      body: { status: action.next },
      params: { registrationId: row.id, tourId: selectedDepartureId.value },
    });
    message.success($t('business-orders.registrations.statusUpdated'));
    await loadRoster();
  } catch (error) {
    message.error(
      describeError(error, 'business-orders.registrations.statusUpdateFailed'),
    );
  } finally {
    statusBusyId.value = '';
  }
}

onMounted(refreshAll);
</script>

<template>
  <div class="target-page registrations-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-person-plus"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('business-orders.registrations.title') }}</h5>
        <p class="mb-0">{{ $t('business-orders.registrations.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-orders.registrations.forbidden') }}
    </div>

    <template v-else>
      <div v-if="loadFailed" class="alert alert-danger" role="alert">{{ loadFailed }}</div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <Select
              v-model:value="selectedDepartureId"
              class="w-64"
              :disabled="departuresLoading || departureSelectOptions.length === 0"
              :loading="departuresLoading"
              :options="departureSelectOptions"
              :placeholder="$t('business-orders.registrations.selectDeparturePlaceholder')"
              show-search
              option-filter-prop="label"
              @change="onDepartureChange"
            />
            <Select
              v-model:value="statusFilter"
              allow-clear
              class="w-40"
              :options="statusFilterOptions"
              :placeholder="$t('business-orders.registrations.colRegistrationStatus')"
              @change="onStatusFilterChange"
            />
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-64"
              :maxlength="50"
              :placeholder="$t('business-orders.registrations.keywordPlaceholder')"
              @search="search"
            />
            <button class="btn btn-sm btn-light" type="button" @click="resetFilters">
              {{ $t('business-orders.registrations.resetFilters') }}
            </button>
            <button
              class="btn btn-sm btn-light ms-auto"
              type="button"
              :disabled="loading || departuresLoading"
              @click="refreshAll"
            >
              <i class="bi bi-arrow-clockwise me-1"></i
              >{{ $t('business-orders.registrations.refresh') }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="selectedDeparture" class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3 d-flex flex-wrap align-items-center gap-3">
          <span class="fw-600">{{ selectedDeparture.name }}</span>
          <span class="text-muted tx-sm">{{ selectedDeparture.departureDate }}</span>
          <span class="badge" :class="departureBadgeClass[selectedDeparture.status]">
            {{ $t(departureStatusLabelKeys[selectedDeparture.status]) }}
          </span>
          <span class="tx-sm"
            >{{ $t('business-orders.registrations.summaryRegistrations') }}
            <strong class="ms-1">{{ countText(numbers.registrations) }}</strong></span
          >
          <span class="tx-sm"
            >{{ $t('business-orders.registrations.summaryParticipants') }}
            <strong class="ms-1">{{ countText(numbers.participants) }}</strong></span
          >
          <span class="tx-sm"
            >{{ $t('business-orders.registrations.summaryConfirmed') }}
            <strong class="ms-1">{{ countText(numbers.confirmedParticipants) }}</strong></span
          >
          <span class="tx-sm"
            >{{ $t('business-orders.registrations.summaryCapacity') }}
            <strong class="ms-1"
              >{{ countText(numbers.minParticipants) }}–{{
                limitText(numbers.maxParticipants)
              }}</strong
            ></span
          >
          <span class="tx-sm"
            >{{ $t('business-orders.registrations.summaryRemaining') }}
            <strong class="ms-1">{{ limitText(numbers.remainingSeats) }}</strong></span
          >
          <span v-if="selectedDeparture.registrationDeadline" class="tx-sm text-muted"
            >{{ $t('business-orders.registrations.deadlineLabel') }}
            {{ formatDeadline(selectedDeparture.registrationDeadline) }}</span
          >
          <button
            v-if="canWrite"
            class="btn btn-sm btn-primary ms-auto"
            type="button"
            :disabled="!bookable"
            @click="openBooking"
          >
            <i class="bi bi-person-plus me-1"></i
            >{{ $t('business-orders.registrations.actionBook') }}
          </button>
        </div>
      </div>

      <div v-if="rosterFailed" class="alert alert-danger" role="alert">{{ rosterFailed }}</div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th
                  v-for="col in columns"
                  :key="col.key"
                  :style="col.width ? { width: `${col.width}px` } : undefined"
                >
                  {{ col.title }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="loading">
                <td :colspan="columns.length" class="text-center text-muted py-4">
                  {{ $t('business-orders.common.loading') }}
                </td>
              </tr>
              <template v-else-if="items.length === 0">
                <tr>
                  <td :colspan="columns.length" class="text-center text-muted py-4">
                    <i class="bi bi-inbox me-2"></i>{{ emptyText }}
                    <button
                      v-if="departures.length === 0 && canWrite"
                      class="btn btn-sm btn-primary ms-3"
                      type="button"
                      @click="router.push('/local-tours')"
                    >
                      {{ $t('business-orders.localTours.title') }}
                    </button>
                    <button
                      v-else-if="canWrite && bookable"
                      class="btn btn-sm btn-primary ms-3"
                      type="button"
                      @click="openBooking"
                    >
                      {{ $t('business-orders.registrations.actionBook') }}
                    </button>
                  </td>
                </tr>
              </template>
              <tr v-for="row in items" v-else :key="row.id">
                <td class="fw-600">{{ row.customerName }}</td>
                <td>{{ displayText(registrationPhoneText(row)) }}</td>
                <td>{{ row.participantCount }}</td>
                <td>
                  <span class="badge" :class="registrationStatusBadgeClass(row.status)">
                    {{ $t(registrationStatusLabelKey(row.status)) }}
                  </span>
                </td>
                <td>{{ formatDateTime(row.createdAt) }}</td>
                <td class="text-muted">{{ displayText(registrationNoteText(row)) }}</td>
                <td>
                  <button
                    v-if="canWrite"
                    class="btn btn-sm btn-outline-primary oms-action"
                    type="button"
                    :disabled="statusBusyId === row.id"
                    @click="updateStatus(row)"
                  >
                    {{ $t(registrationNextAction(row.status).labelKey) }}
                  </button>
                  <span v-else class="text-muted">{{ $t('business-orders.common.none') }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="card-body py-2 px-3 d-flex flex-wrap align-items-center gap-2">
          <span v-if="!canReadSensitivePhone && items.length > 0" class="text-muted tx-sm">
            <i class="bi bi-shield-lock me-1"></i
            >{{ $t('business-orders.registrations.maskedPhoneHint') }}
          </span>
          <span v-else-if="selectedDeparture && !bookable" class="text-muted tx-sm">
            <i class="bi bi-info-circle me-1"></i
            >{{ $t('business-orders.registrations.unbookable') }}
          </span>
          <div class="ms-auto d-flex align-items-center gap-2">
            <span class="text-muted tx-sm"
              >{{ $t('business-orders.registrations.rosterTotal') }} {{ total }}</span
            >
            <select
              class="form-select form-select-sm oms-filter-select"
              :value="String(pageSize)"
              @change="changePage(1, Number(($event.target as HTMLSelectElement).value))"
            >
              <option v-for="size in pageSizeOptions" :key="size" :value="size">{{ size }}</option>
            </select>
            <div class="btn-group btn-group-sm">
              <button
                class="btn btn-light"
                type="button"
                :disabled="loading || page <= 1"
                @click="changePage(page - 1, pageSize)"
              >
                {{ $t('business-orders.registrations.prevPage') }}
              </button>
              <button class="btn btn-light" type="button" disabled>
                {{ page }} / {{ totalPages }}
              </button>
              <button
                class="btn btn-light"
                type="button"
                :disabled="loading || page >= totalPages"
                @click="changePage(page + 1, pageSize)"
              >
                {{ $t('business-orders.registrations.nextPage') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <Modal
      v-model:open="bookingModalOpen"
      :cancel-text="$t('business-orders.common.cancel')"
      :closable="!bookingSaving"
      :confirm-loading="bookingSaving"
      :mask-closable="!bookingSaving"
      :ok-text="$t('business-orders.registrations.actionBook')"
      :title="$t('business-orders.registrations.bookingTitle')"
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
      <p v-if="selectedDeparture" class="mb-3 text-muted text-sm">
        {{ selectedDeparture.name }} · {{ selectedDeparture.departureDate }}
      </p>
      <Form layout="vertical">
        <FormItem :label="$t('business-orders.registrations.customerNameLabel')" required>
          <Input v-model:value="bookingForm.customerName" :maxlength="100" />
        </FormItem>
        <FormItem :label="$t('business-orders.registrations.phoneLabel')">
          <Input v-model:value="bookingForm.phone" :maxlength="20" />
        </FormItem>
        <FormItem :label="$t('business-orders.registrations.peopleLabel')" required>
          <InputNumber
            v-model:value="bookingForm.participantCount"
            class="w-full"
            :min="1"
            :precision="0"
          />
        </FormItem>
        <FormItem :label="$t('business-orders.registrations.noteLabel')">
          <Input v-model:value="bookingForm.note" :maxlength="500" />
        </FormItem>
      </Form>
    </Modal>
  </div>
</template>
