<script lang="ts" setup>
import type {
  Permission,
  Supplier,
  SupplierRecycleBinItem,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { InputSearch, message, Modal, Popconfirm } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import AttachmentPanel from '#/views/finance/attachment-panel.vue';
import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from '#/views/trade/order/lookup-options';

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
 * 添加人 / 关联订单 / 供应商成本 取契约里的 createdByName / orderCount / costTotal
 * （由 list_supplier_metrics 聚合，口径见迁移 20261216100004）；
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
const lookupWarning = ref('');
const selected = ref<Set<string>>(new Set());
const busy = ref(false);

const formOpen = ref(false);
const editing = ref<null | Supplier>(null);
const formError = ref('');

/**
 * 供应商图片（客户确认稿 §一 表 7 的附件实体 `supplier_image`）。
 *
 * 客户要求供应商也能挂图片（水单/付款图片统一规则），admin-clean 里此前
 * 只有附件面板声明了这个类型，没有任何页面用它 —— 这里补上入口。
 */
const imageTarget = ref<null | Supplier>(null);
const form = reactive({
  active: true,
  contactName: '',
  name: '',
  phone: '',
  remark: '',
  settlement: 'per_trip',
  type: '',
});

/**
 * 回收站状态独立一套：它有自己的分页与关键词。
 * 复用列表的 page / keyword 会让「在回收站里搜一下」把主列表也换掉。
 */
const recycleOpen = ref(false);
const recycleItems = ref<SupplierRecycleBinItem[]>([]);
const recycleTotal = ref(0);
const recyclePage = ref(1);
const recyclePageSize = ref<number>(DEFAULT_PAGE_SIZE);
const recycleKeywordInput = ref('');
const recycleKeyword = ref('');
const recycleLoading = ref(false);
const recycleFailed = ref('');
const recycleBusyId = ref('');
let recycleRequestSeq = 0;
/** 供应商列表的请求序号：筛选/翻页连续触发时，慢返回的旧响应不能覆盖新一轮的列表与提示。 */
let listRequestSeq = 0;
const recycleTotalPages = computed(() =>
  Math.max(1, Math.ceil(recycleTotal.value / recyclePageSize.value)),
);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.SUPPLIER_READ),
);
/** 隐藏入口只影响体验：服务端仍按 supplier.write 独立校验。 */
const canWrite = computed(() =>
  permissions.value.includes(PERMISSIONS.SUPPLIER_WRITE),
);
/**
 * 回收站是 supplier.restore 的能力边界服务端也认：隐藏按钮只影响体验。
 * 与客户回收站一致 —— 能读已删除与能恢复是同一个权限。
 */
const canRestore = computed(() =>
  permissions.value.includes(PERMISSIONS.SUPPLIER_RESTORE),
);

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const totalPages = computed(() =>
  Math.max(1, Math.ceil(total.value / pageSize.value)),
);
const filterActive = computed(() =>
  Boolean(typeFilter.value || settlementFilter.value),
);
const allSelected = computed(
  () =>
    items.value.length > 0 &&
    items.value.every((item) => selected.value.has(item.id)),
);

