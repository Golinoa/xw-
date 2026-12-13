<script lang="ts" setup>
import type { Permission, Supplier } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { InputSearch, message, Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  filterSuppliers,
  SUPPLIER_SETTLEMENT_VALUES,
  SUPPLIER_TYPE_VALUES,
  supplierCellText,
  supplierSettlementLabel,
  supplierTypeLabel,
} from './supplier-display';

defineOptions({ name: 'TradeSuppliers' });

/**
 * 目标站 /suppliers（evidence/pages/suppliers.json）：
 * 表头 = 名称 / 类型 / 结算 / 联系人 / 电话 / 备注 / 添加人 / 关联订单 / 供应商成本 / 状态 / 操作；
 * 筛选 = 关键词 / 类型（9 项）/ 结算类型（非月结·月结）。
 *
 * 添加人、关联订单、供应商成本 三个字段供应商契约里没有，按目标站列位显示「-」并在说明里点明缺口；
 * 类型与结算筛选服务端不认（listSuppliers 只有 keyword / activeOnly），所以开启这两个筛选时
 * 会把所有页拉下来再过滤，避免「只在当前页过滤」的假筛选。
 */
const authStore = useAuthStore();

const keywordInput = ref('');
const keyword = ref('');
const typeFilter = ref('');
const settlementFilter = ref('');
const page = ref(1);
const pageSize = ref<number>(DEFAULT_PAGE_SIZE);

const items = ref<Supplier[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const selected = ref<Set<string>>(new Set());
const busy = ref(false);

const formOpen = ref(false);
const editing = ref<null | Supplier>(null);
const formError = ref('');
const form = reactive({
  active: true,
  contactName: '',
  name: '',
  phone: '',
  remark: '',
  settlement: 'per_trip',
  type: '',
});

const gapOpen = ref(false);
const gapTitle = ref('');

/** 过滤要拉全部页；上限写死 10 页 × 100 条，超了就明说范围。 */
const FILTER_MAX_PAGES = 10;
const FILTER_PAGE_SIZE = 100;

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.SUPPLIER_READ));
/** 隐藏入口只影响体验：服务端仍按 supplier.write 独立校验。 */
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.SUPPLIER_WRITE));

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
const filterActive = computed(() => Boolean(typeFilter.value || settlementFilter.value));
const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => selected.value.has(item.id)),
);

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
    if (filterActive.value) {
      const collected: Supplier[] = [];
      for (let index = 1; index <= FILTER_MAX_PAGES; index += 1) {
        const result = await authStore.api.call('listSuppliers', {
          body: {
            order: 'desc',
            page: index,
            pageSize: FILTER_PAGE_SIZE,
            sort: 'createdAt',
            ...(keyword.value ? { keyword: keyword.value } : {}),
          },
        });
        collected.push(...result.items);
        if (collected.length >= result.total) break;
      }
      const filtered = filterSuppliers(collected, {
        settlement: settlementFilter.value,
        type: typeFilter.value,
      });
      total.value = filtered.length;
      const start = (page.value - 1) * pageSize.value;
      items.value = filtered.slice(start, start + pageSize.value);
    } else {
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
    }
  } catch (error) {
    items.value = [];
    total.value = 0;
    // 失败不等于空列表：必须让用户看到「没加载成功」而不是「没有供应商」。
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('business-resources.suppliers.loadFailed');
  } finally {
    loading.value = false;
  }
}

function search() {
  keyword.value = keywordInput.value.trim();
  page.value = 1;
  void load();
}

function resetAll() {
  keywordInput.value = '';
  keyword.value = '';
  typeFilter.value = '';
  settlementFilter.value = '';
  page.value = 1;
  void load();
}

function changePage(nextPage: number, nextPageSize: number) {
  // 改每页条数后原页码会失效，统一回到第一页。
  page.value = nextPageSize === pageSize.value ? nextPage : 1;
  pageSize.value = nextPageSize;
  void load();
}

function toggleSelectAll() {
  selected.value = allSelected.value ? new Set() : new Set(items.value.map((item) => item.id));
}

