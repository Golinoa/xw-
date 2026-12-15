<script lang="ts" setup>
import type {
  CustomerDetail,
  CustomerDuplicate,
  CustomerListItem,
  CustomerTag,
  Permission,
  SortOrder,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  authorizationForRole,
  CUSTOMER_SORT_FIELDS,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { InputSearch, message, Pagination, Popconfirm, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import { csvDocument } from '#/views/trade/order/order-display';

import CustomerBatchTagModal from './customer-batch-tag-modal.vue';
import CustomerDetailDrawer from './customer-detail-drawer.vue';
import {
  CUSTOMER_EXPORT_COLUMNS,
  customerExportCell,
  customerExportFilename,
} from './customer-export';
import CustomerFormModal from './customer-form-modal.vue';
import { computeAge, customerGenderLabel, rowDetailCell } from './customer-row-display';
import CustomerTagManagerModal from './customer-tag-manager-modal.vue';

defineOptions({ name: 'CustomerList' });

type CustomerSortField = (typeof CUSTOMER_SORT_FIELDS)[number];

/**
 * 目标站 /customers（evidence/pages/customers.json）：
 * 工具条 = 客户标签 / 回收站 / 导出全部 / 添加客户；
 * 筛选 = 关键词（搜索客户名称/电话/邮箱）/ 标签（全部）/ 生日（全部 / 本月生日客户 / 30天内生日客户）/ 搜索 / 重置；
 * 表头 = 客户名称 / 电话 / 证件号 / 性别 / 年龄 / 生日 / 渠道来源 / 备注 / 标签 / 附件 / 添加人 / 订单数 / 总消费 / 操作。
 *
 * 证件号 / 生日 / 备注 不在 customerListItemSchema 里：列表加载后按当前页逐行拉 getCustomer 补齐
 * （详情有 idNumberMasked / birthday / remark），年龄由生日现算；性别 / 附件 / 添加人 / 订单数 / 总消费
 * 连详情契约里都没有，列位按目标站保留并用「-」占位，缺口写进脚注；
 * 生日筛选在位但契约无 birthday 参数，选中后如实提示。
 */
interface ListState {
  keyword: string;
  order: SortOrder;
  page: number;
  pageSize: number;
  sort: CustomerSortField;
  tagId: string | undefined;
  birthday: CustomerBirthdayWindow | undefined;
}

type CustomerBirthdayWindow = '30days' | 'month';
const BIRTHDAY_FILTER_VALUES: readonly ('' | CustomerBirthdayWindow)[] = ['', 'month', '30days'];

function isBirthdayWindow(value: string | undefined): value is CustomerBirthdayWindow {
  return value === 'month' || value === '30days';
}

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_WRITE));
const canRestore = computed(() => permissions.value.includes(PERMISSIONS.CUSTOMER_RESTORE));

function firstQueryValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

function isSortField(value: string): value is CustomerSortField {
  return (CUSTOMER_SORT_FIELDS as readonly string[]).includes(value);
}

function toPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed) ? parsed : DEFAULT_PAGE_SIZE;
}

/** URL 是列表状态的唯一来源：刷新、前进后退、把链接发给同事都能还原同一页。 */
function readState(): ListState {
  const sortValue = firstQueryValue(route.query.sort);
  const orderValue = firstQueryValue(route.query.order);
  const keyword = firstQueryValue(route.query.keyword) ?? '';
  const tagId = firstQueryValue(route.query.tagId);
  return {
    keyword: keyword.slice(0, 100),
    order: orderValue === 'asc' ? 'asc' : 'desc',
    page: toPage(firstQueryValue(route.query.page)),
    pageSize: toPageSize(firstQueryValue(route.query.pageSize)),
    sort: sortValue && isSortField(sortValue) ? sortValue : 'createdAt',
    tagId: tagId || undefined,
    birthday: isBirthdayWindow(firstQueryValue(route.query.birthday))
      ? (firstQueryValue(route.query.birthday) as CustomerBirthdayWindow)
      : undefined,
  };
}

function stateQuery(current: ListState): Record<string, string> {
  const query: Record<string, string> = {
    order: current.order,
    page: String(current.page),
    pageSize: String(current.pageSize),
    sort: current.sort,
  };
  if (current.keyword) query.keyword = current.keyword;
  if (current.tagId) query.tagId = current.tagId;
  if (current.birthday) query.birthday = current.birthday;
  return query;
}

