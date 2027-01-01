<script lang="ts" setup>
import type { OrderListItem, Permission } from '@erp/contracts';

import type {
  PresetRangeKey,
  QuickRangeKey,
  ReportDateTypeValue,
} from '../operations/reports/report-display';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Select } from 'ant-design-vue';
import dayjs from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from '#/views/trade/order/lookup-options';

import { aggregateOrders, quickRangeOf } from '../operations/reports/report-display';
import {
  csvTable,
  filterOrdersByRouteScope,
  groupOrders,
  isValidReportRange,
  routeNameScope,
  statisticsKpi,
} from './statistics-display';

/**
 * 业绩统计 /statistics —— 目标站 /statistics 的 1:1 复刻。
 *
 * 数据全部来自真实接口，不造 mock：
 * - 5 个 KPI 与两张分组表都由 listOrders 拉回的真实订单行聚合（人数=成人+儿童）；
 * - 「有效订单」口径按目标站副文：仅进行中 + 已锁团，已取消与已完成都不计入；
 * - 客户来源 / 创建人 / 供应商 三个筛选直接进 listOrders 查询参数；
 * - 线路 / 地区 / 线路类型没有订单级过滤参数，先用 listRoutes 主数据算出线路名称集合，
 *   再按订单上的 routeName 快照匹配（契约事实：订单只存线路名称快照）。
 */
defineOptions({ name: 'Statistics' });

const authStore = useAuthStore();

const MAX_ORDER_PAGES = 10;
const ORDER_PAGE_SIZE = 100;
const PRESET_KEYS: PresetRangeKey[] = ['year', 'month', 'lastMonth', 'quarter'];

const today = dayjs().format('YYYY-MM-DD');
const initial = quickRangeOf('year', today);

const dates = reactive({ from: initial.from, to: initial.to });
const quick = ref<QuickRangeKey>('year');
const dateType = ref<ReportDateTypeValue>('departure_date');

const filters = reactive({
  customerSourceId: '',
  creatorId: '',
  region: '',
  routeName: '',
  routeType: '',
  supplierId: '',
});

const sourceOptions = ref<Array<{ label: string; value: string }>>([]);
const memberOptions = ref<Array<{ label: string; value: string }>>([]);
const supplierOptions = ref<Array<{ label: string; value: string }>>([]);
const routeOptions = ref<Array<{ label: string; value: string }>>([]);
const regionOptions = ref<Array<{ label: string; value: string }>>([]);
const routeTypeOptions = ref<Array<{ label: string; value: string }>>([]);
const routeCatalog = ref<Array<{ name: string; region: string; routeType: string }>>([]);
/**
 * 供应商与线路是两份独立的主数据，分别记提示：
 * 共用一个字符串时，后加载成功的一路会把先加载失败的一路提示洗掉（用户只看到最后一条）。
 */
const lookupNotices = reactive({ routes: '', suppliers: '' });
/** 主数据下拉的请求序号：组织切换/重复触发时旧响应晚到不能回写提示与选项。 */
let lookupRequestSeq = 0;
const lookupWarning = computed(() =>
  [lookupNotices.suppliers, lookupNotices.routes].filter(Boolean).join('；'),
);

const rows = ref<OrderListItem[]>([]);
const loading = ref(true);
const errorText = ref('');
const rangeError = ref('');
const truncated = ref(false);
const scopeFilteredOut = ref(false);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(
  () => permissions.value.includes(PERMISSIONS.ORDER_READ) && Boolean(authStore.currentOrganization),
);

const dateTypeOptions = computed(() => [
  { label: $t('reports.dateTypeDeparture'), value: 'departure_date' },
  { label: $t('reports.dateTypeCreated'), value: 'created_at' },
  { label: $t('reports.dateTypeBooking'), value: 'booking_date' },
]);

const bookingBasis = computed(() => dateType.value === 'booking_date');