function toggleSelect(id: string) {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function openGap(titleKey: string) {
  gapTitle.value = $t(titleKey);
  gapOpen.value = true;
}

function openCreate() {
  editing.value = null;
  Object.assign(form, {
    active: true,
    contactName: '',
    name: '',
    phone: '',
    remark: '',
    settlement: 'per_trip',
    type: '',
  });
  formError.value = '';
  formOpen.value = true;
}

function openEdit(supplier: Supplier) {
  editing.value = supplier;
  Object.assign(form, {
    active: supplier.isActive,
    contactName: supplier.contactName ?? '',
    name: supplier.name,
    phone: supplier.phone ?? '',
    remark: supplier.remark ?? '',
    settlement: supplier.settlement,
    type: supplier.type ?? '',
  });
  formError.value = '';
  formOpen.value = true;
}

/** 目标站把 名称 / 类型 / 结算 / 联系人 / 联系电话 都标成必填，本地按同一口径校验。 */
async function submitForm() {
  if (busy.value) return;
  formError.value = '';
  const name = form.name.trim();
  const contactName = form.contactName.trim();
  const phone = form.phone.trim();
  if (!name) {
    formError.value = $t('business-resources.suppliers.nameRequired');
    return;
  }
  if (!form.type) {
    formError.value = $t('business-resources.suppliers.typeRequired');
    return;
  }
  if (!contactName) {
    formError.value = $t('business-resources.suppliers.contactRequired');
    return;
  }
  if (!phone) {
    formError.value = $t('business-resources.suppliers.phoneRequired');
    return;
  }

  busy.value = true;
  try {
    if (editing.value) {
      await authStore.api.call('updateSupplier', {
        body: {
          contactName,
          isActive: form.active,
          name,
          phone,
          remark: form.remark.trim() || null,
          settlement: form.settlement,
          type: form.type,
        },
        params: { supplierId: editing.value.id },
      });
      message.success($t('business-resources.suppliers.updated', { name }));
    } else {
      await authStore.api.call('createSupplier', {
        body: {
          contactName,
          name,
          phone,
          settlement: form.settlement,
          type: form.type,
          ...(form.remark.trim() ? { remark: form.remark.trim() } : {}),
        },
      });
      message.success($t('business-resources.suppliers.created', { name }));
      page.value = 1;
    }
    formOpen.value = false;
    editing.value = null;
    await load();
  } catch (error) {
    if (error instanceof ApiClientError) {
      formError.value =
        error.code === 'CONFLICT'
          ? $t('business-resources.suppliers.nameConflict')
          : error.message;
    } else {
      formError.value = $t('business-resources.suppliers.saveFailed');
    }
  } finally {
    busy.value = false;
  }
}

/** 停用不删数据：历史应付行还要靠它出对账单。 */
async function toggleActive(supplier: Supplier) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('updateSupplier', {
      body: { isActive: !supplier.isActive },
      params: { supplierId: supplier.id },
    });
    message.success(
      supplier.isActive
        ? $t('business-resources.suppliers.disabled')
        : $t('business-resources.suppliers.enabled'),
    );
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.suppliers.actionFailed'),
    );
  } finally {
    busy.value = false;
  }
}

/** 被应付行引用时服务端回 409 OBJECT_REFERENCED：要提示去停用，不是「删失败请重试」。 */
async function remove(supplier: Supplier) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('deleteSupplier', { params: { supplierId: supplier.id } });
    message.success($t('business-resources.suppliers.deleted', { name: supplier.name }));
    await load();
  } catch (error) {
    if (error instanceof ApiClientError && error.code === 'OBJECT_REFERENCED') {
      message.warning($t('business-resources.suppliers.referenced'));
    } else {
      message.error(
        error instanceof ApiClientError
          ? error.message
          : $t('business-resources.suppliers.deleteFailed'),
      );
    }
  } finally {
    busy.value = false;
  }
}

