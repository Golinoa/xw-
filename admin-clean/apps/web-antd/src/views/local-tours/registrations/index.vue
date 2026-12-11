<script lang="ts" setup>
import type { GroupTourDeparture, GroupTourProduct } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';

import { authorizationForRole, GROUP_TOUR_STATUSES, PERMISSIONS } from '@erp/contracts';
import { Alert, Form, FormItem, Input, InputNumber, message, Modal, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

defineOptions({ name: 'LocalTourRegistrations' });

type DepartureStatus = GroupTourDeparture['status'];

/** 团期 + 它所属的产品名（契约的团期只带产品名称快照，不带 productId）。 */
interface DepartureRow {
  departure: GroupTourDeparture;
  productName: string;
}

interface BookingForm {
  customerName: string;
  departureId: string;
  departureLabel: string;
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

const loading = ref(false);
const forbidden = ref(false);
const loadFailed = ref('');
const products = ref<GroupTourProduct[]>([]);
const departures = ref<GroupTourDeparture[]>([]);

const productFilter = ref<string | undefined>(undefined);
const statusFilter = ref<DepartureStatus | undefined>(undefined);

const statusLabelKeys: Record<DepartureStatus, string> = {
  cancelled: 'business-orders.registrations.statusCancelled',
  confirmed: 'business-orders.registrations.statusConfirmed',
  full: 'business-orders.registrations.statusFull',
  open: 'business-orders.registrations.statusOpen',
};
const statusColors: Record<DepartureStatus, string> = {
  cancelled: 'default',
  confirmed: 'green',
  full: 'red',
  open: 'blue',
};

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

const productOptions = computed(() =>
  products.value.map((product) => ({ label: product.name, value: product.name })),
);

const statusOptions = computed(() =>
  GROUP_TOUR_STATUSES.map((status) => ({ label: $t(statusLabelKeys[status]), value: status })),
);

/** 团期只带产品名称，因此以名称为外键做筛选与展示。 */
const rows = computed<DepartureRow[]>(() =>
  departures.value
    .filter((departure) => {
      if (productFilter.value && departure.name !== productFilter.value) return false;
      if (statusFilter.value && departure.status !== statusFilter.value) return false;
      return true;
    })
    .map((departure) => ({
      departure,
      productName: departure.name,
    })),
);

const columns = computed(() => [
  { key: 'product', title: $t('business-orders.registrations.colProduct'), width: 220 },
  { key: 'date', title: $t('business-orders.registrations.colDate'), width: 140 },
  { key: 'status', title: $t('business-orders.registrations.colStatus'), width: 120 },
  { key: 'min', title: $t('business-orders.registrations.colMin'), width: 110 },
  { key: 'max', title: $t('business-orders.registrations.colMax'), width: 110 },
  { key: 'deadline', title: $t('business-orders.registrations.colDeadline'), width: 190 },
  { key: 'action', title: $t('business-orders.registrations.colAction'), width: 160 },
]);

function describeError(error: unknown, fallbackKey: string): string {
  if (error instanceof ApiClientError) {
    return error.message;
  }
  return $t(fallbackKey);
}

function formatDeadline(value: null | string | undefined): string {
  if (!value) return $t('business-orders.common.none');
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const pad = (input: number) => String(input).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

function isBookable(departure: GroupTourDeparture): boolean {
  return departure.status === 'open' || departure.status === 'confirmed';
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
  } catch (error) {
    if (
      error instanceof ApiClientError &&
      (error.code === 'FORBIDDEN' || error.code === 'TENANT_SCOPE_DENIED')
    ) {
      forbidden.value = true;
    }
    loadFailed.value = describeError(error, 'business-orders.registrations.loadFailed');
  } finally {
    loading.value = false;
  }
}

function openBooking(row: DepartureRow) {
  bookingForm.departureId = row.departure.id;
  bookingForm.departureLabel = `${row.productName} · ${row.departure.departureDate}`;
  bookingForm.customerName = '';
  bookingForm.phone = '';
  bookingForm.note = '';
  bookingForm.participantCount = 1;
  bookingError.value = '';
  bookingModalOpen.value = true;
}

async function submitBooking() {
  if (bookingSaving.value) return;
  bookingError.value = '';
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
        departureId: bookingForm.departureId,
        note: bookingForm.note.trim() || null,
        participantCount: bookingForm.participantCount,
        phone: bookingForm.phone.trim() || null,
      },
    });
    products.value = result.products;
    departures.value = result.departures;
    bookingModalOpen.value = false;
    message.success($t('business-orders.registrations.booked'));
  } catch (error) {
    bookingError.value = describeError(error, 'business-orders.registrations.bookFailed');
  } finally {
    bookingSaving.value = false;
  }
}