/** 契约的 ORDER_DATE_TYPES 没有 booking_date，预定日期口径按创建时间落地并在页面注明。 */
const endpointDateType = computed(() => (
  dateType.value === 'booking_date' ? 'created_at' : dateType.value
));

const validRows = computed(() =>
  rows.value.filter((row) => row.status === 'active' || row.status === 'booking'),
);
const aggregate = computed(() => aggregateOrders(validRows.value));
const kpi = computed(() =>
  statisticsKpi({
    orderCount: aggregate.value.orderCount,
    orderTotal: aggregate.value.orderTotal,
    personCount: aggregate.value.personCount,
    profitTotal: aggregate.value.profitTotal,
  }),
);

const creatorRows = computed(() => groupOrders(validRows.value, (row) => row.creatorName ?? ''));
const orderRouteRows = computed(() => groupOrders(validRows.value, (row) => row.routeName ?? ''));

const kpiCards = computed(() => [
  { key: 'orders', label: $t('reports.statistics.kpiOrders'), value: String(kpi.value.orderCount) },
  {
    key: 'orderTotal',
    label: $t('reports.statistics.kpiOrderTotal'),
    value: formatMoney(kpi.value.orderTotal),
  },
  {
    key: 'profitTotal',
    label: $t('reports.statistics.kpiProfitTotal'),
    value: formatMoney(kpi.value.profitTotal),
  },
  {
    key: 'avgTicket',
    label: $t('reports.statistics.kpiAvgTicket'),
    value: kpi.value.avgTicket === null ? '—' : formatMoney(kpi.value.avgTicket),
  },
  {
    key: 'grossMargin',
    label: $t('reports.statistics.kpiGrossMargin'),
    value: kpi.value.grossMargin === null ? '—' : formatRatio(kpi.value.grossMargin),
  },
]);

const groupColumns = computed(() => [
  $t('reports.statistics.colOrders'),
  $t('reports.statistics.colPerson'),
  $t('reports.statistics.colOrderTotal'),
  $t('reports.statistics.colProfit'),
  $t('reports.statistics.colGrossMargin'),
  $t('reports.statistics.colAvgTicket'),
]);

function quickLabel(key: QuickRangeKey): string {
  switch (key) {
    case 'custom': {
      return $t('reports.quickCustom');
    }
    case 'lastMonth': {
      return $t('reports.quickLastMonth');
    }
    case 'month': {
      return $t('reports.quickMonth');
    }
    case 'quarter': {
      return $t('reports.quickQuarter');
    }
    default: {
      return $t('reports.quickYear');
    }
  }
}

