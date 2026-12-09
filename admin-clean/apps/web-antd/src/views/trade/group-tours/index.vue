<script lang="ts" setup>
import type { GroupTourDeparture, GroupTourProduct } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Button,
  DatePicker,
  Input,
  InputNumber,
  message,
  Modal,
  Select,
  Tag,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

const authStore = useAuthStore();
const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));

const loading = ref(false);
const errorText = ref('');
const products = ref<GroupTourProduct[]>([]);
const departures = ref<GroupTourDeparture[]>([]);

const productOpen = ref(false);
const productForm = reactive({
  isActive: true,
  name: '',
  price: 0,
  productId: null as null | string,
  routeSummary: '',
});

const departureOpen = ref(false);
const departureForm = reactive({
  departureDate: undefined as string | undefined,
  departureId: null as null | string,
  maxParticipants: undefined as number | undefined,
  minParticipants: 1,
  productId: '',
  registrationDeadline: undefined as string | undefined,
  status: 'open' as GroupTourDeparture['status'],
});

const bookingOpen = ref(false);
const bookingForm = reactive({
  customerName: '',
  departureId: '',
  note: '',
  participantCount: 1,
  phone: '',
});

const statusColors: Record<GroupTourDeparture['status'], string> = {
  cancelled: 'default',
  confirmed: 'green',
  full: 'red',
  open: 'blue',
};
const statusKeys: Record<GroupTourDeparture['status'], string> = {
  cancelled: 'shell.groupTours.statusCancelled',
  confirmed: 'shell.groupTours.statusConfirmed',
  full: 'shell.groupTours.statusFull',
  open: 'shell.groupTours.statusOpen',
};

async function load() {
  loading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('listGroupTours');
    products.value = result.products;
    departures.value = result.departures;
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('shell.groupTours.loadFailed');
  } finally {
    loading.value = false;
  }
}

function openProduct(product?: GroupTourProduct) {
  productForm.productId = product?.id ?? null;
  productForm.name = product?.name ?? '';
  productForm.routeSummary = product?.routeSummary ?? '';
  productForm.price = product?.price ?? 0;
  productForm.isActive = product?.isActive ?? true;
  productOpen.value = true;
}

function openDeparture(departure?: GroupTourDeparture) {
  departureForm.departureId = departure?.id ?? null;
  departureForm.productId = departure
    ? (products.value.find((item) => item.name === departure.name)?.id ?? '')
    : (products.value[0]?.id ?? '');
  departureForm.departureDate = departure?.departureDate;
  departureForm.minParticipants = departure?.minParticipants ?? 1;
  departureForm.maxParticipants = departure?.maxParticipants ?? undefined;
  departureForm.registrationDeadline = departure?.registrationDeadline ?? undefined;
  departureForm.status = departure?.status ?? 'open';
  departureOpen.value = true;
}

async function saveProduct() {
  try {
    const result = await authStore.api.call('upsertGroupTourProduct', {
      body: {
        isActive: productForm.isActive,
        name: productForm.name,
        price: productForm.price,
        productId: productForm.productId,
        routeSummary: productForm.routeSummary || null,
      },
    });
    products.value = result.products;
    departures.value = result.departures;
    productOpen.value = false;
    message.success($t('shell.groupTours.saved'));
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('shell.groupTours.saveFailed');
  }
}

async function saveDeparture() {
  try {
    const result = await authStore.api.call('upsertGroupTourDeparture', {
      body: {
        departureDate: departureForm.departureDate,
        departureId: departureForm.departureId,
        maxParticipants: departureForm.maxParticipants,
        minParticipants: departureForm.minParticipants,
        productId: departureForm.productId,
        registrationDeadline: departureForm.registrationDeadline,
        status: departureForm.status,
      },
    });
    products.value = result.products;
    departures.value = result.departures;
    departureOpen.value = false;
    message.success($t('shell.groupTours.saved'));
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('shell.groupTours.saveFailed');
  }
}

async function submitBooking() {
  try {
    const result = await authStore.api.call('createGroupTourBooking', {
      body: {
        customerName: bookingForm.customerName,
        departureId: bookingForm.departureId,
        note: bookingForm.note || null,
        participantCount: bookingForm.participantCount,
        phone: bookingForm.phone || null,
      },
    });
    products.value = result.products;
    departures.value = result.departures;
    bookingOpen.value = false;
    message.success($t('shell.groupTours.booked'));
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('shell.groupTours.saveFailed');
  }
}

function openBooking(departure: GroupTourDeparture) {
  bookingForm.departureId = departure.id;
  bookingForm.customerName = '';
  bookingForm.phone = '';
  bookingForm.note = '';
  bookingForm.participantCount = 1;
  bookingOpen.value = true;
}

onMounted(load);
</script>