function isSameState(current: ListState, next: ListState): boolean {
  return (
    current.keyword === next.keyword &&
    current.order === next.order &&
    current.page === next.page &&
    current.pageSize === next.pageSize &&
    current.sort === next.sort &&
    current.tagId === next.tagId &&
    current.birthday === next.birthday
  );
}

const state = reactive<ListState>(readState());
const keywordInput = ref(state.keyword);
const tagFilter = ref<string | undefined>(state.tagId);
const birthdayFilter = ref<string>('');

watch(
  () => state.keyword,
  (keyword) => {
    keywordInput.value = keyword;
  },
);
watch(
  () => state.tagId,
  (tagId) => {
    tagFilter.value = tagId;
  },
);
watch(
  () => state.birthday,
  (birthday) => {
    birthdayFilter.value = birthday ?? '';
  },
);

const items = ref<CustomerListItem[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const forbidden = ref(false);
const busy = ref(false);
const duplicateWarning = ref<null | { count: number; items: CustomerDuplicate[] }>(null);
const exporting = ref(false);
let requestSeq = 0;

/**
 * 目标站列位需要证件号 / 生日 / 备注，列表项契约里没有：
 * 每页最多 pageSize 行，按 ROW_DETAIL_CONCURRENCY 并发拉 getCustomer 补一次，翻回已看过的页直接用缓存。
 */
interface RowDetail {
  birthday?: string;
  idNumberMasked?: string;
  remark?: string;
}
const rowDetails = ref<Record<string, RowDetail>>({});
const ROW_DETAIL_CONCURRENCY = 4;

function rowDetail(id: string): RowDetail {
  return rowDetails.value[id] ?? {};
}

async function enrichRows(list: CustomerListItem[], seq: number) {
  const missing = list.filter((row) => rowDetails.value[row.id] === undefined);
  for (let start = 0; start < missing.length; start += ROW_DETAIL_CONCURRENCY) {
    // 翻页后旧请求的结果会把「-」换成别的客户的资料，所以每一批都先看请求序号。
    if (seq !== requestSeq) return;
    await Promise.all(
      missing.slice(start, start + ROW_DETAIL_CONCURRENCY).map(async (row) => {
        const detail = await authStore.api
          .call('getCustomer', { params: { customerId: row.id } })
          .then((result) => ({
            birthday: result.customer.birthday,
            idNumberMasked: result.customer.idNumberMasked,
            remark: result.customer.remark,
          }))
          // 没有 sensitive 权限、或这行刚被别人删掉：留「-」，不影响列表。
          .catch((): RowDetail => ({}));
        if (seq !== requestSeq) return;
        rowDetails.value = { ...rowDetails.value, [row.id]: detail };
      }),
    );
  }
}

async function load() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    forbidden.value = true;
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  loadFailed.value = '';
  forbidden.value = false;
  try {
    const result = await authStore.api.call('listCustomers', {
      body: {
        order: state.order,
        page: state.page,
        pageSize: state.pageSize,
        sort: state.sort,
        ...(state.keyword ? { keyword: state.keyword } : {}),
        ...(state.tagId ? { tagId: state.tagId } : {}),
        ...(state.birthday ? { birthday: state.birthday } : {}),
      },
    });
    // 快速翻页时丢弃过期响应，避免旧页数据覆盖新页。
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
    void enrichRows(result.items, seq);
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    if (
      error instanceof ApiClientError &&
      (error.code === 'FORBIDDEN' || error.code === 'TENANT_SCOPE_DENIED')
    ) {
      forbidden.value = true;
      loadFailed.value = error.message;
      return;
    }
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('business-resources.customers.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

const tags = ref<CustomerTag[]>([]);
const tagsLoading = ref(false);
const tagsError = ref('');

async function loadTags() {
  tagsLoading.value = true;
  tagsError.value = '';
  try {
    const result = await authStore.api.call('listCustomerTags');
    tags.value = result.tags;
  } catch (error) {
    tagsError.value =
      error instanceof ApiClientError ? error.message : $t('business-resources.customers.loadFailed');
  } finally {
    tagsLoading.value = false;
  }
}

const tagOptions = computed(() => tags.value.map((tag) => ({ label: tag.name, value: tag.id })));

const detailOpen = ref(false);
const detailCustomerId = ref<null | string>(null);
const formOpen = ref(false);
const editingCustomer = ref<CustomerDetail | null>(null);
const tagManagerOpen = ref(false);
const batchOpen = ref(false);
const selectedRowKeys = ref<string[]>([]);

async function applyState(patch: Partial<ListState>) {
  Object.assign(state, patch);
  if (state.page < 1) state.page = 1;
  // 换页或换筛选后旧选择已不在视野里，留着会让「批量打标」作用到看不见的客户。
  selectedRowKeys.value = [];
  await router.replace({ query: stateQuery(state) });
  await load();
}

watch(
  () => route.query,
  () => {
    const next = readState();
    if (isSameState(state, next)) return;
    Object.assign(state, next);
    selectedRowKeys.value = [];
    void load();
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    duplicateWarning.value = null;
    selectedRowKeys.value = [];
    detailCustomerId.value = null;
    detailOpen.value = false;
    void loadTags();
    void load();
  },
);

onMounted(() => {
  void loadTags();
  void load();
});

function submitKeyword() {
  // 契约 keyword 上限 100：超长会让请求整条被契约拒掉，页面看起来像「加载失败」。
  void applyState({ keyword: keywordInput.value.trim().slice(0, 100), page: 1 });
}

function onTagChange(value: unknown) {
  void applyState({ page: 1, tagId: typeof value === 'string' && value ? value : undefined });
}

/** 生日窗口走服务端筛（birthday_month_day 生成列），选中即重新查第一页。 */
function onBirthdayChange() {
  const value = birthdayFilter.value;
  void applyState({ birthday: isBirthdayWindow(value) ? value : undefined, page: 1 });
}

function resetFilters() {
  keywordInput.value = '';
  tagFilter.value = undefined;
  birthdayFilter.value = '';
  void applyState({ birthday: undefined, keyword: '', page: 1, tagId: undefined });
}

function onPageChange(nextPage: number, nextPageSize: number) {
  void applyState({ page: nextPageSize === state.pageSize ? nextPage : 1, pageSize: nextPageSize });
}

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

function toggleSort(field: CustomerSortField) {
  const nextOrder: SortOrder =
    state.sort === field && state.order === 'asc' ? 'desc' : 'asc';
  void applyState({ order: nextOrder, page: 1, sort: field });
}

function toggleSelect(id: string) {
  selectedRowKeys.value = selectedRowKeys.value.includes(id)
    ? selectedRowKeys.value.filter((key) => key !== id)
    : [...selectedRowKeys.value, id];
}

const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => selectedRowKeys.value.includes(item.id)),
);

function toggleSelectAll() {
  selectedRowKeys.value = allSelected.value ? [] : items.value.map((item) => item.id);
}

/* -------------------------------------------------------------- 导出 */

function downloadCsv(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * 导出走服务端 GET /api/customers/export：筛选条件与列表完全一致（keyword / tagId / 排序），
 * 「导出所选」额外带上勾选的客户 ID。
 *
 * 服务端只回结构化行（`customerExportResponseSchema`），CSV 编码、列顺序、表头文案和
 * 文件名都在这里定——列顺序属于展示层，放后端会让响应脱离契约校验。
 */
async function exportCustomers(scope: 'all' | 'selected') {
  if (exporting.value) return;
  if (scope === 'selected' && selectedRowKeys.value.length === 0) {
    message.warning($t('business-resources.customers.exportSelectedEmpty'));
    return;
  }
  exporting.value = true;
  try {
    const result = await authStore.api.call('exportCustomers', {
      body: {
        ...(state.keyword ? { keyword: state.keyword } : {}),
        ...(state.tagId ? { tagId: state.tagId } : {}),
        ...(scope === 'selected' ? { customerIds: selectedRowKeys.value } : {}),
        order: state.order,
        sort: state.sort,
      },
    });
    // 没有数据就不下载空文件：给用户一个只有表头的表格，等于让他以为导出坏了。
    if (result.items.length === 0) {
      message.info($t('business-resources.customers.exportEmpty'));
      return;
    }
    const header = CUSTOMER_EXPORT_COLUMNS.map((column) => $t(column.labelKey));
    const rows = result.items.map((row) =>
      CUSTOMER_EXPORT_COLUMNS.map((column) => customerExportCell(row, column)),
    );
    downloadCsv(csvDocument([header, ...rows]), customerExportFilename(new Date()));
    if (result.truncated) {
      // 被上限截断时如实说：不提示的话用户会拿半个文件当全量。
      message.warning(
        $t('business-resources.customers.exportTruncated', {
          exported: result.items.length,
          total: result.total,
        }),
        8,
      );
    } else {
      message.success($t('business-resources.customers.exportDone', { count: result.items.length }));
    }
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customers.exportFailed'),
    );
  } finally {
    exporting.value = false;
  }
}

function openDetail(record: CustomerListItem) {
  detailCustomerId.value = record.id;
  detailOpen.value = true;
}

function openCreate() {
  editingCustomer.value = null;
  formOpen.value = true;
}

async function openEdit(record: CustomerListItem) {
  try {
    const detail = await authStore.api.call('getCustomer', {
      params: { customerId: record.id },
    });
    editingCustomer.value = detail.customer;
    detailOpen.value = false;
    formOpen.value = true;
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customers.actionFailed'),
    );
  }
}