async function load() {
  const seq = ++listRequestSeq;
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  lookupWarning.value = '';
  try {
    if (filterActive.value) {
      // 与统一下拉加载器一致：逐页拉全、按 id 去重、重复页即停，超绝对上限才标 truncated。
      let collected: Supplier[] = [];
      try {
        const result = await fetchAllPagesDetailed((index, pageSize) =>
          authStore.api.call('listSuppliers', {
            body: {
              order: 'desc',
              page: index,
              pageSize,
              sort: 'createdAt',
              ...(keyword.value ? { keyword: keyword.value } : {}),
            },
          }),
        );
        if (seq !== listRequestSeq) return;
        collected = result.items;
        if (result.truncated) {
          lookupWarning.value = $t(
            lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
            { count: result.items.length },
          );
        }
      } catch (error_) {
        if (seq !== listRequestSeq) return;
        // 中途失败时保留已成功页，否则此前多页请求等于白拉；0 条时仍走下方整体错误态。
        const partial = partialItemsOf<Supplier>(error_);
        if (partial.length === 0) throw error_;
        collected = partial;
        lookupWarning.value = $t('shell.common.lookupPartialFailed', {
          count: partial.length,
        });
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
      if (seq !== listRequestSeq) return;
      items.value = result.items;
      total.value = result.total;
    }
  } catch (error) {
    if (seq !== listRequestSeq) return;
    items.value = [];
    total.value = 0;
    // 失败不等于空列表：必须让用户看到「没加载成功」而不是「没有供应商」。
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.suppliers.loadFailed');
  } finally {
    if (seq === listRequestSeq) loading.value = false;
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
  selected.value = allSelected.value
    ? new Set()
    : new Set(items.value.map((item) => item.id));
}

function toggleSelect(id: string) {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

function openRecycleBin() {
  recycleOpen.value = true;
  recyclePage.value = 1;
  recycleKeyword.value = '';
  recycleKeywordInput.value = '';
  void loadRecycleBin();
}

async function loadRecycleBin() {
  if (!canRestore.value) {
    recycleItems.value = [];
    recycleTotal.value = 0;
    recycleLoading.value = false;
    return;
  }
  const seq = ++recycleRequestSeq;
  recycleLoading.value = true;
  recycleFailed.value = '';
  try {
    const result = await authStore.api.call('listSupplierRecycleBin', {
      body: {
        page: recyclePage.value,
        pageSize: recyclePageSize.value,
        ...(recycleKeyword.value ? { keyword: recycleKeyword.value } : {}),
      },
    });
    // 丢弃过期响应：连续输入关键词时，旧请求不能覆盖新的结果。
    if (seq !== recycleRequestSeq) return;
    recycleItems.value = result.items;
    recycleTotal.value = result.total;
  } catch (error) {
    if (seq !== recycleRequestSeq) return;
    recycleItems.value = [];
    recycleTotal.value = 0;
    recycleFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.suppliers.recycleLoadFailed');
  } finally {
    if (seq === recycleRequestSeq) recycleLoading.value = false;
  }
}

function searchRecycleBin() {
  recycleKeyword.value = recycleKeywordInput.value.trim();
  recyclePage.value = 1;
  void loadRecycleBin();
}

function resetRecycleBin() {
  recycleKeywordInput.value = '';
  recycleKeyword.value = '';
  recyclePage.value = 1;
  void loadRecycleBin();
}

function changeRecyclePage(nextPage: number) {
  recyclePage.value = nextPage;
  void loadRecycleBin();
}

function changeRecyclePageSize(event: Event) {
  const next = Number((event.target as HTMLSelectElement).value);
  // 改每页条数后原页码会失效，统一回到第一页。
  recyclePageSize.value = next;
  recyclePage.value = 1;
  void loadRecycleBin();
}

async function restore(item: SupplierRecycleBinItem) {
  if (recycleBusyId.value) return;
  recycleBusyId.value = item.id;
  try {
    await authStore.api.call('restoreSupplier', {
      params: { supplierId: item.id },
    });
    message.success(
      $t('business-resources.suppliers.restoreDone', { name: item.name }),
    );
    await loadRecycleBin();
    // 主列表也要刷新：恢复出来的供应商应该立刻能在列表里选到。
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.suppliers.restoreFailed'),
    );
  } finally {
    recycleBusyId.value = '';
  }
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
    await authStore.api.call('deleteSupplier', {
      params: { supplierId: supplier.id },
    });
    message.success(
      $t('business-resources.suppliers.deleted', { name: supplier.name }),
    );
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
      await authStore.api.call('deleteSupplier', {
        params: { supplierId: id },
      });
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  busy.value = false;
  selected.value = new Set();
  await load();
  if (failed === 0) {
    message.success(
      $t('business-resources.suppliers.batchDone', { count: removed }),
    );
  } else {
    message.warning(
      $t('business-resources.suppliers.batchPartial', { failed }),
    );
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

    <div
      v-if="!canRead"
      class="alert alert-warning"
      data-testid="suppliers-no-permission"
    >
      <i class="bi bi-shield-lock me-2"></i
      >{{ $t('business-resources.suppliers.forbidden') }}
    </div>

    <template v-else>
      <div
        v-if="!canWrite"
        class="alert alert-info py-2 d-flex align-items-center"
        role="status"
        data-testid="suppliers-read-only"
      >
        <i class="bi bi-eye me-2"></i
        >{{ $t('business-resources.suppliers.readOnly') }}
      </div>

      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <button
          v-if="canRestore"
          class="btn btn-sm btn-ored"
          data-testid="suppliers-recycle-open"
          type="button"
          @click="openRecycleBin"
        >
          {{ $t('business-resources.suppliers.recycleBin') }}
        </button>
        <button
          v-if="canWrite"
          class="btn btn-sm btn-amber px-3"
          type="button"
          @click="openCreate"
        >
          <i class="bi bi-plus-lg me-1"></i
          >{{ $t('business-resources.suppliers.add') }}
        </button>
        <template v-if="selected.size > 0">
          <span class="text-muted small">
            {{
              $t('business-resources.suppliers.selectedCount', {
                count: selected.size,
              })
            }}
          </span>
          <Popconfirm
            :ok-text="$t('business-resources.suppliers.batchDelete')"
            :title="
              $t('business-resources.suppliers.batchConfirm', {
                count: selected.size,
              })
            "
            @confirm="batchRemove"
          >
            <button class="btn btn-sm btn-ored" type="button">
              {{ $t('business-resources.suppliers.batchDelete') }}
            </button>
          </Popconfirm>
          <button
            class="btn btn-sm btn-outline-secondary ms-auto"
            type="button"
            @click="selected = new Set()"
          >
            {{ $t('business-resources.suppliers.cancelSelection') }}
          </button>
        </template>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <label class="tx-sm text-muted mb-0">{{
              $t('business-resources.suppliers.keywordLabel')
            }}</label>
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-60"
              :placeholder="
                $t('business-resources.suppliers.keywordPlaceholder')
              "
              @search="search"
            />
            <label class="tx-sm text-muted mb-0">{{
              $t('business-resources.suppliers.typeLabel')
            }}</label>
            <select
              v-model="typeFilter"
              class="form-select form-select-sm oms-filter-select"
            >
              <option value="">
                {{ $t('business-resources.suppliers.typeAll') }}
              </option>
              <option
                v-for="type in SUPPLIER_TYPE_VALUES"
                :key="type"
                :value="type"
              >
                {{ supplierTypeLabel(type, $t) }}
              </option>
            </select>
            <label class="tx-sm text-muted mb-0">{{
              $t('business-resources.suppliers.settlementFilter')
            }}</label>
            <select
              v-model="settlementFilter"
              class="form-select form-select-sm oms-filter-select"
            >
              <option value="">
                {{ $t('business-resources.suppliers.settlementAll') }}
              </option>
              <option
                v-for="value in SUPPLIER_SETTLEMENT_VALUES"
                :key="value"
                :value="value"
              >
                {{ supplierSettlementLabel(value, $t) }}
              </option>
            </select>
            <button
              class="btn btn-sm btn-primary oms-filter-btn"
              type="button"
              @click="search"
            >
              <i class="bi bi-search me-1"></i
              >{{ $t('business-resources.suppliers.search') }}
            </button>
            <button
              class="btn btn-sm btn-muted oms-filter-btn"
              type="button"
              @click="resetAll"
            >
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
      <div
        v-if="lookupWarning"
        class="alert alert-warning py-2 d-flex align-items-center gap-2"
        role="alert"
      >
        <span>{{ lookupWarning }}</span>
        <button class="btn btn-sm btn-link p-0" type="button" @click="load">
          {{ $t('business-resources.suppliers.retry') }}
        </button>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th style="width: 44px">
                  <input
                    :checked="allSelected"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelectAll"
                  />
                </th>
                <th>{{ $t('business-resources.suppliers.colName') }}</th>
                <th style="width: 110px">
                  {{ $t('business-resources.suppliers.colType') }}
                </th>
                <th style="width: 100px">
                  {{ $t('business-resources.suppliers.colSettlement') }}
                </th>
                <th style="width: 110px">
                  {{ $t('business-resources.suppliers.colContact') }}
                </th>
                <th style="width: 140px">
                  {{ $t('business-resources.suppliers.colPhone') }}
                </th>
                <th>{{ $t('business-resources.suppliers.colRemark') }}</th>
                <th style="width: 100px">
                  {{ $t('business-resources.suppliers.colCreator') }}
                </th>
                <th style="width: 100px">
                  {{ $t('business-resources.suppliers.colOrders') }}
                </th>
                <th style="width: 120px">
                  {{ $t('business-resources.suppliers.colCost') }}
                </th>
                <th style="width: 90px">
                  {{ $t('business-resources.suppliers.colStatus') }}
                </th>
                <th style="width: 180px">
                  {{ $t('business-resources.suppliers.colAction') }}
                </th>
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
                <td class="text-truncate" style="max-width: 220px">
                  {{ supplierCellText(supplier.remark) }}
                </td>
                <td>{{ supplierCellText(supplier.createdByName) }}</td>
                <td>{{ supplier.orderCount }}</td>
                <td>{{ formatMoney(supplier.costTotal) }}</td>
                <td>
                  <span
                    :class="
                      supplier.isActive
                        ? 'badge bg-success-subtle text-success-emphasis'
                        : 'badge bg-secondary-subtle text-secondary-emphasis'
                    "
                  >
                    {{
                      supplier.isActive
                        ? $t('business-resources.suppliers.statusActive')
                        : $t('business-resources.suppliers.statusInactive')
                    }}
                  </span>
                </td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button
                      class="btn btn-sm btn-light"
                      type="button"
                      @click="openEdit(supplier)"
                    >
                      {{ $t('business-resources.suppliers.edit') }}
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      type="button"
                      data-testid="supplier-image-open"
                      @click="imageTarget = supplier"
                    >
                      {{ $t('business-resources.suppliers.images') }}
                    </button>
                    <button
                      class="btn btn-sm btn-light"
                      type="button"
                      @click="toggleActive(supplier)"
                    >
                      {{
                        supplier.isActive
                          ? $t('business-resources.suppliers.disable')
                          : $t('business-resources.suppliers.enable')
                      }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('business-resources.suppliers.delete')"
                      :title="
                        $t('business-resources.suppliers.deleteConfirm', {
                          name: supplier.name,
                        })
                      "
                      @confirm="remove(supplier)"
                    >
                      <button
                        class="btn btn-sm btn-outline-danger"
                        type="button"
                      >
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
          @change="
            changePage(1, Number(($event.target as HTMLSelectElement).value))
          "
        >
          <option v-for="size in pageSizeOptions" :key="size" :value="size">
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
          <button class="btn btn-light" type="button" disabled>
            {{ page }} / {{ totalPages }}
          </button>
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
</template>

    <Modal
      :footer="null"
      :open="formOpen"
      :title="
        editing
          ? $t('business-resources.suppliers.editTitle')
          : $t('business-resources.suppliers.addTitle')
      "
      @update:open="formOpen = $event"
    >
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.suppliers.formName') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model="form.name"
          class="form-control"
          maxlength="100"
          type="text"
        />
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.suppliers.formType') }}
          <span class="text-danger">*</span></label
        >
        <select v-model="form.type" class="form-select">
          <option value="">
            {{ $t('business-resources.suppliers.formTypePlaceholder') }}
          </option>
          <option
            v-for="type in SUPPLIER_TYPE_VALUES"
            :key="type"
            :value="type"
          >
            {{ supplierTypeLabel(type, $t) }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.suppliers.formSettlement') }}
          <span class="text-danger">*</span></label
        >
        <select v-model="form.settlement" class="form-select">
          <option
            v-for="value in SUPPLIER_SETTLEMENT_VALUES"
            :key="value"
            :value="value"
          >
            {{ supplierSettlementLabel(value, $t) }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.suppliers.formContact') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model="form.contactName"
          class="form-control"
          maxlength="50"
          type="text"
        />
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.suppliers.formPhone') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model="form.phone"
          class="form-control"
          maxlength="32"
          type="text"
        />
      </div>
      <div class="mb-3">
        <label class="form-label">{{
          $t('business-resources.suppliers.formRemark')
        }}</label>
        <textarea
          v-model="form.remark"
          class="form-control"
          maxlength="2000"
          rows="2"
        ></textarea>
      </div>
      <div v-if="editing" class="form-check mb-2">
        <input
          id="supplier-active"
          v-model="form.active"
          class="form-check-input"
          type="checkbox"
        />
        <label class="form-check-label" for="supplier-active">{{
          $t('business-resources.suppliers.formActive')
        }}</label>
      </div>
      <p v-else class="text-muted small">
        {{ $t('business-resources.suppliers.formActiveCreateHint') }}
      </p>
      <p v-if="formError" class="text-danger small mb-0" role="alert">
        {{ formError }}
      </p>
      <div class="d-flex justify-content-end gap-2 mt-3">
        <button
          class="btn btn-sm btn-muted"
          type="button"
          @click="formOpen = false"
        >
          {{ $t('business-resources.suppliers.cancel') }}
        </button>
        <button
          class="btn btn-sm btn-primary"
          type="button"
          :disabled="busy"
          @click="submitForm"
        >
          {{ $t('business-resources.suppliers.save') }}
        </button>
      </div>
    </Modal>

    <Modal
      :footer="null"
      :open="recycleOpen"
      :title="$t('business-resources.suppliers.recycleBin')"
      :width="760"
      data-testid="suppliers-recycle-modal"
      @update:open="recycleOpen = $event"
    >
      <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
        <InputSearch
          v-model:value="recycleKeywordInput"
          :placeholder="$t('business-resources.suppliers.keywordPlaceholder')"
          allow-clear
          class="w-60"
          @search="searchRecycleBin"
        />
        <button
          class="btn btn-sm btn-primary oms-filter-btn"
          type="button"
          @click="searchRecycleBin"
        >
          {{ $t('business-resources.suppliers.search') }}
        </button>
        <button
          class="btn btn-sm btn-light"
          type="button"
          @click="resetRecycleBin"
        >
          {{ $t('business-resources.suppliers.reset') }}
        </button>
        <span class="text-muted small ms-auto">
          {{
            $t('business-resources.suppliers.recycleTotal', {
              total: recycleTotal,
            })
          }}
        </span>
      </div>

      <div
        v-if="recycleFailed"
        class="alert alert-danger py-2 small mb-2"
        role="alert"
      >
        {{ recycleFailed }}
        <button
          class="btn btn-sm btn-light ms-2"
          type="button"
          @click="loadRecycleBin"
        >
          {{ $t('business-resources.suppliers.retry') }}
        </button>
      </div>

      <div class="table-responsive oms-table-scroll">
        <table class="table oms-data-table table-hover align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">
                {{ $t('business-resources.suppliers.colName') }}
              </th>
              <th scope="col">
                {{ $t('business-resources.suppliers.colType') }}
              </th>
              <th scope="col">
                {{ $t('business-resources.suppliers.colSettlement') }}
              </th>
              <th scope="col">
                {{ $t('business-resources.suppliers.colDeletedAt') }}
              </th>
              <th class="text-end" scope="col">
                {{ $t('business-resources.suppliers.colAction') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in recycleItems" :key="item.id">
              <td>{{ item.name }}</td>
              <td>{{ supplierTypeLabel(item.type, $t) }}</td>
              <td>{{ supplierSettlementLabel(item.settlement, $t) }}</td>
              <td>{{ formatDateTime(item.deletedAt) }}</td>
              <td class="text-end">
                <Popconfirm
                  :cancel-text="$t('business-resources.suppliers.cancel')"
                  :ok-text="$t('business-resources.suppliers.restore')"
                  :title="
                    $t('business-resources.suppliers.restoreConfirm', {
                      name: item.name,
                    })
                  "
                  @confirm="restore(item)"
                >
                  <button
                    class="btn btn-sm btn-blue"
                    type="button"
                    :disabled="recycleBusyId === item.id"
                  >
                    {{ $t('business-resources.suppliers.restore') }}
                  </button>
                </Popconfirm>
              </td>
            </tr>
            <tr v-if="!recycleLoading && recycleItems.length === 0">
              <td class="text-center text-muted py-3" colspan="5">
                {{
                  recycleKeyword
                    ? $t('business-resources.suppliers.recycleEmptyNoMatch')
                    : $t('business-resources.suppliers.recycleEmpty')
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="d-flex align-items-center gap-2 mt-3">
        <select
          class="form-select form-select-sm oms-filter-select"
          :value="recyclePageSize"
          @change="changeRecyclePageSize"
        >
          <option
            v-for="size in pageSizeOptions"
            :key="size"
            :value="Number(size)"
          >
            {{ size }}
          </option>
        </select>
        <div class="btn-group">
          <button
            class="btn btn-sm btn-light"
            type="button"
            :disabled="recyclePage <= 1"
            @click="changeRecyclePage(recyclePage - 1)"
          >
            ‹
          </button>
          <button class="btn btn-sm btn-light" disabled type="button">
            {{ recyclePage }} / {{ recycleTotalPages }}
          </button>
          <button
            class="btn btn-sm btn-light"
            type="button"
            :disabled="recyclePage >= recycleTotalPages"
            @click="changeRecyclePage(recyclePage + 1)"
          >
            ›
          </button>
        </div>
        <button
          class="btn btn-sm btn-muted ms-auto"
          type="button"
          @click="recycleOpen = false"
        >
          {{ $t('business-resources.suppliers.cancel') }}
        </button>
      </div>
    </Modal>

    <!-- 供应商图片（附件实体 supplier_image）。 -->
    <Modal
      :footer="null"
      :open="imageTarget !== null"
      :title="$t('business-resources.suppliers.images')"
      @update:open="imageTarget = null"
    >
      <AttachmentPanel
        v-if="imageTarget"
        :can-write="canWrite"
        :entity-id="imageTarget.id"
        entity-type="supplier_image"
      />
      <div class="mt-2 text-end">
        <button
          class="btn btn-sm btn-light"
          type="button"
          @click="imageTarget = null"
        >
          {{ $t('business-resources.suppliers.cancel') }}
        </button>
      </div>
    </Modal>
  </div>
</template>
