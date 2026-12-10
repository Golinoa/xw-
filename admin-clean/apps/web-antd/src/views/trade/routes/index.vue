<script lang="ts" setup>
import type { Permission, TourRoute } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { InputSearch, message, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { displayText } from '../display';
import RouteFormModal from './route-form-modal.vue';

defineOptions({ name: 'TradeRoutes' });

const authStore = useAuthStore();

const keywordInput = ref('');
const items = ref<TourRoute[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const formOpen = ref(false);
const editing = ref<null | TourRoute>(null);
const busyId = ref<null | string>(null);

const filters = reactive({
  activeOnly: false,
  keyword: '',
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE as number,
});

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_WRITE));

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

async function load() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listRoutes', {
      body: {
        page: filters.page,
        pageSize: filters.pageSize,
        ...(filters.keyword ? { keyword: filters.keyword } : {}),
        ...(filters.activeOnly ? { activeOnly: 'true' } : {}),
      },
    });
    items.value = result.items;
    total.value = result.total;
  } catch (error) {
    items.value = [];
    total.value = 0;
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('shell.tourRoutes.loadFailed');
  } finally {
    loading.value = false;
  }
}

function search() {
  filters.keyword = keywordInput.value.trim();
  filters.page = 1;
  void load();
}

function resetKeyword() {
  keywordInput.value = '';
  filters.keyword = '';
  filters.page = 1;
  void load();
}

function changePage(nextPage: number, nextPageSize: number) {
  filters.page = nextPageSize === filters.pageSize ? nextPage : 1;
  filters.pageSize = nextPageSize;
  void load();
}

function openCreate() {
  editing.value = null;
  formOpen.value = true;
}

function openEdit(route: TourRoute) {
  editing.value = route;
  formOpen.value = true;
}

async function onSaved(route: TourRoute) {
  message.success(
    editing.value
      ? $t('shell.tourRoutes.updated', { name: route.name })
      : $t('shell.tourRoutes.created', { name: route.name }),
  );
  editing.value = null;
  await load();
}

async function toggleActive(route: TourRoute) {
  if (busyId.value) return;
  busyId.value = route.id;
  try {
    await authStore.api.call('updateRoute', {
      body: { isActive: !route.isActive },
      params: { routeId: route.id },
    });
    message.success(
      route.isActive ? $t('shell.tourRoutes.disabled') : $t('shell.tourRoutes.enabled'),
    );
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError ? error.message : $t('shell.tourRoutes.actionFailed'),
    );
  } finally {
    busyId.value = null;
  }
}

/** 删除不做引用阻断：订单存的是线路名称快照，删掉主数据不影响历史订单。 */
async function remove(route: TourRoute) {
  if (busyId.value) return;
  busyId.value = route.id;
  try {
    await authStore.api.call('deleteRoute', { params: { routeId: route.id } });
    message.success($t('shell.tourRoutes.deleted'));
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError ? error.message : $t('shell.tourRoutes.deleteFailed'),
    );
  } finally {
    busyId.value = null;
  }
}

onMounted(load);
</script>

