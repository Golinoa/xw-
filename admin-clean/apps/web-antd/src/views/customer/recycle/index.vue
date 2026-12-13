<script lang="ts" setup>
import type { CustomerRecycleBinItem, Permission } from '@erp/contracts';

import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { InputSearch, message, Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

defineOptions({ name: 'CustomerRecycleBin' });

/**
 * 客户回收站。权限绑定 customer.restore（不是 customer.read）：能读已删除数据与能恢复
 * 是同一种能力，服务端也只认这个权限，所以整页都用它做门禁。
 *
 * 目标站在回收站里同时给「恢复」和「彻底删除」；契约只有 restoreCustomer，
 * 彻底删除按钮保留位置，点击说明缺口（backend 需补 DELETE /api/customers/:customerId/purge）。
 */
const authStore = useAuthStore();
const router = useRouter();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRestore = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_RESTORE));

const items = ref<CustomerRecycleBinItem[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref<number>(DEFAULT_PAGE_SIZE);
const keyword = ref('');
const keywordInput = ref('');
const loading = ref(true);
const loadFailed = ref('');
const busy = ref(false);
const selected = ref<Set<string>>(new Set());
const gapOpen = ref(false);
const gapTitle = ref('');
let requestSeq = 0;

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => selected.value.has(item.id)),
);

async function load() {
  if (!canRestore.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listDeletedCustomers', {
      body: {
        page: page.value,
        pageSize: pageSize.value,
        ...(keyword.value ? { keyword: keyword.value } : {}),
      },
    });
    // 快速翻页时丢弃过期响应，避免旧页数据覆盖新页。
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
    selected.value = new Set();
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customerRecycle.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    // 换公司后回到第一页：旧的筛选与页码属于上一个租户。
    keyword.value = '';
    keywordInput.value = '';
    page.value = 1;
    selected.value = new Set();
    void load();
  },
);

onMounted(load);

function submitKeyword() {
  keyword.value = keywordInput.value.trim().slice(0, 100);
  page.value = 1;
  void load();
}

function resetFilters() {
  keywordInput.value = '';
  keyword.value = '';
  page.value = 1;
  void load();
}

function changePage(nextPage: number, nextPageSize: number) {
  page.value = nextPageSize === pageSize.value ? nextPage : 1;
  pageSize.value = nextPageSize;
  void load();
}

function toggleSelect(id: string) {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function toggleSelectAll() {
  selected.value = allSelected.value ? new Set() : new Set(items.value.map((item) => item.id));
}

async function restore(item: CustomerRecycleBinItem) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('restoreCustomer', { params: { customerId: item.id } });
    message.success($t('business-resources.customerRecycle.restored', { name: item.name }));
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customerRecycle.restoreFailed'),
    );
  } finally {
    busy.value = false;
  }
}

/** 契约没有批量恢复端点：逐个 restoreCustomer 并统计失败数。 */
async function batchRestore() {
  if (busy.value || selected.value.size === 0) return;
  busy.value = true;
  let failed = 0;
  let restored = 0;
  for (const id of selected.value) {
    try {
      await authStore.api.call('restoreCustomer', { params: { customerId: id } });
      restored += 1;
    } catch {
      failed += 1;
    }
  }
  busy.value = false;
  if (failed === 0) {
    message.success($t('business-resources.customerRecycle.batchRestored', { count: restored }));
  } else {
    message.warning($t('business-resources.customerRecycle.batchPartial', { failed }));
  }
  await load();
}

function openPurgeGap(item?: CustomerRecycleBinItem) {
  gapTitle.value = item
    ? $t('business-resources.customerRecycle.purgeConfirm', { name: item.name })
    : $t('business-resources.customerRecycle.purge');
  gapOpen.value = true;
}
</script>