/** 契约没有批量删除端点：逐个删，失败的（多半被引用）单独计数。 */
async function batchRemove() {
  if (busy.value || selected.value.size === 0) return;
  busy.value = true;
  let failed = 0;
  let removed = 0;
  for (const id of selected.value) {
    try {
      await authStore.api.call('deleteSupplier', { params: { supplierId: id } });
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  busy.value = false;
  selected.value = new Set();
  await load();
  if (failed === 0) {
    message.success($t('business-resources.suppliers.batchDone', { count: removed }));
  } else {
    message.warning($t('business-resources.suppliers.batchPartial', { failed }));
  }
}

onMounted(load);
</script>

<template>
  <div class="target-page suppliers-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-buildings"></i></span>
      <div>
        <h5>{{ $t('business-resources.suppliers.title') }}</h5>
        <p>{{ $t('business-resources.suppliers.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="suppliers-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-resources.suppliers.forbidden') }}
    </div>

    <template v-else>
      <div
        v-if="!canWrite"
        class="alert alert-info py-2 d-flex align-items-center"
        role="status"
        data-testid="suppliers-read-only"
      >
        <i class="bi bi-eye me-2"></i>{{ $t('business-resources.suppliers.readOnly') }}
      </div>

      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <button class="btn btn-sm btn-ored" type="button" @click="openGap('business-resources.suppliers.recycleGapTitle')">
          {{ $t('business-resources.suppliers.recycleBin') }}
        </button>
        <button v-if="canWrite" class="btn btn-sm btn-amber px-3" type="button" @click="openCreate">
          <i class="bi bi-plus-lg me-1"></i>{{ $t('business-resources.suppliers.add') }}
        </button>
        <template v-if="selected.size > 0">
          <span class="text-muted small">
            {{ $t('business-resources.suppliers.selectedCount', { count: selected.size }) }}
          </span>
          <Popconfirm
            :ok-text="$t('business-resources.suppliers.batchDelete')"
            :title="$t('business-resources.suppliers.batchConfirm', { count: selected.size })"
            @confirm="batchRemove"
          >
            <button class="btn btn-sm btn-ored" type="button">
              {{ $t('business-resources.suppliers.batchDelete') }}
            </button>
          </Popconfirm>
          <button class="btn btn-sm btn-outline-secondary ms-auto" type="button" @click="selected = new Set()">
            {{ $t('business-resources.suppliers.cancelSelection') }}
          </button>
        </template>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <label class="tx-sm text-muted mb-0">{{ $t('business-resources.suppliers.keywordLabel') }}</label>
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-60"
              :placeholder="$t('business-resources.suppliers.keywordPlaceholder')"
              @search="search"
            />
            <label class="tx-sm text-muted mb-0">{{ $t('business-resources.suppliers.typeLabel') }}</label>
            <select v-model="typeFilter" class="form-select form-select-sm oms-filter-select">
              <option value="">{{ $t('business-resources.suppliers.typeAll') }}</option>
              <option v-for="type in SUPPLIER_TYPE_VALUES" :key="type" :value="type">
                {{ supplierTypeLabel(type, $t) }}
              </option>
            </select>
            <label class="tx-sm text-muted mb-0">{{ $t('business-resources.suppliers.settlementFilter') }}</label>
            <select v-model="settlementFilter" class="form-select form-select-sm oms-filter-select">
              <option value="">{{ $t('business-resources.suppliers.settlementAll') }}</option>
              <option v-for="value in SUPPLIER_SETTLEMENT_VALUES" :key="value" :value="value">
                {{ supplierSettlementLabel(value, $t) }}
              </option>
            </select>
            <button class="btn btn-sm btn-primary oms-filter-btn" type="button" @click="search">
              <i class="bi bi-search me-1"></i>{{ $t('business-resources.suppliers.search') }}
            </button>
            <button class="btn btn-sm btn-muted oms-filter-btn" type="button" @click="resetAll">
              {{ $t('business-resources.suppliers.reset') }}
            </button>
            <span class="text-muted tx-sm ms-auto">
              {{ $t('business-resources.suppliers.total', { total }) }}
            </span>
          </div>
        </div>
      </div>

      <p v-if="filterActive" class="text-muted small">
        {{ $t('business-resources.suppliers.filterScopeNote') }}
      </p>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <button class="btn btn-sm btn-light ms-2" type="button" @click="load">
          {{ $t('business-resources.suppliers.retry') }}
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
                <th>{{ $t('business-resources.suppliers.colName') }}</th>
                <th style="width: 110px">{{ $t('business-resources.suppliers.colType') }}</th>
                <th style="width: 100px">{{ $t('business-resources.suppliers.colSettlement') }}</th>
                <th style="width: 110px">{{ $t('business-resources.suppliers.colContact') }}</th>
                <th style="width: 140px">{{ $t('business-resources.suppliers.colPhone') }}</th>
                <th>{{ $t('business-resources.suppliers.colRemark') }}</th>
                <th style="width: 100px">{{ $t('business-resources.suppliers.colCreator') }}</th>
                <th style="width: 100px">{{ $t('business-resources.suppliers.colOrders') }}</th>
                <th style="width: 120px">{{ $t('business-resources.suppliers.colCost') }}</th>
                <th style="width: 90px">{{ $t('business-resources.suppliers.colStatus') }}</th>
                <th style="width: 180px">{{ $t('business-resources.suppliers.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="supplier in items" :key="supplier.id">
                <td>
                  <input
                    :checked="selected.has(supplier.id)"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelect(supplier.id)"
                  />
                </td>
                <td>{{ supplier.name }}</td>
                <td>{{ supplierTypeLabel(supplier.type, $t) }}</td>
                <td>{{ supplierSettlementLabel(supplier.settlement, $t) }}</td>
                <td>{{ supplierCellText(supplier.contactName) }}</td>
                <td>{{ supplierCellText(supplier.phone) }}</td>
                <td class="text-truncate" style="max-width: 220px">{{ supplierCellText(supplier.remark) }}</td>
                <td>-</td>
                <td>-</td>
                <td>-</td>
                <td>
                  <span :class="supplier.isActive ? 'badge bg-success-subtle text-success-emphasis' : 'badge bg-secondary-subtle text-secondary-emphasis'">
                    {{ supplier.isActive ? $t('business-resources.suppliers.statusActive') : $t('business-resources.suppliers.statusInactive') }}
                  </span>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(supplier)">
                      {{ $t('business-resources.suppliers.edit') }}
                    </button>
                    <button class="btn btn-sm btn-light" type="button" @click="toggleActive(supplier)">
                      {{ supplier.isActive ? $t('business-resources.suppliers.disable') : $t('business-resources.suppliers.enable') }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('business-resources.suppliers.delete')"
                      :title="$t('business-resources.suppliers.deleteConfirm', { name: supplier.name })"
                      @confirm="remove(supplier)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('business-resources.suppliers.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <span v-else class="text-muted">-</span>
                </td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" colspan="12">…</td>
              </tr>
              <tr v-else-if="items.length === 0">
                <td class="text-center text-muted py-4" colspan="12">
                  {{ $t('business-resources.suppliers.empty') }}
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
          <button
            class="btn btn-light"
            type="button"
            :disabled="page >= totalPages"
            @click="changePage(page + 1, pageSize)"
          >
            <i class="bi bi-chevron-right"></i>
          </button>
        </div>
      </div>

      <p class="text-muted small mt-2">{{ $t('business-resources.suppliers.gapFields') }}</p>
    </template>

    <Modal
      :footer="null"
      :open="formOpen"
      :title="editing ? $t('business-resources.suppliers.editTitle') : $t('business-resources.suppliers.addTitle')"
      @update:open="formOpen = $event"
    >
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.suppliers.formName') }} <span class="text-danger">*</span></label>
        <input v-model="form.name" class="form-control" maxlength="100" type="text" />
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.suppliers.formType') }} <span class="text-danger">*</span></label>
        <select v-model="form.type" class="form-select">
          <option value="">{{ $t('business-resources.suppliers.formTypePlaceholder') }}</option>
          <option v-for="type in SUPPLIER_TYPE_VALUES" :key="type" :value="type">
            {{ supplierTypeLabel(type, $t) }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.suppliers.formSettlement') }} <span class="text-danger">*</span></label>
        <select v-model="form.settlement" class="form-select">
          <option v-for="value in SUPPLIER_SETTLEMENT_VALUES" :key="value" :value="value">
            {{ supplierSettlementLabel(value, $t) }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.suppliers.formContact') }} <span class="text-danger">*</span></label>
        <input v-model="form.contactName" class="form-control" maxlength="50" type="text" />
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.suppliers.formPhone') }} <span class="text-danger">*</span></label>
        <input v-model="form.phone" class="form-control" maxlength="32" type="text" />
      </div>
      <div class="mb-3">
        <label class="form-label">{{ $t('business-resources.suppliers.formRemark') }}</label>
        <textarea v-model="form.remark" class="form-control" maxlength="2000" rows="2"></textarea>
      </div>
      <div v-if="editing" class="form-check mb-2">
        <input id="supplier-active" v-model="form.active" class="form-check-input" type="checkbox" />
        <label class="form-check-label" for="supplier-active">{{ $t('business-resources.suppliers.formActive') }}</label>
      </div>
      <p v-else class="text-muted small">{{ $t('business-resources.suppliers.formActiveCreateHint') }}</p>
      <p v-if="formError" class="text-danger small mb-0" role="alert">{{ formError }}</p>
      <div class="d-flex justify-content-end gap-2 mt-3">
        <button class="btn btn-sm btn-muted" type="button" @click="formOpen = false">
          {{ $t('business-resources.suppliers.cancel') }}
        </button>
        <button class="btn btn-sm btn-primary" type="button" :disabled="busy" @click="submitForm">
          {{ $t('business-resources.suppliers.save') }}
        </button>
      </div>
    </Modal>

    <Modal :footer="null" :open="gapOpen" :title="gapTitle" @update:open="gapOpen = $event">
      <p class="mb-0 small">{{ $t('business-resources.suppliers.recycleGapNotice') }}</p>
      <div class="d-flex justify-content-end mt-3">
        <button class="btn btn-sm btn-muted" type="button" @click="gapOpen = false">
          {{ $t('business-resources.suppliers.cancel') }}
        </button>
      </div>
    </Modal>
  </div>
</template>
