<script lang="ts" setup>
import type {
  Permission,
  TourRoute,
  TourRouteRecycleBinItem,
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
import {
  fetchAllPagesDetailed,
  LOOKUP_MAX_PAGES,
  LOOKUP_PAGE_SIZE,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from '#/views/trade/order/lookup-options';

import { regionNameChoices } from '../../regions/regions-display';
import ShareLinkModal from '../share/share-link-modal.vue';
import {
  distinctValues,
  filterRoutes,
  ROUTE_GROUP_STATUS_VALUES,
  ROUTE_TYPE_VALUES,
  routeCellText,
  routeGroupStatusLabel,
  routeTypeLabel,
  selfGroupStats,
} from './route-display';
import RouteItineraryDrawer from './route-itinerary-drawer.vue';

defineOptions({ name: 'TradeRoutes' });

/**
 * 目标站 /routes（evidence/pages/routes.json）：
 * 表头 = 线路名称 / 类型 / 所属地区 / 出发城市 / 天数 / 描述 / 添加人 / 关联订单 / 订单金额 / 状态 / 操作；
 * 筛选 = 关键词 / 地区（全部地区）/ 类型（全部类型）；工具条 = 自组团统计 / 回收站 / 添加线路。
 *
 * 添加人 / 关联订单 / 订单金额 取契约里的 createdByName / orderCount / orderAmount
 * （由 list_route_metrics 按 route_name 快照聚合，口径见迁移 20261216100004）；
 * 自组团另有成团人数下限 / 成团截止 / 成团状态三个真字段（表单可填、列表可见）；
 * 地区与类型筛选服务端不认（listRoutes 只有 keyword / activeOnly），开启时拉全部分页再过滤。
 */
const authStore = useAuthStore();

const keywordInput = ref('');
const keyword = ref('');
const regionFilter = ref('');
const typeFilter = ref('');
const page = ref(1);
const pageSize = ref<number>(DEFAULT_PAGE_SIZE);

const items = ref<TourRoute[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const lookupWarning = ref('');
const selected = ref<Set<string>>(new Set());
const busy = ref(false);

const formOpen = ref(false);
const editing = ref<null | TourRoute>(null);
const formError = ref('');
const form = reactive({
  days: 1,
  departureCity: '',
  groupDeadline: '',
  groupStatus: 'forming',
  isSelfGroup: false,
  minParticipants: null as null | number | string,
  name: '',
  region: '',
  remark: '',
  routeType: '',
});

/**
 * 行程抽屉：只看线路的只读角色也要能开（route.read 就够），
 * 所以入口按钮**不在** v-if="canWrite" 那个操作块里，能不能写由抽屉自己拿 canWrite 控制。
 */
const itineraryOpen = ref(false);
const itineraryRoute = ref<null | TourRoute>(null);
const shareOpen = ref(false);
const shareRoute = ref<null | TourRoute>(null);

const statsOpen = ref(false);
const statsLoading = ref(false);
const stats = ref(selfGroupStats([]));

/** 回收站独立分页与关键词：复用主列表的 page 会让「在回收站里搜一下」把列表也换掉。 */
const recycleOpen = ref(false);
const recycleItems = ref<TourRouteRecycleBinItem[]>([]);
const recycleTotal = ref(0);
const recyclePage = ref(1);
const recyclePageSize = ref<number>(DEFAULT_PAGE_SIZE);
const recycleKeywordInput = ref('');
const recycleKeyword = ref('');
const recycleLoading = ref(false);
const recycleFailed = ref('');
const recycleBusyId = ref('');
let recycleRequestSeq = 0;
const recycleTotalPages = computed(() =>
  Math.max(1, Math.ceil(recycleTotal.value / recyclePageSize.value)),
);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.ROUTE_READ),
);
const canWrite = computed(() =>
  permissions.value.includes(PERMISSIONS.ROUTE_WRITE),
);
/** 回收站门禁用 route.restore：服务端同样只认这个权限，隐藏按钮只影响体验。 */
const canRestore = computed(() =>
  permissions.value.includes(PERMISSIONS.ROUTE_RESTORE),
);

const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
/** 线路列表的请求序号：筛选/翻页连续触发时，慢返回的旧响应不能覆盖新一轮的列表与提示。 */
let listRequestSeq = 0;
const totalPages = computed(() =>
  Math.max(1, Math.ceil(total.value / pageSize.value)),
);
const filterActive = computed(() =>
  Boolean(regionFilter.value || typeFilter.value),
);
const allSelected = computed(
  () =>
    items.value.length > 0 &&
    items.value.every((item) => selected.value.has(item.id)),
);

/** 地区主数据的名字（GET /api/regions），树序。取不到只影响下拉，不影响线路列表。 */
const regionNames = ref<string[]>([]);

/** 地区下拉 = 主数据名字 ∪ 历史线路里出现过的自由文本值：老数据不能因为没建地区就选不出来。 */
const regionOptions = computed(() => {
  const values = new Set<string>(regionNames.value);
  for (const value of distinctValues(items.value.map((item) => item.region))) {
    values.add(value);
  }
  return [...values].toSorted((left, right) => left.localeCompare(right, 'zh-Hans-CN'));
});

async function loadRegions() {
  if (!canRead.value) return;
  try {
    const result = await authStore.api.call('listRegions', { body: {} });
    regionNames.value = regionNameChoices(result.items);
  } catch {
    // 地区主数据取不到不阻塞线路列表：下拉退化成历史值，输入框仍可手输。
    regionNames.value = [];
  }
}

/**
 * 手输的新地区名先落库，再存线路 —— 否则这条线路的地区永远只在自由文本里，
 * 地区树（按主数据建）看不到它。已是主数据则跳过；重名等失败不拦线路保存。
 */
async function ensureRegion(name: string) {
  if (!name || regionNames.value.includes(name)) return;
  try {
    await authStore.api.call('createRegion', { body: { name } });
    regionNames.value = [...regionNames.value, name].toSorted((left, right) =>
      left.localeCompare(right, 'zh-Hans-CN'),
    );
  } catch {
    // 409 重名或权限不足都照存线路：地区名本来就是自由文本列。
  }
}

function routePageLoader() {
  return (page: number, pageSize: number) =>
    authStore.api.call('listRoutes', {
      body: {
        page,
        pageSize,
        ...(keyword.value ? { keyword: keyword.value } : {}),
      },
    });
}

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
      let collected: TourRoute[] = [];
      try {
        const result = await fetchAllPagesDetailed(routePageLoader());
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
        const partial = partialItemsOf<TourRoute>(error_);
        if (partial.length === 0) throw error_;
        collected = partial;
        lookupWarning.value = $t('shell.common.lookupPartialFailed', {
          count: partial.length,
        });
      }
      const filtered = filterRoutes(collected, {
        region: regionFilter.value,
        type: typeFilter.value,
      });
      total.value = filtered.length;
      const start = (page.value - 1) * pageSize.value;
      items.value = filtered.slice(start, start + pageSize.value);
    } else {
      const result = await authStore.api.call('listRoutes', {
        body: {
          page: page.value,
          pageSize: pageSize.value,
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
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.routes.loadFailed');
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
  regionFilter.value = '';
  typeFilter.value = '';
  page.value = 1;
  void load();
}

function changePage(nextPage: number, nextPageSize: number) {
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
    const result = await authStore.api.call('listRouteRecycleBin', {
      body: {
        page: recyclePage.value,
        pageSize: recyclePageSize.value,
        ...(recycleKeyword.value ? { keyword: recycleKeyword.value } : {}),
      },
    });
    // 丢弃过期响应：连打关键词时旧请求不能覆盖新结果。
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
        : $t('business-resources.routes.recycleLoadFailed');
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
  recyclePageSize.value = next;
  recyclePage.value = 1;
  void loadRecycleBin();
}

async function restore(item: TourRouteRecycleBinItem) {
  if (recycleBusyId.value) return;
  recycleBusyId.value = item.id;
  try {
    await authStore.api.call('restoreRoute', { params: { routeId: item.id } });
    message.success(
      $t('business-resources.routes.restoreDone', { name: item.name }),
    );
    await loadRecycleBin();
    // 恢复出来的线路要立刻能在下单页选到。
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.routes.restoreFailed'),
    );
  } finally {
    recycleBusyId.value = '';
  }
}

function openCreate() {
  editing.value = null;
  Object.assign(form, {
    days: 1,
    departureCity: '',
    groupDeadline: '',
    groupStatus: 'forming',
    isSelfGroup: false,
    minParticipants: null,
    name: '',
    region: '',
    remark: '',
    routeType: '',
  });
  formError.value = '';
  formOpen.value = true;
}

function openItinerary(route: TourRoute) {
  itineraryRoute.value = route;
  itineraryOpen.value = true;
}

function openShare(route: TourRoute) {
  shareRoute.value = route;
  shareOpen.value = true;
}

/** 行程保存后重拉列表：操作列的天数徽标读的是 listRoutes 的行程计数。 */
function onItinerarySaved() {
  void load();
}

function openEdit(route: TourRoute) {
  editing.value = route;
  Object.assign(form, {
    days: route.days ?? 1,
    departureCity: route.departureCity ?? '',
    groupDeadline: route.groupDeadline ?? '',
    groupStatus: route.groupStatus ?? 'forming',
    isSelfGroup: route.isSelfGroup,
    minParticipants: route.minParticipants ?? null,
    name: route.name,
    region: route.region ?? '',
    remark: route.remark ?? '',
    routeType: route.routeType ?? '',
  });
  formError.value = '';
  formOpen.value = true;
}

/** 目标站把 名称 / 类型 / 地区 / 出发城市 / 天数 都标必填，本地同口径。 */
async function submitForm() {
  if (busy.value) return;
  formError.value = '';
  const name = form.name.trim();
  if (!name) {
    formError.value = $t('business-resources.routes.nameRequired');
    return;
  }
  if (!form.routeType) {
    formError.value = $t('business-resources.routes.typeRequired');
    return;
  }
  if (!form.region.trim()) {
    formError.value = $t('business-resources.routes.regionRequired');
    return;
  }
  if (!form.departureCity.trim()) {
    formError.value = $t('business-resources.routes.departureRequired');
    return;
  }
  if (!form.days || form.days < 1) {
    formError.value = $t('business-resources.routes.daysRequired');
    return;
  }

  busy.value = true;
  try {
    const region = form.region.trim();
    await ensureRegion(region);
    const payload = {
      days: form.days,
      departureCity: form.departureCity.trim(),
      groupDeadline: form.groupDeadline.trim() || null,
      groupStatus: form.groupStatus,
      isSelfGroup: form.isSelfGroup,
      // 空输入框的 v-model.number 会给空字符串，契约只接受 number 或 null。
      minParticipants:
        form.minParticipants === null || form.minParticipants === ''
          ? null
          : Number(form.minParticipants),
      name,
      region,
      remark: form.remark.trim() || null,
      routeType: form.routeType,
    };
    if (editing.value) {
      await authStore.api.call('updateRoute', {
        body: payload,
        params: { routeId: editing.value.id },
      });
      message.success($t('business-resources.routes.updated', { name }));
    } else {
      await authStore.api.call('createRoute', { body: payload });
      message.success($t('business-resources.routes.created', { name }));
      page.value = 1;
    }
    formOpen.value = false;
    editing.value = null;
    await load();
  } catch (error) {
    if (error instanceof ApiClientError) {
      formError.value =
        error.code === 'CONFLICT'
          ? $t('business-resources.routes.nameConflict')
          : error.message;
    } else {
      formError.value = $t('business-resources.routes.saveFailed');
    }
  } finally {
    busy.value = false;
  }
}

async function toggleActive(route: TourRoute) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('updateRoute', {
      body: { isActive: !route.isActive },
      params: { routeId: route.id },
    });
    message.success(
      route.isActive
        ? $t('business-resources.routes.disabled')
        : $t('business-resources.routes.enabled'),
    );
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.routes.actionFailed'),
    );
  } finally {
    busy.value = false;
  }
}

