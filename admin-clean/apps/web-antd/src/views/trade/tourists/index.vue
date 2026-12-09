<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { authorizationForRole, DEFAULT_PAGE_SIZE, PERMISSIONS } from '@erp/contracts';
import { Select } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import TouristRosterSection from '../order/tourist-roster-section.vue';

defineOptions({ name: 'TradeTourists' });

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));

const orderOptions = ref<{ label: string; value: string }[]>([]);
const selectedOrderId = ref<string | undefined>(undefined);
const selectedLabel = ref('');
const loading = ref(true);
const loadFailed = ref('');
const refreshing = ref(false);

async function loadOrders() {
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listOrders', {
      body: { order: 'desc', page: 1, pageSize: DEFAULT_PAGE_SIZE, sort: 'createdAt' },
    });
    orderOptions.value = result.items.map((item) => ({
      label: `${item.orderNumber} · ${item.customerName}`,
      value: item.id,
    }));
    // 默认选中第一单：独立页一进来就能看到名单，不用先点一次。
    if (!selectedOrderId.value && orderOptions.value.length > 0) {
      selectedOrderId.value = orderOptions.value[0]!.value;
      selectedLabel.value = orderOptions.value[0]!.label;
    }
  } catch {
    orderOptions.value = [];
    loadFailed.value = $t('shell.tourists.orderListFailed');
  } finally {
    loading.value = false;
  }
}

async function searchOrders(keyword: string) {
  refreshing.value = true;
  try {
    const result = await authStore.api.call('listOrders', {
      body: {
        order: 'desc',
        page: 1,
        pageSize: DEFAULT_PAGE_SIZE,
        sort: 'createdAt',
        ...(keyword ? { keyword } : {}),
      },
    });
    orderOptions.value = result.items.map((item) => ({
      label: `${item.orderNumber} · ${item.customerName}`,
      value: item.id,
    }));
  } catch {
    orderOptions.value = [];
  } finally {
    refreshing.value = false;
  }
}

function onChange(value: unknown) {
  selectedOrderId.value = typeof value === 'string' && value ? value : undefined;
  selectedLabel.value =
    orderOptions.value.find((item) => item.value === selectedOrderId.value)?.label ?? '';
}

onMounted(() => {
  if (canRead.value) void loadOrders();
});
</script>
<template>
  <div class="target-page tourists-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-people"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.tourists') }}</h5>
        <p class="mb-0">{{ $t('shell.tourists.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="tourists-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('shell.tourists.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <p v-if="loadFailed" class="text-danger small mb-2" role="alert">{{ loadFailed }}</p>
          <div class="d-flex flex-wrap align-items-center gap-2">
            <label class="tx-sm mb-0">{{ $t('shell.tourists.selectOrder') }}</label>
            <Select
              :filter-option="false"
              :loading="loading || refreshing"
              :options="orderOptions"
              :placeholder="$t('shell.tourists.selectOrderPlaceholder')"
              :value="selectedOrderId"
              class="w-96"
              show-search
              @change="onChange"
              @search="searchOrders"
            />
            <span v-if="selectedLabel" class="text-muted tx-sm">{{ selectedLabel }}</span>
          </div>
        </div>
      </div>

      <div class="card oms-list-card">
        <div class="card-body py-3">
          <div v-if="!selectedOrderId" class="text-center text-muted py-5">
            <i class="bi bi-people d-block fs-2 mb-2"></i>{{ $t('shell.tourists.noOrderSelected') }}
          </div>
          <TouristRosterSection
            v-else
            :can-write="canWrite"
            :order-id="selectedOrderId"
            :show-title="false"
          />
        </div>
      </div>
    </template>
  </div>
</template>
