<script lang="ts" setup>
import type { Permission, Supplier } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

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

import AttachmentPanel from '../../finance/attachment-panel.vue';
import { displayText, SUPPLIER_SETTLEMENT_LABEL_KEYS, SUPPLIER_TYPE_LABEL_KEYS } from '../display';
import SupplierFormModal from './supplier-form-modal.vue';

defineOptions({ name: 'TradeSuppliers' });

const authStore = useAuthStore();

const keywordInput = ref('');
const keyword = ref('');
const page = ref(1);
const pageSize = ref<number>(DEFAULT_PAGE_SIZE);

const items = ref<Supplier[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const formOpen = ref(false);
const editing = ref<null | Supplier>(null);
const busyId = ref<null | string>(null);

const imageOpen = ref(false);
const imageFor = ref<null | string>(null);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.SUPPLIER_READ));
/** 隐藏入口只影响体验：服务端仍按 supplier.write 独立校验。 */
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.SUPPLIER_WRITE));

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
    const result = await authStore.api.call('listSuppliers', {
      body: {
        order: 'desc',
        page: page.value,
        pageSize: pageSize.value,
        sort: 'createdAt',
        ...(keyword.value ? { keyword: keyword.value } : {}),
      },
    });
    items.value = result.items;
    total.value = result.total;
  } catch (error) {
    items.value = [];
    total.value = 0;
    // 失败不等于空列表：必须让用户看到「没加载成功」而不是「没有供应商」。
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('shell.suppliers.loadFailed');
  } finally {
    loading.value = false;
  }
}

function submitKeyword() {
  keyword.value = keywordInput.value.trim();
  page.value = 1;
  void load();
}

function resetKeyword() {
  keywordInput.value = '';
  keyword.value = '';
  page.value = 1;
  void load();
}

function changePage(nextPage: number, nextPageSize: number) {
  // 改每页条数后原页码会失效，统一回到第一页。
  page.value = nextPageSize === pageSize.value ? nextPage : 1;
  pageSize.value = nextPageSize;
  void load();
}

function openCreate() {
  editing.value = null;
  formOpen.value = true;
}

function openEdit(supplier: Supplier) {
  editing.value = supplier;
  formOpen.value = true;
}

async function onSaved(supplier: Supplier) {
  message.success(
    editing.value
      ? $t('shell.suppliers.updated', { name: supplier.name })
      : $t('shell.suppliers.created', { name: supplier.name }),
  );
  // 新建的排在最前面（按 createdAt 倒序），回到第一页才看得见。
  if (!editing.value) page.value = 1;
  editing.value = null;
  await load();
}

/** 停用不删数据：历史应付行还要靠它出对账单。 */
async function toggleActive(supplier: Supplier) {
  if (busyId.value) return;
  busyId.value = supplier.id;
  try {
    await authStore.api.call('updateSupplier', {
      body: { isActive: !supplier.isActive },
      params: { supplierId: supplier.id },
    });
    message.success(
      supplier.isActive ? $t('shell.suppliers.disabled') : $t('shell.suppliers.enabled'),
    );
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError ? error.message : $t('shell.suppliers.actionFailed'),
    );
  } finally {
    busyId.value = null;
  }
}

/**
 * 删除只对「没被应付行引用」的供应商可行。
 *
 * 被引用时服务端回 409 OBJECT_REFERENCED，必须把「不能删」与「删失败」分开说：
 * 前者要用户去停用，后者只需重试。
 */
async function remove(supplier: Supplier) {
  if (busyId.value) return;
  busyId.value = supplier.id;
  try {
    await authStore.api.call('deleteSupplier', { params: { supplierId: supplier.id } });
    message.success($t('shell.suppliers.deleted', { name: supplier.name }));
    await load();
  } catch (error) {
    if (error instanceof ApiClientError && error.code === 'OBJECT_REFERENCED') {
      message.warning($t('shell.suppliers.referenced'));
    } else {
      message.error(
        error instanceof ApiClientError ? error.message : $t('shell.suppliers.deleteFailed'),
      );
    }
  } finally {
    busyId.value = null;
  }
}

onMounted(load);
</script>