async function loadOptions(): Promise<void> {
  const organizationId = authStore.currentOrganization?.organizationId;
  const seq = ++lookupRequestSeq;
  lookupNotices.suppliers = '';
  lookupNotices.routes = '';
  // 供应商与线路两份主数据互相独立：并行拉取（各自内部仍是逐页串行），
  // 一路失败/截断不影响另一路，提示也分开记，互不覆盖。
  const supplierTask = fetchAllPagesDetailed((page, pageSize) =>
    authStore.api.call('listSuppliers', {
      body: { order: 'asc', page, pageSize, sort: 'name' },
    }),
  )
    .then((result) => {
      if (seq !== lookupRequestSeq) return;
      supplierOptions.value = result.items.map((item) => ({ label: item.name, value: item.id }));
      if (result.truncated) {
        lookupNotices.suppliers = $t(
          lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
          { count: result.items.length },
        );
      }
    })
    .catch((error_) => {
      if (seq !== lookupRequestSeq) return;
      const partial = partialItemsOf<{ id: string; name: string }>(error_);
      if (partial.length > 0) {
        supplierOptions.value = partial.map((item) => ({ label: item.name, value: item.id }));
      }
      lookupNotices.suppliers = $t('shell.common.lookupPartialFailed', { count: partial.length });
    });
  const sourceTask = authStore
    .api.call('listCustomerSources', { body: { includeInactive: '1' } })
    .then((result) => {
      sourceOptions.value = (result.sources ?? []).map((item) => ({
        label: item.name,
        value: item.id,
      }));
    });
  const memberTask = organizationId
    ? authStore.api.call('listMembers', { params: { id: organizationId } }).then((result) => {
        memberOptions.value = (result.members ?? []).map((member) => ({
          label: member.displayName ?? member.userId.slice(0, 8),
          value: member.userId,
        }));
      })
    : Promise.resolve();

  const routes: Array<{ name: string; region: string; routeType: string }> = [];
  const pushRoutes = (
    items: ReadonlyArray<{ name: string; region?: null | string; routeType?: null | string }>,
  ) => {
    for (const item of items) {
      routes.push({
        name: item.name,
        region: (item.region ?? '').trim(),
        routeType: (item.routeType ?? '').trim(),
      });
    }
  };
  // 线路主数据与供应商并行拉；线路失败只影响线路/地区/类型三个下拉，不影响订单聚合本身。
  const routeTask = fetchAllPagesDetailed((page, pageSize) =>
    authStore.api.call('listRoutes', {
      body: { order: 'asc', page, pageSize, sort: 'name' },
    }),
  )
    .then((routeResult) => {
      if (seq !== lookupRequestSeq) return;
      pushRoutes(routeResult.items);
      if (routeResult.truncated) {
        lookupNotices.routes = $t(
          lookupTruncatedMessageKey(routeResult) ?? 'shell.common.lookupTruncated',
          { count: routeResult.items.length },
        );
      }
    })
    .catch((error_) => {
      if (seq !== lookupRequestSeq) return;
      const partial = partialItemsOf<{
        name: string;
        region?: null | string;
        routeType?: null | string;
      }>(error_);
      if (partial.length > 0) {
        pushRoutes(partial);
        lookupNotices.routes = $t('shell.common.lookupPartialFailed', { count: partial.length });
      }
    });

  await Promise.allSettled([sourceTask, supplierTask, memberTask, routeTask]);
  // 过期的一轮不再收尾：否则旧轮次会把新一轮刚拉到的线路目录/选项盖回旧数据。
  if (seq !== lookupRequestSeq) return;
  routeCatalog.value = routes;
  routeOptions.value = routes.map((route) => ({ label: route.name, value: route.name }));
  const regions = new Set<string>();
  const types = new Set<string>();
  for (const route of routes) {
    if (route.region) regions.add(route.region);
    if (route.routeType) types.add(route.routeType);
  }
  regionOptions.value = [...regions]
    .map((value) => ({ label: value, value }))
    .toSorted((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
  routeTypeOptions.value = [...types]
    .map((value) => ({ label: value, value }))
    .toSorted((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
}

/** 逐页拉取区间内真实订单行，最多 1000 行；返回是否被截断。 */
async function fetchOrders(): Promise<{ rows: OrderListItem[]; truncated: boolean }> {
  const collected: OrderListItem[] = [];
  for (let page = 1; page <= MAX_ORDER_PAGES; page += 1) {
    const result = await authStore.api.call('listOrders', {
      body: {
        dateFrom: dates.from,
        dateTo: dates.to,
        dateType: endpointDateType.value,
        // 业绩统计需要按订单聚合成本与利润（销售只看 own 数据），显式请求完整财务字段。
        includeFinancials: true,
        page,
        pageSize: ORDER_PAGE_SIZE,
        ...(filters.customerSourceId ? { customerSourceId: filters.customerSourceId } : {}),
        ...(filters.creatorId ? { creatorId: filters.creatorId } : {}),
        ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
      },
    });
    collected.push(...result.items);
    if (collected.length >= result.total || result.items.length === 0) {
      return { rows: collected, truncated: false };
    }
  }
  return { rows: collected, truncated: true };
}

function validateRange(): boolean {
  if (!isValidReportRange(dates.from, dates.to)) {
    rangeError.value = $t('reports.invalidRange');
    return false;
  }
  rangeError.value = '';
  return true;
}

/** 任何筛选变化都立即重查：目标站这一页只有「重置」，没有「查询」按钮。 */
async function load(): Promise<void> {
  if (!canRead.value) {
    rows.value = [];
    loading.value = false;
    return;
  }
  if (!validateRange()) {
    loading.value = false;
    return;
  }
  loading.value = true;
  errorText.value = '';
  try {
    const page = await fetchOrders();
    const scope = routeNameScope(routeCatalog.value, filters.region, filters.routeType);
    let kept = filterOrdersByRouteScope(page.rows, scope);
    if (filters.routeName) {
      kept = kept.filter((row) => (row.routeName ?? '').trim() === filters.routeName);
    }
    scopeFilteredOut.value = scope !== null && kept.length === 0 && page.rows.length > 0;
    rows.value = kept;
    truncated.value = page.truncated;
  } catch (error) {
    rows.value = [];
    truncated.value = false;
    scopeFilteredOut.value = false;
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('reports.statistics.loadFailed');
  } finally {
    loading.value = false;
  }
}

function applyQuick(key: PresetRangeKey): void {
  const next = quickRangeOf(key, today);
  dates.from = next.from;
  dates.to = next.to;
  quick.value = key;
  void load();
}

function resetFilters(): void {
  filters.customerSourceId = '';
  filters.creatorId = '';
  filters.supplierId = '';
  filters.routeName = '';
  filters.region = '';
  filters.routeType = '';
  applyQuick('year');
  dateType.value = 'departure_date';
  void load();
}

function groupLabel(key: string): string {
  return key || '—';
}

function ratioText(value: null | number): string {
  return value === null ? '—' : formatRatio(value);
}

function moneyText(value: null | number): string {
  return value === null ? '—' : formatMoney(value);
}

function exportCsv(): void {
  const lines: string[] = [
    csvTable(
      [$t('reports.csvMetric'), $t('reports.csvValue')],
      kpiCards.value.map((card) => [card.label, card.value]),
    ),
  ];
  const group = (title: string, data: ReadonlyArray<{ avgTicket: null | number; grossMargin: null | number; key: string; orderCount: number; orderTotal: number; personCount: number; profitTotal: number }>,) => {
    lines.push(
      csvTable(
        [title, ...groupColumns.value],
        data.map((row) => [
          groupLabel(row.key),
          String(row.orderCount),
          String(row.personCount),
          moneyText(row.orderTotal),
          moneyText(row.profitTotal),
          ratioText(row.grossMargin),
          moneyText(row.avgTicket),
        ]),
      ),
    );
  };
  group($t('reports.statistics.creatorTitle'), creatorRows.value);
  group($t('reports.statistics.routeTitle'), orderRouteRows.value);
  lines.push(
    [$t('reports.csvFrom'), dates.from].join(','),
    [$t('reports.csvTo'), dates.to].join(','),
  );
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download =
    $t('reports.statistics.fileName') + '-' + dates.from + '-' + dates.to + '.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

onMounted(async () => {
  if (!canRead.value) {
    loading.value = false;
    return;
  }
  await loadOptions();
  await load();
});
</script>

<template>
  <div class="target-page statistics-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-bar-chart-line"></i></span>
      <div>
        <h5>{{ $t('shell.menu.statistics') }}</h5>
        <p>{{ $t('reports.statistics.description') }}</p>
      </div>
    </div>

    <div
      v-if="!canRead"
      class="alert alert-warning"
      role="alert"
      data-testid="statistics-no-permission"
    >
      {{ $t('reports.statistics.noPermission') }}
    </div>

    <template v-else>
      <div class="card oms-card mb-3">
        <div class="card-body">
          <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
            <span class="text-muted small">{{ $t('reports.quickRange') }}</span>
            <div class="btn-group btn-group-sm" role="group">
              <button
                v-for="key in PRESET_KEYS"
                :key="key"
                :class="quick === key ? 'btn btn-primary' : 'btn btn-outline-secondary'"
                :data-testid="`statistics-quick-${ key}`"
                type="button"
                @click="applyQuick(key)"
              >
                {{ quickLabel(key) }}
              </button>
            </div>
            <span class="text-muted small ms-2">{{ $t('reports.dateType') }}</span>
            <Select
              v-model:value="dateType"
              :options="dateTypeOptions"
              class="statistics-select"
              data-testid="statistics-date-type"
              @change="load"
            />
            <span class="text-muted small ms-2">{{ $t('reports.dateFrom') }}</span>
            <input
              v-model="dates.from"
              class="form-control form-control-sm statistics-date"
              data-testid="statistics-date-from"
              type="date"
              @change="load"
            />
            <span class="text-muted small">{{ $t('reports.dateTo') }}</span>
            <input
              v-model="dates.to"
              class="form-control form-control-sm statistics-date"
              data-testid="statistics-date-to"
              type="date"
              @change="load"
            />
            <button
              class="btn btn-sm btn-outline-secondary ms-auto"
              data-testid="statistics-reset"
              type="button"
              @click="resetFilters"
            >
              {{ $t('reports.statistics.reset') }}
            </button>
            <button
              class="btn btn-sm btn-primary"
              data-testid="statistics-export"
              type="button"
              @click="exportCsv"
            >
              {{ $t('reports.statistics.export') }}
            </button>
          </div>

          <div class="d-flex flex-wrap align-items-center gap-2">
            <span class="text-muted small">{{ $t('reports.statistics.filters') }}</span>
            <Select
              v-model:value="filters.customerSourceId"
              :options="sourceOptions"
              :placeholder="$t('reports.statistics.source')"
              allow-clear
              class="statistics-filter"
              data-testid="statistics-filter-source"
              show-search
              option-filter-prop="label"
              @change="load"
            />
            <Select
              v-model:value="filters.creatorId"
              :options="memberOptions"
              :placeholder="$t('reports.statistics.creator')"
              allow-clear
              class="statistics-filter"
              data-testid="statistics-filter-creator"
              show-search
              option-filter-prop="label"
              @change="load"
            />
            <Select
              v-model:value="filters.routeName"
              :options="routeOptions"
              :placeholder="$t('reports.statistics.route')"
              allow-clear
              class="statistics-filter"
              data-testid="statistics-filter-route"
              show-search
              :filter-option="true"
              @change="load"
            />
            <Select
              v-model:value="filters.region"
              :options="regionOptions"
              :placeholder="$t('reports.statistics.region')"
              allow-clear
              class="statistics-filter"
              data-testid="statistics-filter-region"
              show-search
              :filter-option="true"
              @change="load"
            />
            <Select
              v-model:value="filters.routeType"
              :options="routeTypeOptions"
              :placeholder="$t('reports.statistics.routeType')"
              allow-clear
              class="statistics-filter"
              data-testid="statistics-filter-route-type"
              show-search
              :filter-option="true"
              @change="load"
            />
            <Select
              v-model:value="filters.supplierId"
              :options="supplierOptions"
              :placeholder="$t('reports.statistics.supplier')"
              allow-clear
              class="statistics-filter"
              data-testid="statistics-filter-supplier"
              show-search
              option-filter-prop="label"
              @change="load"
            />
          </div>

          <p class="mb-0 mt-2 text-muted small">{{ $t('reports.statistics.routeFilterNote') }}</p>
          <p v-if="bookingBasis" class="mb-0 text-muted small" data-testid="statistics-booking-fallback">
            {{ $t('reports.bookingFallback') }}
          </p>
          <p v-if="rangeError" class="mb-0 text-danger small" role="alert" data-testid="statistics-range-error">
            {{ rangeError }}
          </p>
          <p v-if="lookupWarning" class="mb-0 text-warning small" data-testid="statistics-lookup-warning">
            {{ lookupWarning }}
            <button
              class="btn btn-link btn-sm p-0 ms-1 align-baseline"
              type="button"
              @click="loadOptions"
            >
              {{ $t('shell.common.retry') }}
            </button>
          </p>
          <p v-if="truncated" class="mb-0 text-warning small" data-testid="statistics-truncated">
            {{ $t('reports.ordersTruncated', { count: MAX_ORDER_PAGES * ORDER_PAGE_SIZE }) }}
          </p>
          <p v-if="scopeFilteredOut" class="mb-0 text-muted small" data-testid="statistics-scope-empty">
            {{ $t('reports.statistics.empty') }}
          </p>
        </div>
      </div>

      <div v-if="errorText" class="alert alert-danger" role="alert" data-testid="statistics-error">
        {{ errorText }}
      </div>

      <div v-if="loading" class="text-center text-muted py-5" data-testid="statistics-loading">
        {{ $t('reports.statistics.loading') }}
      </div>

      <template v-else>
        <div class="row g-3 mb-4" data-testid="statistics-kpi-grid">
          <div v-for="card in kpiCards" :key="card.key" class="col-6 col-md-4 col-xl">
            <div class="card oms-card h-100">
              <div class="card-body">
                <div class="text-muted small">{{ card.label }}</div>
                <div
                  class="fs-4 fw-semibold mt-1"
                  :data-testid="`statistics-kpi-${ card.key}`"
                >
                  {{ card.value }}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="card oms-card mb-3">
          <div class="card-body">
            <h3 class="h6 fw-semibold mb-3">{{ $t('reports.statistics.creatorTitle') }}</h3>
            <div class="oms-table-scroll">
              <table class="table table-hover oms-data-table" data-testid="statistics-creator-table">
                <thead>
                  <tr>
                    <th>{{ $t('reports.statistics.creator') }}</th>
                    <th v-for="title in groupColumns" :key="title" class="text-end">{{ title }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in creatorRows" :key="row.key || '__empty__'">
                    <td>{{ groupLabel(row.key) }}</td>
                    <td class="text-end">{{ row.orderCount }}</td>
                    <td class="text-end">{{ row.personCount }}</td>
                    <td class="text-end">{{ moneyText(row.orderTotal) }}</td>
                    <td class="text-end">{{ moneyText(row.profitTotal) }}</td>
                    <td class="text-end">{{ ratioText(row.grossMargin) }}</td>
                    <td class="text-end">{{ moneyText(row.avgTicket) }}</td>
                  </tr>
                  <tr v-if="creatorRows.length === 0">
                    <td :colspan="groupColumns.length + 1" class="text-center text-muted">
                      {{ $t('reports.statistics.empty') }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="card oms-card">
          <div class="card-body">
            <h3 class="h6 fw-semibold mb-3">{{ $t('reports.statistics.routeTitle') }}</h3>
            <div class="oms-table-scroll">
              <table class="table table-hover oms-data-table" data-testid="statistics-route-table">
                <thead>
                  <tr>
                    <th>{{ $t('reports.statistics.route') }}</th>
                    <th v-for="title in groupColumns" :key="title" class="text-end">{{ title }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in orderRouteRows" :key="row.key || '__empty__'">
                    <td>{{ groupLabel(row.key) }}</td>
                    <td class="text-end">{{ row.orderCount }}</td>
                    <td class="text-end">{{ row.personCount }}</td>
                    <td class="text-end">{{ moneyText(row.orderTotal) }}</td>
                    <td class="text-end">{{ moneyText(row.profitTotal) }}</td>
                    <td class="text-end">{{ ratioText(row.grossMargin) }}</td>
                    <td class="text-end">{{ moneyText(row.avgTicket) }}</td>
                  </tr>
                  <tr v-if="orderRouteRows.length === 0">
                    <td :colspan="groupColumns.length + 1" class="text-center text-muted">
                      {{ $t('reports.statistics.empty') }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.statistics-filter {
  min-width: 140px;
  max-width: 180px;
}

.statistics-select {
  min-width: 120px;
}

.statistics-date {
  max-width: 150px;
}

.target-page .oms-card {
  border-radius: 10px;
}
</style>