<template>
  <div class="target-page group-tours-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.groupTours.title') }}</h5>
      <p class="mb-0">{{ $t('shell.groupTours.description') }}</p>
    </div>

    <div v-if="errorText" class="alert alert-danger" role="alert">
      <i class="bi bi-x-circle me-2"></i>{{ errorText }}
    </div>

    <div class="card oms-card">
      <div class="card-body">
        <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
          <h6 class="mb-0">{{ $t('shell.groupTours.productsTitle') }}</h6>
          <Button
            v-if="canWrite"
            class="ms-auto"
            size="small"
            type="primary"
            @click="openProduct()"
          >
            {{ $t('shell.groupTours.addProduct') }}
          </Button>
        </div>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th>{{ $t('shell.groupTours.name') }}</th>
                <th>{{ $t('shell.groupTours.route') }}</th>
                <th style="width: 160px">{{ $t('shell.groupTours.price') }}</th>
                <th style="width: 120px">{{ $t('shell.common.action') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="product in products" :key="product.id">
                <td>{{ product.name }}</td>
                <td>{{ product.routeSummary || '—' }}</td>
                <td>{{ formatMoney(product.price) }}</td>
                <td>
                  <Button v-if="canWrite" size="small" type="link" @click="openProduct(product)">
                    {{ $t('shell.common.edit') }}
                  </Button>
                  <span v-else class="text-muted">—</span>
                </td>
              </tr>
              <tr v-if="products.length === 0">
                <td class="text-center text-muted py-5" colspan="4">
                  {{ loading ? $t('common.loading') : $t('common.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card oms-card mt-3">
      <div class="card-body">
        <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
          <h6 class="mb-0">{{ $t('shell.groupTours.departuresTitle') }}</h6>
          <Button
            v-if="canWrite"
            class="ms-auto"
            size="small"
            type="primary"
            @click="openDeparture()"
          >
            {{ $t('shell.groupTours.addDeparture') }}
          </Button>
        </div>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th>{{ $t('shell.groupTours.product') }}</th>
                <th style="width: 150px">{{ $t('shell.groupTours.date') }}</th>
                <th style="width: 110px">{{ $t('shell.groupTours.minPeople') }}</th>
                <th style="width: 180px">{{ $t('shell.groupTours.deadline') }}</th>
                <th style="width: 110px">{{ $t('shell.groupTours.status') }}</th>
                <th style="width: 160px">{{ $t('shell.common.action') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="departure in departures" :key="departure.id">
                <td>{{ departure.name }}</td>
                <td>{{ departure.departureDate || '—' }}</td>
                <td>{{ departure.minParticipants }}</td>
                <td>{{ departure.registrationDeadline || '—' }}</td>
                <td>
                  <Tag :color="statusColors[departure.status]">
                    {{ $t(statusKeys[departure.status]) }}
                  </Tag>
                </td>
                <td>
                  <Button size="small" type="link" @click="openBooking(departure)">
                    {{ $t('shell.groupTours.book') }}
                  </Button>
                  <Button
                    v-if="canWrite"
                    size="small"
                    type="link"
                    @click="openDeparture(departure)"
                  >
                    {{ $t('shell.common.edit') }}
                  </Button>
                </td>
              </tr>
              <tr v-if="departures.length === 0">
                <td class="text-center text-muted py-5" colspan="6">
                  {{ loading ? $t('common.loading') : $t('common.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <Modal v-model:open="productOpen" :title="$t('shell.groupTours.addProduct')" @ok="saveProduct">
      <Input
        v-model:value="productForm.name"
        :placeholder="$t('shell.groupTours.name')"
        class="mb-2"
      />
      <Input
        v-model:value="productForm.routeSummary"
        :placeholder="$t('shell.groupTours.route')"
        class="mb-2"
      />
      <InputNumber
        v-model:value="productForm.price"
        :min="0"
        class="w-100"
        :placeholder="$t('shell.groupTours.price')"
      />
    </Modal>

    <Modal
      v-model:open="departureOpen"
      :title="$t('shell.groupTours.addDeparture')"
      @ok="saveDeparture"
    >
      <Select v-model:value="departureForm.productId" class="mb-2 w-100">
        <SelectOption v-for="product in products" :key="product.id" :value="product.id">
          {{ product.name }}
        </SelectOption>
      </Select>
      <DatePicker
        v-model:value="departureForm.departureDate"
        class="mb-2 w-100"
        :disabled="departureForm.departureId !== null"
      />
      <InputNumber
        v-model:value="departureForm.minParticipants"
        :min="1"
        class="mb-2 w-100"
        :placeholder="$t('shell.groupTours.minPeople')"
      />
      <InputNumber
        v-model:value="departureForm.maxParticipants"
        :min="1"
        class="mb-2 w-100"
        :placeholder="$t('shell.groupTours.maxPeople')"
      />
      <DatePicker
        v-model:value="departureForm.registrationDeadline"
        class="mb-2 w-100"
        show-time
        :placeholder="$t('shell.groupTours.deadline')"
      />
      <Select v-model:value="departureForm.status" class="w-100">
        <SelectOption
          v-for="item in ['cancelled', 'confirmed', 'full', 'open']"
          :key="item"
          :value="item"
        >
          {{ $t(statusKeys[item as GroupTourDeparture['status']]) }}
        </SelectOption>
      </Select>
    </Modal>

    <Modal v-model:open="bookingOpen" :title="$t('shell.groupTours.book')" @ok="submitBooking">
      <Input
        v-model:value="bookingForm.customerName"
        class="mb-2"
        :placeholder="$t('shell.groupTours.customerName')"
      />
      <Input
        v-model:value="bookingForm.phone"
        class="mb-2"
        :placeholder="$t('shell.groupTours.phone')"
      />
      <InputNumber
        v-model:value="bookingForm.participantCount"
        :min="1"
        class="mb-2 w-100"
        :placeholder="$t('shell.groupTours.people')"
      />
      <Input v-model:value="bookingForm.note" :placeholder="$t('shell.groupTours.note')" />
    </Modal>
  </div>
</template>