function resetFilters() {
  productFilter.value = undefined;
  statusFilter.value = undefined;
}

onMounted(load);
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

      <div class="alert alert-info d-flex align-items-start gap-2" role="alert">
        <i class="bi bi-info-circle-fill mt-1"></i>
        <div>
          <strong class="d-block">{{ $t('business-orders.registrations.gapTitle') }}</strong>
          <span>{{ $t('business-orders.registrations.gapBody') }}</span>
        </div>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <Select
              v-model:value="productFilter"
              allow-clear
              class="w-56"
              :options="productOptions"
              :placeholder="$t('business-orders.registrations.productLabel')"
              show-search
              option-filter-prop="label"
            />
            <Select
              v-model:value="statusFilter"
              allow-clear
              class="w-40"
              :options="statusOptions"
              :placeholder="$t('business-orders.registrations.colStatus')"
            />
            <button class="btn btn-sm btn-light" type="button" @click="resetFilters">
              {{ $t('business-orders.registrations.resetFilters') }}
            </button>
            <button
              class="btn btn-sm btn-light ms-auto"
              type="button"
              :disabled="loading"
              @click="load"
            >
              <i class="bi bi-arrow-clockwise me-1"></i
              >{{ $t('business-orders.registrations.refresh') }}
            </button>
          </div>
        </div>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th
                  v-for="col in columns"
                  :key="col.key"
                  :style="col.width ? { width: `${col.width }px` } : undefined"
                >
                  {{ col.title }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.departure.id">
                <td class="fw-600">{{ row.productName }}</td>
                <td>{{ row.departure.departureDate }}</td>
                <td>
                  <span
                    class="badge"
                    :class="
                      statusColors[row.departure.status] === 'green'
                        ? 'bg-success'
                        : statusColors[row.departure.status] === 'red'
                          ? 'bg-danger'
                          : statusColors[row.departure.status] === 'blue'
                            ? 'bg-primary'
                            : 'bg-secondary'
                    "
                  >
                    {{ $t(statusLabelKeys[row.departure.status]) }}
                  </span>
                </td>
                <td>{{ row.departure.minParticipants }}</td>
                <td>{{ row.departure.maxParticipants ?? $t('business-orders.common.none') }}</td>
                <td>{{ formatDeadline(row.departure.registrationDeadline) }}</td>
                <td>
                  <button
                    class="btn btn-sm btn-outline-primary oms-action"
                    type="button"
                    :disabled="!isBookable(row.departure)"
                    @click="openBooking(row)"
                  >
                    {{ $t('business-orders.registrations.actionBook') }}
                  </button>
                </td>
              </tr>
              <tr v-if="!loading && rows.length === 0">
                <td :colspan="columns.length" class="text-center text-muted py-4">
                  <i class="bi bi-inbox me-2"></i>
                  {{
                    canWrite
                      ? $t('business-orders.registrations.emptyDeparturesWritable')
                      : $t('business-orders.registrations.emptyDepartures')
                  }}
                  <button
                    v-if="canWrite"
                    class="btn btn-sm btn-primary ms-3"
                    type="button"
                    @click="router.push('/local-tours')"
                  >
                    {{ $t('business-orders.localTours.title') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="card-body py-2 px-3">
          <p v-if="rows.length > 0" class="text-muted tx-sm mb-0">
            <i class="bi bi-info-circle me-1"></i
            >{{ $t('business-orders.registrations.unbookable') }}
          </p>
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
      <p class="mb-3 text-sm text-muted">{{ bookingForm.departureLabel }}</p>
      <Form layout="vertical">
        <FormItem :label="$t('business-orders.registrations.customerNameLabel')" required
          >
<Input v-model:value="bookingForm.customerName" :maxlength="100"
        />
</FormItem>
        <FormItem :label="$t('business-orders.registrations.phoneLabel')"
          >
<Input v-model:value="bookingForm.phone" :maxlength="20"
        />
</FormItem>
        <FormItem :label="$t('business-orders.registrations.peopleLabel')" required
          >
<InputNumber
            v-model:value="bookingForm.participantCount"
            class="w-full"
            :min="1"
            :precision="0"
        />
</FormItem>
        <FormItem :label="$t('business-orders.registrations.noteLabel')"
          >
<Input v-model:value="bookingForm.note" :maxlength="500"
        />
</FormItem>
      </Form>
    </Modal>
  </div>
</template>