/** 删除不做引用阻断：订单存的是线路名称快照。 */
async function remove(route: TourRoute) {
  if (busy.value) return;
  busy.value = true;
  try {
    await authStore.api.call('deleteRoute', { params: { routeId: route.id } });
    message.success($t('business-resources.routes.deleted'));
    await load();
  } catch (error) {
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.routes.deleteFailed'),
    );
  } finally {
    busy.value = false;
  }
}

async function batchRemove() {
  if (busy.value || selected.value.size === 0) return;
  busy.value = true;
  let failed = 0;
  let removed = 0;
  for (const id of selected.value) {
    try {
      await authStore.api.call('deleteRoute', { params: { routeId: id } });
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
      $t('business-resources.routes.batchDone', { count: removed }),
    );
  } else {
    message.warning($t('business-resources.routes.batchPartial', { failed }));
  }
}

/** 统计口径是全部线路，不是当前页：打开时按同样上限拉全量再算。 */
async function openStats() {
  statsOpen.value = true;
  statsLoading.value = true;
  try {
    const result = await fetchAllPagesDetailed(routePageLoader());
    stats.value = selfGroupStats(result.items);
    if (result.truncated) {
      message.warning(
        $t(lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated', {
          count: result.items.length,
        }),
      );
    }
  } catch (error) {
    stats.value = selfGroupStats([]);
    message.error(
      error instanceof ApiClientError
        ? error.message
        : $t('business-resources.routes.loadFailed'),
    );
  } finally {
    statsLoading.value = false;
  }
}