<template>
  <div class="target-page suppliers-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-buildings"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.suppliers') }}</h5>
        <p class="mb-0">{{ $t('shell.suppliers.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="suppliers-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('shell.suppliers.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-70"
              :placeholder="$t('shell.suppliers.keywordPlaceholder')"
              @search="submitKeyword"
            />
            <button class="btn btn-sm btn-light" type="button" @click="resetKeyword">
              {{ $t('shell.suppliers.reset') }}
            </button>
            <span class="text-muted tx-sm">{{ $t('shell.suppliers.total', { total }) }}</span>
            <button
              v-if="canWrite"
              class="btn btn-sm btn-primary ms-auto"
              type="button"
              @click="openCreate"
            >
              <i class="bi bi-plus-lg me-1"></i>{{ $t('shell.suppliers.create') }}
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
                <th>{{ $t('shell.suppliers.colName') }}</th>
                <th style="width: 100px">{{ $t('shell.suppliers.colType') }}</th>
                <th style="width: 120px">{{ $t('shell.suppliers.colContact') }}</th>
                <th style="width: 150px">{{ $t('shell.suppliers.colPhone') }}</th>
                <th style="width: 110px">{{ $t('shell.suppliers.colSettlement') }}</th>
                <th style="width: 90px">{{ $t('shell.suppliers.colStatus') }}</th>
                <th style="width: 170px">{{ $t('shell.suppliers.colCreatedAt') }}</th>
                <th style="width: 100px">{{ $t('shell.suppliers.colImages') }}</th>
                <th style="width: 210px">{{ $t('shell.suppliers.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="supplier in items" :key="supplier.id">
                <td>{{ supplier.name }}</td>
                <td>{{ $t(SUPPLIER_TYPE_LABEL_KEYS[supplier.type] ?? '') || supplier.type }}</td>
                <td>{{ displayText(supplier.contactName) }}</td>
                <td>{{ displayText(supplier.phone) }}</td>
                <td>{{ $t(SUPPLIER_SETTLEMENT_LABEL_KEYS[supplier.settlement]) }}</td>
                <td>
                  <span class="badge" :class="supplier.isActive ? 'bg-success' : 'bg-secondary'">
                    {{
                      supplier.isActive
                        ? $t('shell.suppliers.statusActive')
                        : $t('shell.suppliers.statusDisabled')
                    }}
                  </span>
                </td>
                <td>{{ formatDateTime(supplier.createdAt) }}</td>
                <td>
                  <button
                    class="btn btn-sm btn-link p-0"
                    type="button"
                    @click="
                      imageFor = supplier.id;
                      imageOpen = true;
                    "
                  >
                    {{ $t('shell.suppliers.viewImages') }}
                  </button>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(supplier)">
                      {{ $t('shell.suppliers.edit') }}
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      type="button"
                      :disabled="busyId === supplier.id"
                      @click="toggleActive(supplier)"
                    >
                      {{
                        supplier.isActive
                          ? $t('shell.suppliers.disable')
                          : $t('shell.suppliers.enable')
                      }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('shell.suppliers.delete')"
                      :title="$t('shell.suppliers.deleteConfirm')"
                      @confirm="remove(supplier)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('shell.suppliers.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">{{ $t('shell.suppliers.readOnly') }}</span>
                </td>
              </tr>
              <tr v-if="items.length === 0 && !loading">
                <td colspan="9" class="text-center text-muted py-4">
                  {{ canWrite ? $t('shell.suppliers.emptyWritable') : $t('shell.suppliers.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="total > 0" class="d-flex justify-content-end align-items-center gap-2 p-3">
          <select
            class="form-select form-select-sm oms-filter-select flex-grow-0"
            style="width: 96px; min-width: 96px"
            :value="pageSize"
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
              :disabled="page <= 1"
              @click="changePage(page - 1, pageSize)"
            >
              <i class="bi bi-chevron-left"></i>
            </button>
            <button
              v-for="n in Math.min(Math.ceil(total / pageSize), 12)"
              :key="n"
              class="btn"
              :class="n === page ? 'btn-primary' : 'btn-light'"
              type="button"
              @click="changePage(n, pageSize)"
            >
              {{ n }}
            </button>
            <button
              class="btn btn-light"
              type="button"
              :disabled="page >= Math.ceil(total / pageSize)"
              @click="changePage(page + 1, pageSize)"
            >
              <i class="bi bi-chevron-right"></i>
            </button>
          </div>
        </div>
      </div>
    </template>

    <Modal
      :open="imageOpen"
      :title="$t('shell.suppliers.imagesTitle')"
      :footer="null"
      @update:open="imageOpen = $event"
    >
      <AttachmentPanel :can-write="canWrite" :entity-id="imageFor" entity-type="supplier_image" />
    </Modal>
    <SupplierFormModal v-model:open="formOpen" :supplier="editing" @saved="onSaved" />
  </div>
</template>
