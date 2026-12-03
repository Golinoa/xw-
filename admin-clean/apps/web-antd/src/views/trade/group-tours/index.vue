<script lang="ts" setup>
import type { GroupTourDeparture, GroupTourProduct } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Input,
  InputNumber,
  message,
  Modal,
  Select,
  Space,
  Table,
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
    ? products.value.find((item) => item.name === departure.name)?.id ?? ''
    : products.value[0]?.id ?? '';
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
    errorText.value = error instanceof ApiClientError ? error.message : $t('shell.groupTours.saveFailed');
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
    errorText.value = error instanceof ApiClientError ? error.message : $t('shell.groupTours.saveFailed');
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
    errorText.value = error instanceof ApiClientError ? error.message : $t('shell.groupTours.saveFailed');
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
  <Page :title="$t('shell.groupTours.title')">
    <Alert v-if="errorText" type="error" :message="errorText" class="mb-4" />

    <Card :title="$t('shell.groupTours.productsTitle')">
      <template v-if="canWrite" #extra>
        <Button type="primary" @click="openProduct()">{{ $t('shell.groupTours.addProduct') }}</Button>
      </template>
      <Table
        :columns="[
          { dataIndex: 'name', key: 'name', title: $t('shell.groupTours.name') },
          { dataIndex: 'routeSummary', key: 'routeSummary', title: $t('shell.groupTours.route') },
          { dataIndex: 'price', key: 'price', title: $t('shell.groupTours.price') },
          { key: 'action', title: $t('shell.common.action') },
        ]"
        :data-source="products"
        :loading="loading"
        :pagination="false"
        row-key="id"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'price'">{{ formatMoney(record.price) }}</template>
          <template v-else-if="column.key === 'action' && canWrite">
            <Button size="small" type="link" @click="openProduct(record as GroupTourProduct)">
              {{ $t('shell.common.edit') }}
            </Button>
          </template>
        </template>
      </Table>
    </Card>

    <Card :title="$t('shell.groupTours.departuresTitle')" class="mt-4">
      <template v-if="canWrite" #extra>
        <Button type="primary" @click="openDeparture()">{{ $t('shell.groupTours.addDeparture') }}</Button>
      </template>
      <Table
        :columns="[
          { dataIndex: 'name', key: 'name', title: $t('shell.groupTours.product') },
          { dataIndex: 'departureDate', key: 'departureDate', title: $t('shell.groupTours.date') },
          { dataIndex: 'minParticipants', key: 'minParticipants', title: $t('shell.groupTours.minPeople') },
          { dataIndex: 'registrationDeadline', key: 'deadline', title: $t('shell.groupTours.deadline') },
          { dataIndex: 'status', key: 'status', title: $t('shell.groupTours.status') },
          { key: 'action', title: $t('shell.common.action') },
        ]"
        :data-source="departures"
        :loading="loading"
        :pagination="false"
        row-key="id"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'status'">
            <Tag :color="statusColors[(record as GroupTourDeparture).status]">
              {{ $t(statusKeys[(record as GroupTourDeparture).status]) }}
            </Tag>
          </template>
          <template v-else-if="column.key === 'action'">
            <Space>
              <Button size="small" type="link" @click="openBooking(record as GroupTourDeparture)">
                {{ $t('shell.groupTours.book') }}
              </Button>
              <Button v-if="canWrite" size="small" type="link" @click="openDeparture(record as GroupTourDeparture)">
                {{ $t('shell.common.edit') }}
              </Button>
            </Space>
          </template>
        </template>
      </Table>
    </Card>

    <Modal v-model:open="productOpen" :title="$t('shell.groupTours.addProduct')" @ok="saveProduct">
      <Input v-model:value="productForm.name" :placeholder="$t('shell.groupTours.name')" class="mb-2" />
      <Input v-model:value="productForm.routeSummary" :placeholder="$t('shell.groupTours.route')" class="mb-2" />
      <InputNumber v-model:value="productForm.price" :min="0" class="w-full" :placeholder="$t('shell.groupTours.price')" />
    </Modal>

    <Modal v-model:open="departureOpen" :title="$t('shell.groupTours.addDeparture')" @ok="saveDeparture">
      <Select v-model:value="departureForm.productId" class="mb-2 w-full">
        <SelectOption v-for="product in products" :key="product.id" :value="product.id">{{ product.name }}</SelectOption>
      </Select>
      <DatePicker v-model:value="departureForm.departureDate" class="mb-2 w-full" :disabled="departureForm.departureId !== null" />
      <InputNumber v-model:value="departureForm.minParticipants" :min="1" class="mb-2 w-full" :placeholder="$t('shell.groupTours.minPeople')" />
      <InputNumber v-model:value="departureForm.maxParticipants" :min="1" class="mb-2 w-full" :placeholder="$t('shell.groupTours.maxPeople')" />
      <DatePicker v-model:value="departureForm.registrationDeadline" class="mb-2 w-full" show-time :placeholder="$t('shell.groupTours.deadline')" />
      <Select v-model:value="departureForm.status" class="w-full">
        <SelectOption v-for="item in ['cancelled', 'confirmed', 'full', 'open']" :key="item" :value="item">
          {{ $t(statusKeys[item as GroupTourDeparture['status']]) }}
        </SelectOption>
      </Select>
    </Modal>

    <Modal v-model:open="bookingOpen" :title="$t('shell.groupTours.book')" @ok="submitBooking">
      <Input v-model:value="bookingForm.customerName" class="mb-2" :placeholder="$t('shell.groupTours.customerName')" />
      <Input v-model:value="bookingForm.phone" class="mb-2" :placeholder="$t('shell.groupTours.phone')" />
      <InputNumber v-model:value="bookingForm.participantCount" :min="1" class="mb-2 w-full" :placeholder="$t('shell.groupTours.people')" />
      <Input v-model:value="bookingForm.note" :placeholder="$t('shell.groupTours.note')" />
    </Modal>
  </Page>
</template>