<template>
  <div class="target-page customer-recycle-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-trash3"></i></span>
      <div>
        <h5>{{ $t('business-resources.customerRecycle.title') }}</h5>
        <p>{{ $t('business-resources.customerRecycle.description') }}</p>
      </div>
    </div>

    <div v-if="!canRestore" class="alert alert-warning" data-testid="customer-recycle-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-resources.customerRecycle.forbidden') }}
    </div>

    <template v-else>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <button class="btn btn-sm btn-muted" type="button" @click="router.push('/customers')">
          <i class="bi bi-arrow-left me-1"></i>{{ $t('business-resources.customerRecycle.backToList') }}
        </button>
        <template v-if="selected.size > 0">
          <span class="text-muted small">
            {{ $t('business-resources.customerRecycle.selectedCount', { count: selected.size }) }}
          </span>
          <Popconfirm
            :ok-text="$t('business-resources.customerRecycle.batchRestore')"
            :title="$t('business-resources.customerRecycle.batchRestoreConfirm', { count: selected.size })"
            @confirm="batchRestore"
          >
            <button class="btn btn-sm btn-blue" type="button">
              {{ $t('business-resources.customerRecycle.batchRestore') }}
            </button>
          </Popconfirm>
          <button class="btn btn-sm btn-ored" type="button" @click="openPurgeGap()">
            {{ $t('business-resources.customerRecycle.purge') }}
          </button>
          <button class="btn btn-sm btn-outline-secondary ms-auto" type="button" @click="selected = new Set()">
            {{ $t('business-resources.customerRecycle.cancelSelection') }}
          </button>
        </template>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              :maxlength="100"
              class="w-60"
              :placeholder="$t('business-resources.customerRecycle.keywordPlaceholder')"
              @search="submitKeyword"
            />
            <button class="btn btn-sm btn-primary oms-filter-btn" type="button" @click="submitKeyword">
              <i class="bi bi-search me-1"></i>{{ $t('business-resources.customerRecycle.search') }}
            </button>
            <button class="btn btn-sm btn-muted oms-filter-btn" type="button" @click="resetFilters">
              {{ $t('business-resources.customerRecycle.reset') }}
            </button>
            <span class="text-muted tx-sm ms-auto">
              {{ $t('business-resources.customerRecycle.total', { total }) }}
            </span>
          </div>
        </div>
      </div>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <span class="small d-block">{{ $t('business-resources.customerRecycle.errorHint') }}</span>
        <button class="btn btn-sm btn-light mt-2" type="button" @click="load">
          {{ $t('business-resources.customerRecycle.retry') }}
        </button>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th style="width: 44px">
                  <input :checked="allSelected" class="form-check-input" type="checkbox" @change="toggleSelectAll" />
                </th>
                <th>{{ $t('business-resources.customerRecycle.colName') }}</th>
                <th style="width: 140px">{{ $t('business-resources.customerRecycle.colPhone') }}</th>
                <th style="width: 150px">{{ $t('business-resources.customerRecycle.colIdNumber') }}</th>
                <th style="width: 140px">{{ $t('business-resources.customerRecycle.colSource') }}</th>
                <th style="width: 150px">{{ $t('business-resources.customerRecycle.colTags') }}</th>
                <th style="width: 170px">{{ $t('business-resources.customerRecycle.colDeletedAt') }}</th>
                <th style="width: 190px">{{ $t('business-resources.customerRecycle.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in items" :key="item.id">
                <td>
                  <input :checked="selected.has(item.id)" class="form-check-input" type="checkbox" @change="toggleSelect(item.id)" />
                </td>
                <td>{{ item.name }}</td>
                <td>{{ item.phoneMasked ?? '-' }}</td>
                <td>-</td>
                <td>{{ item.sourceName ?? '-' }}</td>
                <td>
                  <span
                    v-for="tag in item.tags"
                    :key="tag.id"
                    class="badge bg-light text-dark border me-1"
                    :style="tag.color ? { color: tag.color, borderColor: tag.color } : undefined"
                  >
                    {{ tag.name }}
                  </span>
                  <span v-if="item.tags.length === 0">-</span>
                </td>
                <td>{{ formatDateTime(item.deletedAt) }}</td>
                <td>
                  <div class="d-flex flex-wrap gap-1">
                    <Popconfirm
                      :ok-text="$t('business-resources.customerRecycle.restore')"
                      :title="$t('business-resources.customerRecycle.restoreConfirm', { name: item.name })"
                      @confirm="restore(item)"
                    >
                      <button class="btn btn-sm btn-light" type="button">
                        {{ $t('business-resources.customerRecycle.restore') }}
                      </button>
                    </Popconfirm>
                    <button class="btn btn-sm btn-outline-danger" type="button" @click="openPurgeGap(item)">
                      {{ $t('business-resources.customerRecycle.purge') }}
                    </button>
                  </div>
                </td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" colspan="8">…</td>
              </tr>
              <tr v-else-if="items.length === 0">
                <td class="text-center text-muted py-4" colspan="8">
                  {{ keyword ? $t('business-resources.customerRecycle.emptyNoMatch') : $t('business-resources.customerRecycle.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="d-flex justify-content-end align-items-center gap-2 mt-3">
        <select
          class="form-select form-select-sm oms-filter-select"
          :value="String(pageSize)"
          @change="changePage(1, Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="size in pageSizeOptions" :key="size" :value="size">{{ size }}</option>
        </select>
        <div class="btn-group btn-group-sm">
          <button class="btn btn-light" type="button" :disabled="page <= 1" @click="changePage(page - 1, pageSize)">
            <i class="bi bi-chevron-left"></i>
          </button>
          <button class="btn btn-light" type="button" disabled>{{ page }} / {{ totalPages }}</button>
          <button class="btn btn-light" type="button" :disabled="page >= totalPages" @click="changePage(page + 1, pageSize)">
            <i class="bi bi-chevron-right"></i>
          </button>
        </div>
      </div>

      <p class="text-muted small mt-2 mb-0">{{ $t('business-resources.customerRecycle.gapFields') }}</p>
    </template>

    <Modal :footer="null" :open="gapOpen" :title="$t('business-resources.customerRecycle.purgeGapTitle')" @update:open="gapOpen = $event">
      <p class="small mb-0">{{ $t('business-resources.customerRecycle.noPurgeNotice') }}</p>
      <p v-if="gapTitle" class="text-muted small mb-0 mt-2">{{ gapTitle }}</p>
      <div class="d-flex justify-content-end mt-3">
        <button class="btn btn-sm btn-muted" type="button" @click="gapOpen = false">
          {{ $t('business-resources.customerRecycle.cancel') }}
        </button>
      </div>
    </Modal>
  </div>
</template>