onMounted(() => {
  void load();
  void loadRegions();
});
</script>

<template>
  <div class="target-page routes-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"
        ><i class="bi bi-signpost-split"></i
      ></span>
      <div>
        <h5>{{ $t('business-resources.routes.title') }}</h5>
        <p>{{ $t('business-resources.routes.description') }}</p>
      </div>
    </div>

    <div
      v-if="!canRead"
      class="alert alert-warning"
      data-testid="routes-no-permission"
    >
      <i class="bi bi-shield-lock me-2"></i
      >{{ $t('business-resources.routes.forbidden') }}
    </div>

    <template v-else>
      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <button class="btn btn-sm btn-blue" type="button" @click="openStats">
          <i class="bi bi-bar-chart me-1"></i
          >{{ $t('business-resources.routes.selfGroupStats') }}
        </button>
        <button
          v-if="canRestore"
          class="btn btn-sm btn-ored"
          data-testid="routes-recycle-open"
          type="button"
          @click="openRecycleBin"
        >
          {{ $t('business-resources.routes.recycleBin') }}
        </button>
        <button
          v-if="canWrite"
          class="btn btn-sm btn-green px-3"
          type="button"
          @click="openCreate"
        >
          <i class="bi bi-plus-lg me-1"></i
          >{{ $t('business-resources.routes.add') }}
        </button>
        <template v-if="canWrite && selected.size > 0">
          <span class="text-muted small">
            {{
              $t('business-resources.routes.selectedCount', {
                count: selected.size,
              })
            }}
          </span>
          <Popconfirm
            :ok-text="$t('business-resources.routes.batchDelete')"
            :title="
              $t('business-resources.routes.batchConfirm', {
                count: selected.size,
              })
            "
            @confirm="batchRemove"
          >
            <button class="btn btn-sm btn-ored" type="button">
              {{ $t('business-resources.routes.batchDelete') }}
            </button>
          </Popconfirm>
          <button
            class="btn btn-sm btn-outline-secondary ms-auto"
            type="button"
            @click="selected = new Set()"
          >
            {{ $t('business-resources.routes.cancelSelection') }}
          </button>
        </template>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <label class="tx-sm text-muted mb-0">{{
              $t('business-resources.routes.keywordLabel')
            }}</label>
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-60"
              :placeholder="$t('business-resources.routes.keywordPlaceholder')"
              @search="search"
            />
            <label class="tx-sm text-muted mb-0">{{
              $t('business-resources.routes.regionLabel')
            }}</label>
            <select
              v-model="regionFilter"
              class="form-select form-select-sm oms-filter-select"
            >
              <option value="">
                {{ $t('business-resources.routes.regionPlaceholder') }}
              </option>
              <option
                v-for="region in regionOptions"
                :key="region"
                :value="region"
              >
                {{ region }}
              </option>
            </select>
            <label class="tx-sm text-muted mb-0">{{
              $t('business-resources.routes.typeLabel')
            }}</label>
            <select
              v-model="typeFilter"
              class="form-select form-select-sm oms-filter-select"
            >
              <option value="">
                {{ $t('business-resources.routes.typePlaceholder') }}
              </option>
              <option
                v-for="type in ROUTE_TYPE_VALUES"
                :key="type"
                :value="type"
              >
                {{ routeTypeLabel(type, $t) }}
              </option>
            </select>
            <button
              class="btn btn-sm btn-primary oms-filter-btn"
              type="button"
              @click="search"
            >
              <i class="bi bi-search me-1"></i
              >{{ $t('business-resources.routes.search') }}
            </button>
            <button
              class="btn btn-sm btn-muted oms-filter-btn"
              type="button"
              @click="resetAll"
            >
              {{ $t('business-resources.routes.reset') }}
            </button>
            <span class="text-muted tx-sm ms-auto">
              {{ $t('business-resources.routes.total', { total }) }}
            </span>
          </div>
        </div>
      </div>

      <p v-if="filterActive" class="text-muted small">
        {{ $t('business-resources.routes.filterScopeNote') }}
      </p>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        {{ loadFailed }}
        <button class="btn btn-sm btn-light ms-2" type="button" @click="load">
          {{ $t('business-resources.routes.retry') }}
        </button>
      </div>
      <div
        v-if="lookupWarning"
        class="alert alert-warning py-2 d-flex align-items-center gap-2"
        role="alert"
      >
        <span>{{ lookupWarning }}</span>
        <button class="btn btn-sm btn-link p-0" type="button" @click="load">
          {{ $t('business-resources.routes.retry') }}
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
                <th>{{ $t('business-resources.routes.colName') }}</th>
                <th style="width: 120px">
                  {{ $t('business-resources.routes.colType') }}
                </th>
                <th style="width: 110px">
                  {{ $t('business-resources.routes.colRegion') }}
                </th>
                <th style="width: 110px">
                  {{ $t('business-resources.routes.colDeparture') }}
                </th>
                <th style="width: 70px">
                  {{ $t('business-resources.routes.colDays') }}
                </th>
                <th>{{ $t('business-resources.routes.colDesc') }}</th>
                <th style="width: 100px">
                  {{ $t('business-resources.routes.colCreator') }}
                </th>
                <th style="width: 90px">
                  {{ $t('business-resources.routes.colOrders') }}
                </th>
                <th style="width: 110px">
                  {{ $t('business-resources.routes.colAmount') }}
                </th>
                <th style="width: 90px">
                  {{ $t('business-resources.routes.colStatus') }}
                </th>
                <th style="width: 180px">
                  {{ $t('business-resources.routes.colAction') }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="route in items" :key="route.id">
                <td v-if="canWrite">
                  <input
                    :checked="selected.has(route.id)"
                    class="form-check-input"
                    type="checkbox"
                    @change="toggleSelect(route.id)"
                  />
                </td>
                <td>
                  {{ route.name }}
                  <span
                    v-if="route.isSelfGroup"
                    class="badge bg-info-subtle text-info-emphasis ms-1"
                  >
                    {{ $t('business-resources.routes.selfGroupBadge') }}
                  </span>
                  <span
                    v-if="route.groupStatus && route.groupStatus !== 'forming'"
                    class="badge ms-1"
                    :class="
                      route.groupStatus === 'confirmed'
                        ? 'bg-success-subtle text-success-emphasis'
                        : 'bg-danger-subtle text-danger-emphasis'
                    "
                  >
                    {{ routeGroupStatusLabel(route.groupStatus, $t) }}
                  </span>
                </td>
                <td>{{ routeTypeLabel(route.routeType, $t) }}</td>
                <td>{{ routeCellText(route.region) }}</td>
                <td>{{ routeCellText(route.departureCity) }}</td>
                <td>{{ route.days ?? '-' }}</td>
                <td class="text-truncate" style="max-width: 220px">
                  {{ routeCellText(route.remark) }}
                </td>
                <td>{{ routeCellText(route.createdByName) }}</td>
                <td>{{ route.orderCount }}</td>
                <td>{{ formatMoney(route.orderAmount) }}</td>
                <td>
                  <span
                    :class="
                      route.isActive
                        ? 'badge bg-success-subtle text-success-emphasis'
                        : 'badge bg-secondary-subtle text-secondary-emphasis'
                    "
                  >
                    {{
                      route.isActive
                        ? $t('business-resources.routes.statusActive')
                        : $t('business-resources.routes.statusInactive')
                    }}
                  </span>
                </td>
                <td>
                  <div class="d-flex flex-wrap gap-1">
                    <!--
                      行程入口对「有 route.read 的所有角色」可见（销售/财务只读看行程），
                      所以它不能放进下面 v-if="canWrite" 的写操作块里。
                    -->
                    <button
                      v-if="canRead"
                      class="btn btn-sm btn-light"
                      data-testid="route-itinerary-open"
                      type="button"
                      @click="openItinerary(route)"
                    >
                      {{ $t('business-resources.routes.itinerary.entry') }}
                      <span
                        v-if="(route.itineraryDayCount ?? 0) > 0"
                        class="badge bg-info-subtle text-info-emphasis ms-1"
                      >
                        {{ route.itineraryDayCount }}
                      </span>
                    </button>
                    <template v-if="canWrite">
                      <button
                        class="btn btn-sm btn-light"
                        data-testid="route-share-open"
                        type="button"
                        @click="openShare(route)"
                      >
                        {{ $t('business-resources.routes.share') }}
                      </button>
                      <button
                        class="btn btn-sm btn-light"
                        type="button"
                        @click="openEdit(route)"
                      >
                        {{ $t('business-resources.routes.edit') }}
                      </button>
                      <button
                        class="btn btn-sm btn-light"
                        type="button"
                        @click="toggleActive(route)"
                      >
                        {{
                          route.isActive
                            ? $t('business-resources.routes.disable')
                            : $t('business-resources.routes.enable')
                        }}
                      </button>
                      <Popconfirm
                        :ok-text="$t('business-resources.routes.delete')"
                        :title="
                          $t('business-resources.routes.deleteConfirm', {
                            name: route.name,
                          })
                        "
                        @confirm="remove(route)"
                      >
                        <button
                          class="btn btn-sm btn-outline-danger"
                          type="button"
                        >
                          {{ $t('business-resources.routes.delete') }}
                        </button>
                      </Popconfirm>
                    </template>
                  </div>
                </td>
              </tr>
              <tr v-if="loading">
                <td class="text-center text-muted py-4" colspan="12">…</td>
              </tr>
              <tr v-else-if="items.length === 0">
                <td class="text-center text-muted py-4" colspan="12">
                  {{ $t('business-resources.routes.empty') }}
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
          ? $t('business-resources.routes.editTitle')
          : $t('business-resources.routes.addTitle')
      "
      @update:open="formOpen = $event"
    >
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.routes.formName') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model="form.name"
          class="form-control"
          maxlength="100"
          :placeholder="$t('business-resources.routes.formNamePlaceholder')"
          type="text"
        />
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.routes.formType') }}
          <span class="text-danger">*</span></label
        >
        <select id="route-type" v-model="form.routeType" class="form-select">
          <option value="">
            {{ $t('business-resources.routes.formRequiredSelect') }}
          </option>
          <option v-for="type in ROUTE_TYPE_VALUES" :key="type" :value="type">
            {{ routeTypeLabel(type, $t) }}
          </option>
        </select>
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.routes.formRegion') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model="form.region"
          class="form-control"
          list="routes-region-options"
          maxlength="50"
          :placeholder="$t('business-resources.routes.formRegionPlaceholder')"
          type="text"
        />
        <datalist id="routes-region-options">
          <option v-for="region in regionOptions" :key="region" :value="region"></option>
        </datalist>
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.routes.formDeparture') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model="form.departureCity"
          class="form-control"
          maxlength="50"
          type="text"
        />
      </div>
      <div class="mb-3">
        <label class="form-label"
          >{{ $t('business-resources.routes.formDays') }}
          <span class="text-danger">*</span></label
        >
        <input
          v-model.number="form.days"
          class="form-control"
          max="365"
          min="1"
          type="number"
        />
      </div>
      <div class="mb-3">
        <label class="form-label">{{
          $t('business-resources.routes.formDesc')
        }}</label>
        <textarea
          v-model="form.remark"
          class="form-control"
          maxlength="2000"
          :placeholder="$t('business-resources.routes.formDescPlaceholder')"
          rows="2"
        ></textarea>
      </div>
      <div class="form-check mb-2">
        <input
          id="route-self-group"
          v-model="form.isSelfGroup"
          class="form-check-input"
          type="checkbox"
        />
        <label class="form-check-label" for="route-self-group">{{
          $t('business-resources.routes.formSelfGroupHint')
        }}</label>
      </div>
      <div class="row g-2 mb-2">
        <div class="col-6">
          <label class="form-label" for="route-min-participants">{{
            $t('business-resources.routes.formMinParticipants')
          }}</label>
          <input
            id="route-min-participants"
            v-model.number="form.minParticipants"
            class="form-control"
            max="1000"
            min="1"
            :placeholder="$t('business-resources.routes.formOptional')"
            type="number"
          />
        </div>
        <div class="col-6">
          <label class="form-label" for="route-group-deadline">{{
            $t('business-resources.routes.formGroupDeadline')
          }}</label>
          <input
            id="route-group-deadline"
            v-model="form.groupDeadline"
            class="form-control"
            type="date"
          />
        </div>
      </div>
      <div class="mb-3">
        <label class="form-label" for="route-group-status">{{
          $t('business-resources.routes.formGroupStatus')
        }}</label>
        <select
          id="route-group-status"
          v-model="form.groupStatus"
          class="form-select"
        >
          <option
            v-for="status in ROUTE_GROUP_STATUS_VALUES"
            :key="status"
            :value="status"
          >
            {{ routeGroupStatusLabel(status, $t) }}
          </option>
        </select>
      </div>
      <p v-if="formError" class="text-danger small mb-0" role="alert">
        {{ formError }}
      </p>
      <div class="d-flex justify-content-end gap-2 mt-3">
        <button
          class="btn btn-sm btn-muted"
          type="button"
          @click="formOpen = false"
        >
          {{ $t('business-resources.routes.cancel') }}
        </button>
        <button
          class="btn btn-sm btn-primary"
          type="button"
          :disabled="busy"
          @click="submitForm"
        >
          {{ $t('business-resources.routes.save') }}
        </button>
      </div>
    </Modal>

    <Modal
      :footer="null"
      :open="statsOpen"
      :title="$t('business-resources.routes.statsTitle')"
      @update:open="statsOpen = $event"
    >
      <p v-if="statsLoading" class="text-muted small mb-0">…</p>
      <template v-else>
        <dl class="row mb-2 small">
          <dt class="col-6">
            {{ $t('business-resources.routes.statsTotal') }}
          </dt>
          <dd class="col-6 text-end">{{ stats.total }}</dd>
          <dt class="col-6">
            {{ $t('business-resources.routes.statsSelfGroup') }}
          </dt>
          <dd class="col-6 text-end">{{ stats.selfGroup }}</dd>
          <dt class="col-6">
            {{ $t('business-resources.routes.statsNonSelfGroup') }}
          </dt>
          <dd class="col-6 text-end">{{ stats.nonSelfGroup }}</dd>
          <dt class="col-6">{{ $t('business-resources.routes.statsRate') }}</dt>
          <dd class="col-6 text-end">{{ stats.rate }}</dd>
        </dl>
        <p class="text-muted small mb-0">
          {{
            stats.total === 0
              ? $t('business-resources.routes.statsEmpty')
              : $t('business-resources.routes.statsNote', {
                  limit: LOOKUP_MAX_PAGES * LOOKUP_PAGE_SIZE,
                })
          }}
        </p>
      </template>
      <div class="d-flex justify-content-end mt-3">
        <button
          class="btn btn-sm btn-muted"
          type="button"
          @click="statsOpen = false"
        >
          {{ $t('business-resources.routes.statsClose') }}
        </button>
      </div>
    </Modal>

    <Modal
      :footer="null"
      :open="recycleOpen"
      :title="$t('business-resources.routes.recycleBin')"
      :width="760"
      data-testid="routes-recycle-modal"
      @update:open="recycleOpen = $event"
    >
      <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
        <InputSearch
          v-model:value="recycleKeywordInput"
          :placeholder="$t('business-resources.routes.keywordPlaceholder')"
          allow-clear
          class="w-60"
          @search="searchRecycleBin"
        />
        <button
          class="btn btn-sm btn-primary oms-filter-btn"
          type="button"
          @click="searchRecycleBin"
        >
          {{ $t('business-resources.routes.search') }}
        </button>
        <button
          class="btn btn-sm btn-light"
          type="button"
          @click="resetRecycleBin"
        >
          {{ $t('business-resources.routes.reset') }}
        </button>
        <span class="text-muted small ms-auto">
          {{
            $t('business-resources.routes.recycleTotal', {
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
          {{ $t('business-resources.routes.retry') }}
        </button>
      </div>

      <div class="table-responsive oms-table-scroll">
        <table class="table oms-data-table table-hover align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">{{ $t('business-resources.routes.colName') }}</th>
              <th scope="col">{{ $t('business-resources.routes.colType') }}</th>
              <th scope="col">{{ $t('business-resources.routes.colDays') }}</th>
              <th scope="col">
                {{ $t('business-resources.routes.colDeletedAt') }}
              </th>
              <th class="text-end" scope="col">
                {{ $t('business-resources.routes.colAction') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in recycleItems" :key="item.id">
              <td>{{ item.name }}</td>
              <td>{{ item.routeType || '—' }}</td>
              <td>{{ item.days ?? '—' }}</td>
              <td>{{ formatDateTime(item.deletedAt) }}</td>
              <td class="text-end">
                <Popconfirm
                  :cancel-text="$t('business-resources.routes.cancel')"
                  :ok-text="$t('business-resources.routes.restore')"
                  :title="
                    $t('business-resources.routes.restoreConfirm', {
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
                    {{ $t('business-resources.routes.restore') }}
                  </button>
                </Popconfirm>
              </td>
            </tr>
            <tr v-if="!recycleLoading && recycleItems.length === 0">
              <td class="text-center text-muted py-3" colspan="5">
                {{
                  recycleKeyword
                    ? $t('business-resources.routes.recycleEmptyNoMatch')
                    : $t('business-resources.routes.recycleEmpty')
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
          {{ $t('business-resources.routes.cancel') }}
        </button>
      </div>
    </Modal>

    <RouteItineraryDrawer
      v-model:open="itineraryOpen"
      :can-write="canWrite"
      :route="itineraryRoute"
      @saved="onItinerarySaved"
    />

    <ShareLinkModal
      v-model:open="shareOpen"
      :entity-id="shareRoute?.id ?? ''"
      :entity-name="shareRoute?.name"
      entity-type="route"
    />
  </div>
</template>