<template>
  <div class="target-page routes-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-signpost-split"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.tourRoutes') }}</h5>
        <p class="mb-0">{{ $t('shell.tourRoutes.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="routes-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('shell.tourRoutes.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-card mb-3">
        <div class="card-body py-2 px-3">
          <p class="text-muted tx-sm mb-0">{{ $t('shell.tourRoutes.note') }}</p>
        </div>
      </div>
      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-60"
              :placeholder="$t('shell.tourRoutes.keywordPlaceholder')"
              @search="search"
            />
            <label class="d-inline-flex align-items-center gap-1 tx-sm mb-0">
              <input type="checkbox" v-model="filters.activeOnly" @change="search" />
              {{ $t('shell.tourRoutes.activeOnly') }}
            </label>
            <button class="btn btn-sm btn-light" type="button" @click="resetKeyword">
              {{ $t('shell.tourRoutes.reset') }}
            </button>
            <span class="text-muted tx-sm">{{ $t('shell.tourRoutes.total', { total }) }}</span>
            <button
              v-if="canWrite"
              class="btn btn-sm btn-primary ms-auto"
              type="button"
              @click="openCreate"
            >
              <i class="bi bi-plus-lg me-1"></i>{{ $t('shell.tourRoutes.create') }}
            </button>
          </div>
          <p v-if="loadFailed" class="text-danger small mt-2 mb-0" role="alert">{{ loadFailed }}</p>
        </div>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th>{{ $t('shell.tourRoutes.colName') }}</th>
                <th style="width: 130px">{{ $t('shell.tourRoutes.colType') }}</th>
                <th style="width: 110px">{{ $t('shell.tourRoutes.colRegion') }}</th>
                <th style="width: 100px">{{ $t('shell.tourRoutes.colDepartureCity') }}</th>
                <th class="text-end" style="width: 70px">{{ $t('shell.tourRoutes.colDays') }}</th>
                <th style="width: 90px">{{ $t('shell.tourRoutes.colStatus') }}</th>
                <th style="width: 210px">{{ $t('shell.tourRoutes.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in items" :key="item.id">
                <td>{{ item.name }}</td>
                <td>
                  {{ displayText(item.routeType) }}
                  <span v-if="item.isSelfGroup" class="badge bg-primary ms-1">{{
                    $t('shell.tourRoutes.selfGroupTag')
                  }}</span>
                </td>
                <td>{{ displayText(item.region) }}</td>
                <td>{{ displayText(item.departureCity) }}</td>
                <td class="text-end">{{ item.days ?? '—' }}</td>
                <td>
                  <span class="badge" :class="item.isActive ? 'bg-success' : 'bg-secondary'">
                    {{
                      item.isActive
                        ? $t('shell.tourRoutes.statusActive')
                        : $t('shell.tourRoutes.statusDisabled')
                    }}
                  </span>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(item)">
                      {{ $t('shell.tourRoutes.edit') }}
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      type="button"
                      :disabled="busyId === item.id"
                      @click="toggleActive(item)"
                    >
                      {{
                        item.isActive
                          ? $t('shell.tourRoutes.disable')
                          : $t('shell.tourRoutes.enable')
                      }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('shell.tourRoutes.delete')"
                      :title="$t('shell.tourRoutes.deleteConfirm')"
                      @confirm="remove(item)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('shell.tourRoutes.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">{{ $t('shell.tourRoutes.readOnly') }}</span>
                </td>
              </tr>
              <tr v-if="items.length === 0 && !loading">
                <td colspan="7" class="text-center text-muted py-4">
                  {{
                    canWrite ? $t('shell.tourRoutes.emptyWritable') : $t('shell.tourRoutes.empty')
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="total > 0" class="d-flex justify-content-end align-items-center gap-2 p-3">
          <select
            class="form-select form-select-sm oms-filter-select flex-grow-0"
            style="width: 96px; min-width: 96px"
            :value="filters.pageSize"
            @change="changePage(1, Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="size in pageSizeOptions" :key="size" :value="Number(size)">
              {{ size }}
            </option>
          </select>
          <div class="btn-group btn-group-sm">
            <button
              class="btn btn-light"
              type="button"
              :disabled="filters.page <= 1"
              @click="changePage(filters.page - 1, filters.pageSize)"
            >
              <i class="bi bi-chevron-left"></i>
            </button>
            <button
              v-for="n in Math.min(Math.ceil(total / filters.pageSize), 12)"
              :key="n"
              class="btn"
              :class="n === filters.page ? 'btn-primary' : 'btn-light'"
              type="button"
              @click="changePage(n, filters.pageSize)"
            >
              {{ n }}
            </button>
            <button
              class="btn btn-light"
              type="button"
              :disabled="filters.page >= Math.ceil(total / filters.pageSize)"
              @click="changePage(filters.page + 1, filters.pageSize)"
            >
              <i class="bi bi-chevron-right"></i>
            </button>
          </div>
        </div>
      </div>
    </template>
    <RouteFormModal v-model:open="formOpen" :route="editing" @saved="onSaved" />
  </div>
</template>