async function onSaved(payload: { customer: CustomerDetail; duplicates: CustomerDuplicate[] }) {
  duplicateWarning.value =
    payload.duplicates.length > 0
      ? { count: payload.duplicates.length, items: payload.duplicates }
      : null;
  editingCustomer.value = null;
  message.success($t('business-resources.customers.updated', { name: payload.customer.name }));
  await load();
}

async function onDeleted() {
  detailOpen.value = false;
  message.success($t('business-resources.customers.deleted'));
  await load();
  if (items.value.length === 0 && state.page > 1) await applyState({ page: state.page - 1 });
}

async function remove(record: CustomerListItem) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('deleteCustomer', { params: { customerId: record.id } });
    message.success($t('business-resources.customers.deleted'));
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.customers.deleteFailed'),
    );
  } finally {
    busy.value = false;
  }
}

/** 契约没有批量删除端点：逐个删除并统计失败数。 */
async function batchRemove() {
  if (busy.value || selectedRowKeys.value.length === 0) return;
  busy.value = true;
  let failed = 0;
  let removed = 0;
  for (const id of selectedRowKeys.value) {
    try {
      await authStore.api.call('deleteCustomer', { params: { customerId: id } });
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  busy.value = false;
  selectedRowKeys.value = [];
  await load();
  if (failed === 0) {
    message.success($t('business-resources.customers.batchDone', { count: removed }));
  } else {
    message.warning($t('business-resources.customers.batchPartial', { failed }));
  }
}

async function onTagsChanged() {
  await loadTags();
  await load();
}

async function onBatchApplied() {
  selectedRowKeys.value = [];
  await load();
}
</script>

<template>
  <div class="target-page customers-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-people"></i></span>
      <div>
        <h5>{{ $t('business-resources.customers.title') }}</h5>
        <p>{{ $t('business-resources.customers.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="customers-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('business-resources.customers.forbidden') }}
    </div>

    <template v-else>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <button v-if="canWrite" class="btn btn-sm btn-blue" type="button" @click="tagManagerOpen = true">
          <i class="bi bi-tags me-1"></i>{{ $t('business-resources.customers.tagManager') }}
        </button>
        <button v-if="canRestore" class="btn btn-sm btn-ored" type="button" @click="router.push('/customers/recycle')">
          {{ $t('business-resources.customers.recycleBin') }}
        </button>
        <button
          :disabled="exporting"
          class="btn btn-sm btn-muted"
          type="button"
          @click="exportCustomers('all')"
        >
          <i class="bi bi-download me-1"></i>{{ $t('business-resources.customers.exportAll') }}
        </button>
        <button
          v-if="selectedRowKeys.length > 0"
          :disabled="exporting"
          class="btn btn-sm btn-muted"
          type="button"
          @click="exportCustomers('selected')"
        >
          {{ $t('business-resources.customers.exportSelected') }}
        </button>
        <button v-if="canWrite" class="btn btn-sm btn-amber px-3" type="button" @click="openCreate">
          <i class="bi bi-plus-lg me-1"></i>{{ $t('business-resources.customers.add') }}
        </button>
        <template v-if="selectedRowKeys.length > 0">
          <span class="text-muted small">
            {{ $t('business-resources.customers.selectedCount', { count: selectedRowKeys.length }) }}
          </span>
          <button class="btn btn-sm btn-blue" type="button" @click="batchOpen = true">
            {{ $t('business-resources.customers.batchTag') }}
          </button>
          <Popconfirm
            :ok-text="$t('business-resources.customers.batchDelete')"
            :title="$t('business-resources.customers.batchConfirm', { count: selectedRowKeys.length })"
            @confirm="batchRemove"
          >
            <button class="btn btn-sm btn-ored" type="button">
              {{ $t('business-resources.customers.batchDelete') }}
            </button>
          </Popconfirm>
          <button class="btn btn-sm btn-outline-secondary ms-auto" type="button" @click="selectedRowKeys = []">
            {{ $t('business-resources.customers.cancelSelection') }}
          </button>
        </template>
      </div>

      <div v-if="duplicateWarning" class="alert alert-warning alert-dismissible" role="alert">
        <strong>{{ $t('shell.customers.duplicateTitle') }}</strong>
        <p class="mb-1">
          {{ $t('shell.customers.duplicateHint', { count: duplicateWarning.count }) }}
        </p>
        <ul class="mb-0 ps-3">
          <li v-for="item in duplicateWarning.items" :key="item.id">
            {{ item.name }}（{{ item.phoneMasked ?? $t('shell.customers.duplicatePhoneHidden') }}）
          </li>
        </ul>
        <button class="btn-close" type="button" aria-label="Close" @click="duplicateWarning = null"></button>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <label class="tx-sm text-muted mb-0">{{ $t('business-resources.customers.keywordLabel') }}</label>
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              :maxlength="100"
              class="w-70"
              :placeholder="$t('business-resources.customers.keywordPlaceholder')"
              @search="submitKeyword"
            />
            <label class="tx-sm text-muted mb-0">{{ $t('business-resources.customers.tagLabel') }}</label>
            <Select
              v-model:value="tagFilter"
              allow-clear
              class="w-40"
              :loading="tagsLoading"
              :options="tagOptions"
              :placeholder="$t('business-resources.customers.tagAll')"
              @change="onTagChange"
            />
            <label class="tx-sm text-muted mb-0">{{ $t('business-resources.customers.birthdayLabel') }}</label>
            <select v-model="birthdayFilter" class="form-select form-select-sm oms-filter-select" @change="onBirthdayChange">
              <option v-for="value in BIRTHDAY_FILTER_VALUES" :key="value" :value="value">
                {{
                  value === ''
                    ? $t('business-resources.customers.birthdayAll')
                    : value === 'month'
                      ? $t('business-resources.customers.birthdayThisMonth')
                      : $t('business-resources.customers.birthday30')
                }}
              </option>
            </select>
            <button class="btn btn-sm btn-primary oms-filter-btn" type="button" @click="submitKeyword">
              <i class="bi bi-search me-1"></i>{{ $t('business-resources.customers.search') }}
            </button>
            <button class="btn btn-sm btn-muted oms-filter-btn" type="button" @click="resetFilters">
              {{ $t('business-resources.customers.reset') }}
            </button>
            <span class="text-muted tx-sm ms-auto">
              {{ $t('business-resources.customers.total', { total }) }}
            </span>
          </div>
          <p v-if="tagsError" class="text-danger small mb-0 mt-2" role="alert">
            {{ tagsError }}
            <button class="btn btn-sm btn-link p-0 ms-1" type="button" @click="loadTags">
              {{ $t('business-resources.customers.retry') }}
            </button>
          </p>
        </div>
      </div>

      <div v-if="loadFailed && !forbidden" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <span class="small d-block">{{ $t('business-resources.customers.errorHint') }}</span>
        <button class="btn btn-sm btn-light mt-2" type="button" @click="load">
          {{ $t('business-resources.customers.retry') }}
        </button>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th v-if="canWrite" style="width: 44px">
                  <input
                    :checked="allSelected"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelectAll"
                  />
                </th>
                <th class="sortable" style="width: 180px" @click="toggleSort('name')">
                  {{ $t('business-resources.customers.colName') }}
                  <span v-if="state.sort === 'name'">{{ state.order === 'asc' ? '↑' : '↓' }}</span>
                </th>
                <th style="width: 130px">{{ $t('business-resources.customers.colPhone') }}</th>
                <th style="width: 150px">{{ $t('business-resources.customers.colIdNumber') }}</th>
                <th style="width: 70px">{{ $t('business-resources.customers.colGender') }}</th>
                <th style="width: 70px">{{ $t('business-resources.customers.colAge') }}</th>
                <th style="width: 110px">{{ $t('business-resources.customers.colBirthday') }}</th>
                <th style="width: 130px">{{ $t('business-resources.customers.colSource') }}</th>
                <th>{{ $t('business-resources.customers.colRemark') }}</th>
                <th style="width: 150px">{{ $t('business-resources.customers.colTags') }}</th>
                <th style="width: 80px">{{ $t('business-resources.customers.colAttachments') }}</th>
                <th style="width: 100px">{{ $t('business-resources.customers.colCreator') }}</th>
                <th style="width: 80px">{{ $t('business-resources.customers.colOrders') }}</th>
                <th style="width: 100px">{{ $t('business-resources.customers.colSpend') }}</th>
                <th style="width: 200px">{{ $t('business-resources.customers.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="record in items" :key="record.id">
                <td v-if="canWrite">
                  <input
                    :checked="selectedRowKeys.includes(record.id)"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelect(record.id)"
                  />
                </td>
                <td>
                  <button class="btn btn-link p-0 text-decoration-none" type="button" @click="openDetail(record)">
                    {{ record.name }}
                  </button>
                </td>
                <td>{{ record.phoneMasked ?? '-' }}</td>
                <td>{{ rowDetailCell(rowDetail(record.id).idNumberMasked) }}</td>
                <td>{{ customerGenderLabel(record.gender, $t) }}</td>
                <td>{{ computeAge(rowDetail(record.id).birthday) }}</td>
                <td>{{ rowDetailCell(rowDetail(record.id).birthday) }}</td>
                <td>{{ record.sourceName ?? '-' }}</td>
                <td class="text-truncate" style="max-width: 200px">
                  {{ rowDetailCell(rowDetail(record.id).remark) }}
                </td>
                <td>
                  <span
                    v-for="tag in record.tags"
                    :key="tag.id"
                    class="badge bg-light text-dark border me-1"
                    :style="tag.color ? { color: tag.color, borderColor: tag.color } : undefined"
                  >
                    {{ tag.name }}
                  </span>
                  <span v-if="record.tags.length === 0">-</span>
                </td>
                <td>
                  <button class="btn btn-link p-0" type="button" @click="openDetail(record)">
                    {{ $t('business-resources.customers.attachmentsManage') }}
                  </button>
                </td>
                <td>{{ rowDetailCell(record.createdByName) }}</td>
                <td>{{ record.orderCount }}</td>
                <td>{{ formatMoney(record.totalSpent) }}</td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <button class="btn btn-sm btn-light" type="button" @click="openDetail(record)">
                      {{ $t('business-resources.customers.view') }}
                    </button>
                    <button class="btn btn-sm btn-light" type="button" @click="openEdit(record)">
                      {{ $t('business-resources.customers.edit') }}
                    </button>
                    <Popconfirm
                      :ok-text="$t('business-resources.customers.delete')"
                      :title="$t('business-resources.customers.deleteConfirm', { name: record.name })"
                      @confirm="remove(record)"
                    >
                      <button class="btn btn-sm btn-outline-danger" type="button">
                        {{ $t('business-resources.customers.delete') }}
                      </button>
                    </Popconfirm>
                  </div>
                  <button v-else class="btn btn-sm btn-light" type="button" @click="openDetail(record)">
                    {{ $t('business-resources.customers.view') }}
                  </button>
                </td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" :colspan="canWrite ? 15 : 14">…</td>
              </tr>
              <tr v-else-if="items.length === 0">
                <td class="text-center text-muted py-4" :colspan="canWrite ? 15 : 14">
                  {{ state.keyword || state.tagId ? $t('business-resources.customers.emptyNoMatch') : $t('business-resources.customers.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="total > 0" class="d-flex justify-content-end p-3">
          <Pagination
            :current="state.page"
            :page-size="state.pageSize"
            :page-size-options="pageSizeOptions"
            show-quick-jumper
            show-size-changer
            :total="total"
            @change="onPageChange"
          />
        </div>
      </div>
</template>

    <CustomerDetailDrawer
      v-model:open="detailOpen"
      :can-write="canWrite"
      :customer-id="detailCustomerId"
      @deleted="onDeleted"
      @edit="openEdit"
    />
    <CustomerFormModal
      v-model:open="formOpen"
      :customer="editingCustomer"
      :tags="tags"
      @saved="onSaved"
    />
    <CustomerTagManagerModal v-model:open="tagManagerOpen" :tags="tags" @changed="onTagsChanged" />
    <CustomerBatchTagModal
      v-model:open="batchOpen"
      :customer-ids="selectedRowKeys"
      :tags="tags"
      @applied="onBatchApplied"
    />
</div>
</template>
