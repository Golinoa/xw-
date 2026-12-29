<script lang="ts" setup>
import type { OrderListItem, Permission, ReportResponse, SupplierReportResponse } from '@erp/contracts';

import type {
  MonthlyFlowPoint,
  PresetRangeKey,
  QuickRangeKey,
  ReportAlertRow,
  ReportDateTypeValue,
  ReportMetrics,
  ReportTab,
} from './report-display';

import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PAYMENT_METHODS, PERMISSIONS } from '@erp/contracts';
import { Input, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  aggregateOrders,
  alertRows,
  computeReportMetrics,
  csvCell,
  flowWindowStart,
  matchQuickRange,
  methodStats,
  monthlyFlow,
  monthlyFlowIsEmpty,
  parseReportTab,
  quickRangeOf,
  REPORT_DATE_TYPE_OPTIONS,
  settlementSummary,
} from './report-display';

/**
 * 经营分析 /reports —— 目标站 /reports 的 1:1 复刻。
 *
 * 口径全部来自真实接口，不造假数据：
 * - 「订单数 / 订单总额 / 应付成本 / 预估利润 / 资金四项」取自 getTenantReport；
 * - 人数、状态金额与利润、亏损单数、明细行来自 listOrders（逐页拉真实订单行后前端聚合）；
 * - 近 12 个月趋势来自 getDashboardOverview 的 daily（按已确认收付款日期），前端只按月归并；
 * - 待收/待付单数来自 listReceivables / listPayables 的 outstanding=true；结算三态来自 listSettlements；
 * - 收付款方式统计来自 listFinanceApplications（仅已审核）。
 * 契约缺口（页面如实标注）：预定日期口径、未开始结算数、方式统计缺日期过滤。
 */
defineOptions({ name: 'OpsReports' });

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

const MAX_ORDER_PAGES = 10;
const MAX_APPLICATION_PAGES = 5;
const ORDER_PAGE_SIZE = 15;

function todayIso(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

/** 目标站默认「本年」，起止是整年（含未来月份）。 */
const yearRange = quickRangeOf('year', todayIso());
const dates = reactive<{ dateType: ReportDateTypeValue; from: string; to: string }>({
  dateType: 'departure_date',
  from: yearRange.from,
  to: yearRange.to,
});

const activeQuick = ref<'custom' | null | QuickRangeKey>(
  matchQuickRange(dates.from, dates.to, todayIso()),
);
const tab = ref<ReportTab>(parseReportTab(route.query.tab));

/** 「含已取消」是报表口径开关：默认不含已取消订单，勾选后随查询串发给后端。 */
const includeCancelled = ref(false);

const loading = ref(true);
const errorText = ref('');
const rangeError = ref('');
const report = ref<null | ReportResponse>(null);
const suppliers = ref<SupplierReportResponse['items']>([]);
const orderRows = ref<OrderListItem[]>([]);
const ordersTruncated = ref(false);
const flowPoints = ref<MonthlyFlowPoint[]>([]);
const receivableCount = ref<null | number>(null);
const payableCount = ref<null | number>(null);
const settlement = ref(settlementSummary({}));
const receiptMethods = ref<ReturnType<typeof methodStats>>([]);
const paymentMethods = ref<ReturnType<typeof methodStats>>([]);
const orderPage = ref(1);
let chartInstances: Array<{ destroy: () => void }> = [];

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));

/** 「预定日期」在订单契约里不存在（ORDER_DATE_TYPES 只有 departure_date/created_at/return_date/updated_at）。 */
const endpointDateType = computed(() =>
  dates.dateType === 'booking_date' ? 'created_at' : dates.dateType,
);
const bookingFallback = computed(() => dates.dateType === 'booking_date');

const aggregate = computed(() => aggregateOrders(orderRows.value));
const personCount = computed<null | number>(() =>
  orderRows.value.length > 0 ? aggregate.value.personCount : null,
);

const metrics = computed<null | ReportMetrics>(() => {
  const current = report.value;
  if (!current) return null;
  return computeReportMetrics({
    confirmedIn: current.finance.confirmedIn,
    confirmedOut: current.finance.confirmedOut,
    includeCancelled: current.includeCancelled,
    orderCount: current.overview.orderCount,
    payableTotal: current.overview.payableTotal,
    pendingIn: current.finance.pendingIn,
    pendingOut: current.finance.pendingOut,
    personCount: personCount.value,
    profit: current.overview.profit,
    receivableTotal: current.overview.receivableTotal,
  });
});

const money = (value: null | number | undefined) =>
  value === null || value === undefined ? '—' : formatMoney(value);
const ratio = (value: null | number | undefined) =>
  value === null || value === undefined ? '—' : formatRatio(value);
const dash = (value: null | number | undefined) =>
  value === null || value === undefined ? '—' : String(value);

interface KpiRow {
  hint?: string;
  key: string;
  label: string;
  value: string;
}

/** 12 个 KPI，标签与副行文字逐字对齐目标站。 */
const kpiRows = computed<KpiRow[]>(() => {
  const current = metrics.value;
  if (!current) return [];
  return [
    {
      hint: $t('reports.kpiOrderCountHint', { count: dash(personCount.value) }),
      key: 'orderCount',
      label: $t('reports.kpiOrderCount'),
      value: String(current.orderCount),
    },
    { key: 'orderTotal', label: $t('reports.kpiOrderTotal'), value: money(current.receivableTotal) },
    { key: 'confirmedIn', label: $t('reports.kpiConfirmedIn'), value: money(current.confirmedIn) },
    {
      key: 'receivableOutstanding',
      label: $t('reports.kpiReceivableOutstanding'),
      value: money(current.receivableOutstanding),
    },
    { key: 'payableTotal', label: $t('reports.kpiPayableTotal'), value: money(current.payableTotal) },
    { key: 'confirmedOut', label: $t('reports.kpiConfirmedOut'), value: money(current.confirmedOut) },
    { key: 'profit', label: $t('reports.kpiProfit'), value: money(current.profit) },
    { key: 'netCashFlow', label: $t('reports.kpiNetCashFlow'), value: money(current.netCashFlow) },
    {
      key: 'collectionRate',
      label: $t('reports.kpiCollectionRate'),
      value: ratio(current.collectionRate),
    },
    { key: 'paymentRate', label: $t('reports.kpiPaymentRate'), value: ratio(current.paymentRate) },
    { key: 'grossMargin', label: $t('reports.kpiGrossMargin'), value: ratio(current.grossMargin) },
    { key: 'avgTicket', label: $t('reports.kpiAvgTicket'), value: money(current.avgTicket) },
  ];
});

const statusRows = computed(() => aggregate.value.byStatus);
const trendEmpty = computed(() => monthlyFlowIsEmpty(flowPoints.value));
const alerts = computed<ReportAlertRow[]>(() =>
  alertRows({
    lossCount: orderRows.value.length > 0 ? aggregate.value.lossCount : null,
    payableCount: payableCount.value,
    receivableCount: receivableCount.value,
  }),
);
const settlementBlocks = computed(() => [
  { count: settlement.value.notStarted, key: 'notStarted', label: $t('reports.settlementNotStarted') },
  { count: settlement.value.draft, key: 'draft', label: $t('reports.settlementDraft') },
  { count: settlement.value.confirmed, key: 'confirmed', label: $t('reports.settlementConfirmed') },
]);
const pagedOrders = computed(() => {
  const start = (orderPage.value - 1) * ORDER_PAGE_SIZE;
  return orderRows.value.slice(start, start + ORDER_PAGE_SIZE);
});
const orderPageCount = computed(() =>
  Math.max(1, Math.ceil(orderRows.value.length / ORDER_PAGE_SIZE)),
);
const methodTables = computed(() => [
  { key: 'receipt', rows: receiptMethods.value, title: $t('reports.receiptMethodTitle') },
  { key: 'payment', rows: paymentMethods.value, title: $t('reports.paymentMethodTitle') },
]);
const dateTypeOptions = computed(() =>
  REPORT_DATE_TYPE_OPTIONS.map((option) => ({ label: $t(option.key), value: option.value })),
);

/** 目标站快捷时段顺序：本年、本月、上月、本季度，另加「自定义」（只表示手动输入）。 */
const PRESET_QUICK_KEYS: PresetRangeKey[] = ['year', 'month', 'lastMonth', 'quarter'];
const QUICK_LABEL_KEYS: Record<PresetRangeKey, string> = {
  lastMonth: 'reports.quickLastMonth',
  month: 'reports.quickMonth',
  quarter: 'reports.quickQuarter',
  year: 'reports.quickYear',
};
const ALERT_LABEL_KEYS: Record<ReportAlertRow['key'], string> = {
  loss: 'reports.alertLoss',
  payable: 'reports.alertPayable',
  receivable: 'reports.alertReceivable',
};
const TABS: { key: ReportTab; label: string }[] = [
  { key: 'overview', label: 'reports.tabOverview' },
  { key: 'orders', label: 'reports.tabOrders' },
  { key: 'suppliers', label: 'reports.tabSuppliers' },
];
const STATUS_LABEL_KEYS: Record<string, string> = {
  active: 'reports.statusActive',
  booking: 'reports.statusBooking',
  cancelled: 'reports.statusCancelled',
  completed: 'reports.statusCompleted',
};
const METHOD_LABEL_KEYS: Record<string, string> = {
  alipay: 'reports.methodAlipay',
  bank: 'reports.methodBank',
  cash: 'reports.methodCash',
  other: 'reports.methodOther',
  wechat: 'reports.methodWechat',
};

function statusLabel(status: string): string {
  const key = STATUS_LABEL_KEYS[status];
  return key ? $t(key) : status;
}
function methodLabel(method: string): string {
  const key = METHOD_LABEL_KEYS[method];
  return key ? $t(key) : method;
}
function dateTypeLabelKey(value: ReportDateTypeValue): string {
  return (
    REPORT_DATE_TYPE_OPTIONS.find((option) => option.value === value)?.key ?? 'reports.dateTypeCreated'
  );
}

function selectTab(next: ReportTab) {
  tab.value = next;
  orderPage.value = 1;
  void router.replace({ path: '/reports', query: next === 'overview' ? {} : { tab: next } });
}
watch(
  () => route.query.tab,
  (value) => {
    tab.value = parseReportTab(value);
  },
);

function applyQuick(key: PresetRangeKey) {
  const range = quickRangeOf(key, todayIso());
  dates.from = range.from;
  dates.to = range.to;
  activeQuick.value = key;
  void load();
}

/**
 * 报表端点的资金四项（已收/待收/已付/待付）口径固定按订单创建时间，
 * 一旦把时间类型切到出团日期等别的口径，这四个数字就不再与筛选同步，页面必须写明。
 */
function financeBasisMismatch(value: ReportDateTypeValue): boolean {
  return value !== 'created_at';
}

function validateRange(): boolean {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(dates.from) || !pattern.test(dates.to) || dates.from > dates.to) {
    rangeError.value = $t('reports.invalidRange');
    return false;
  }
  rangeError.value = '';
  return true;
}

/** 逐页拉取区间内真实订单行，供人数、状态金额/利润、亏损单数与明细表使用。 */
async function fetchOrders(): Promise<{ rows: OrderListItem[]; truncated: boolean }> {
  const collected: OrderListItem[] = [];
  let page = 1;
  for (;;) {
    const result = await authStore.api.call('listOrders', {
      body: {
        dateFrom: dates.from,
        dateTo: dates.to,
        dateType: endpointDateType.value,
        // 经营分析按订单行聚合成本、利润与亏损单，显式请求完整财务字段。
        includeFinancials: true,
        page,
        pageSize: 100,
      },
    });
    collected.push(...result.items);
    const exhausted = collected.length >= result.total || result.items.length === 0;
    if (exhausted || page >= MAX_ORDER_PAGES) {
      return { rows: collected, truncated: collected.length < result.total };
    }
    page += 1;
  }
}

async function countOutstanding(routeKey: 'listPayables' | 'listReceivables'): Promise<number> {
  const result = await authStore.api.call(routeKey, {
    body: { outstanding: 'true', page: 1, pageSize: 15 },
  });
  return result.total;
}

async function fetchSettlement() {
  const [draft, confirmed, cancelled] = await Promise.all([
    authStore.api.call('listSettlements', { body: { page: 1, pageSize: 10, status: 'draft' } }),
    authStore.api.call('listSettlements', { body: { page: 1, pageSize: 10, status: 'confirmed' } }),
    authStore.api.call('listSettlements', { body: { page: 1, pageSize: 10, status: 'cancelled' } }),
  ]);
  return settlementSummary({
    cancelled: cancelled.total,
    confirmed: confirmed.total,
    draft: draft.total,
  });
}

/** 已审核收付款申请逐页拉取后按方式归并（契约没有按日期过滤的参数，页面注明）。 */
async function fetchMethods(kind: 'payment' | 'receipt') {
  const rows: { amount: number; method: string }[] = [];
  for (let page = 1; page <= MAX_APPLICATION_PAGES; page += 1) {
    const result = await authStore.api.call('listFinanceApplications', {
      body: { kind, page, pageSize: 100, status: 'approved' },
    });
    rows.push(...result.items.map((item) => ({ amount: item.amount, method: item.method })));
    if (result.items.length === 0 || rows.length >= result.total) break;
  }
  return methodStats(rows, PAYMENT_METHODS);
}

function reasonOf(error: unknown, fallback: string): string {
  return error instanceof ApiClientError ? error.message : fallback;
}

async function load() {
  if (!canRead.value) {
    report.value = null;
    suppliers.value = [];
    orderRows.value = [];
    loading.value = false;
    return;
  }
  if (!validateRange()) {
    loading.value = false;
    return;
  }
  loading.value = true;
  errorText.value = '';
  const query = { from: dates.from, includeCancelled: includeCancelled.value, to: dates.to };
  const [overview, bySupplier, flow, orders, receivable, payable, settlementResult, receipts, payments] =
    await Promise.allSettled([
      authStore.api.call('getTenantReport', { body: query }),
      authStore.api.call('getSupplierReport', { body: query }),
      authStore.api.call('getDashboardOverview', {
        body: { from: flowWindowStart(todayIso()), to: todayIso() },
      }),
      fetchOrders(),
      countOutstanding('listReceivables'),
      countOutstanding('listPayables'),
      fetchSettlement(),
      fetchMethods('receipt'),
      fetchMethods('payment'),
    ]);

  if (overview.status === 'fulfilled') {
    report.value = overview.value;
  } else {
    report.value = null;
    errorText.value = reasonOf(overview.reason, $t('reports.loadFailed'));
  }
  suppliers.value = bySupplier.status === 'fulfilled' ? bySupplier.value.items : [];
  // 以下都是增强区块：单个端点失败只让对应区块显示空态，不拦整页。
  flowPoints.value =
    flow.status === 'fulfilled'
      ? monthlyFlow(flow.value.daily, todayIso())
      : monthlyFlow([], todayIso());
  if (orders.status === 'fulfilled') {
    orderRows.value = orders.value.rows;
    ordersTruncated.value = orders.value.truncated;
  } else {
    orderRows.value = [];
    ordersTruncated.value = false;
  }
  receivableCount.value = receivable.status === 'fulfilled' ? receivable.value : null;
  payableCount.value = payable.status === 'fulfilled' ? payable.value : null;
  settlement.value =
    settlementResult.status === 'fulfilled' ? settlementResult.value : settlementSummary({});
  receiptMethods.value = receipts.status === 'fulfilled' ? receipts.value : [];
  paymentMethods.value = payments.status === 'fulfilled' ? payments.value : [];
  loading.value = false;
  await nextTick();
  void renderTrend();
}

/** 与仪表盘同一份 Chart.js（/vendor/chartjs/chart.umd.min.js），不额外引入依赖。 */
function loadChartLib(): Promise<void> {
  const scope = window as unknown as { Chart?: unknown };
  if (scope.Chart) return Promise.resolve();
  return new Promise((resolve) => {
    const tag = document.createElement('script');
    tag.src = '/vendor/chartjs/chart.umd.min.js';
    tag.addEventListener('load', () => resolve());
    tag.addEventListener('error', () => resolve());
    document.head.append(tag);
  });
}

interface ChartCtor {
  new (ctx: CanvasRenderingContext2D | null, config: unknown): { destroy: () => void };
}

function axisMoney(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return '¥' + (value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1) + 'm';
  if (abs >= 1000) return '¥' + (value / 1000).toFixed(abs >= 100_000 ? 0 : 1) + 'k';
  if (abs > 0 && abs < 1) return '';
  return '¥' + Number(Math.round(value * 100) / 100).toFixed(0);
}

async function renderTrend() {
  chartInstances.forEach((instance) => instance.destroy());
  chartInstances = [];
  if (trendEmpty.value) return;
  const scope = window as unknown as { Chart?: ChartCtor };
  const ChartLib = scope.Chart;
  if (!ChartLib) return;
  const canvas = document.querySelector('#reportTrendChart') as HTMLCanvasElement | null;
  if (!canvas) return;
  chartInstances.push(
    new ChartLib(canvas.getContext('2d'), {
      data: {
        datasets: [
          {
            backgroundColor: 'rgba(34,197,94,.7)',
            borderColor: '#22c55e',
            borderWidth: 1,
            borderRadius: 4,
            data: flowPoints.value.map((point) => point.received),
            label: $t('reports.trendReceived'),
          },
          {
            backgroundColor: 'rgba(239,68,68,.7)',
            borderColor: '#ef4444',
            borderWidth: 1,
            borderRadius: 4,
            data: flowPoints.value.map((point) => point.paid),
            label: $t('reports.trendPaid'),
          },
        ],
        labels: flowPoints.value.map((point) => point.label),
      },
      options: {
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { boxWidth: 10, font: { size: 10 }, padding: 8 }, position: 'top' },
        },
        responsive: true,
        scales: { y: { beginAtZero: true, ticks: { callback: axisMoney, font: { size: 9 } } } },
      },
      type: 'bar',
    }),
  );
}

/** 财务预警跳转：本页页签走 selectTab，其余走真实路由。 */
function followAlert(alert: ReportAlertRow) {
  if (alert.to.startsWith('/reports')) {
    selectTab('orders');
    return;
  }
  void router.push(alert.to);
}

/** 导出与页面同源的指标 + 状态分布 + 方式统计；比率用页面文本。 */
function exportCsv() {
  const current = report.value;
  const currentMetrics = metrics.value;
  if (!current || !currentMetrics) return;
  const lines: string[] = [
    [csvCell($t('reports.csvMetric')), csvCell($t('reports.csvValue'))].join(','),
    [csvCell($t('reports.csvFrom')), csvCell(current.from)].join(','),
    [csvCell($t('reports.csvTo')), csvCell(current.to)].join(','),
    [csvCell($t('reports.csvDateType')), csvCell($t(dateTypeLabelKey(dates.dateType)))].join(','),
  ];
  for (const row of kpiRows.value) lines.push([csvCell(row.label), csvCell(row.value)].join(','));
  lines.push(
    '',
    [
      csvCell($t('reports.colStatus')),
      csvCell($t('reports.colCount')),
      csvCell($t('reports.colAmount')),
      csvCell($t('reports.colProfit')),
    ].join(','),
  );
  for (const row of statusRows.value) {
    lines.push(
      [
        csvCell(statusLabel(row.status)),
        csvCell(row.count),
        csvCell(row.amount),
        csvCell(row.profit),
      ].join(','),
    );
  }
  const methodSections: { rows: ReturnType<typeof methodStats>; title: string }[] = [
    { rows: receiptMethods.value, title: $t('reports.receiptMethodTitle') },
    { rows: paymentMethods.value, title: $t('reports.paymentMethodTitle') },
  ];
  for (const section of methodSections) {
    lines.push(
      '',
      [
        csvCell(section.title),
        csvCell($t('reports.colTimes')),
        csvCell($t('reports.colMethodAmount')),
      ].join(','),
    );
    for (const row of section.rows) {
      lines.push([csvCell(methodLabel(row.method)), csvCell(row.count), csvCell(row.amount)].join(','));
    }
  }
  // BOM + CRLF：Excel 双击打开中文才不乱码。
  const body = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const blob = new Blob([body], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = $t('reports.fileName') + '_' + current.from + '_' + current.to + '.csv';
  link.click();
  URL.revokeObjectURL(url);
}

onMounted(async () => {
  await loadChartLib();
  await load();
});
onBeforeUnmount(() => {
  chartInstances.forEach((instance) => instance.destroy());
});
</script>

<template>
  <div class="target-page reports-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-graph-up-arrow"></i></span>
      <div>
        <h5>{{ $t('shell.menu.reports') }}</h5>
        <p>{{ $t('reports.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" role="alert" data-testid="reports-no-permission">
      {{ $t('reports.noPermission') }}
    </div>

    <template v-else>
      <!-- 目标站这三个是真实子路由 /reports、/reports/orders、/reports/suppliers；
           本地路由表没有后两个，用 ?tab= 在同页切换（验收文档记为差异）。 -->
      <ul class="nav nav-pills oms-pills mb-2" role="tablist">
        <li v-for="item in TABS" :key="item.key" class="nav-item" role="presentation">
          <button
            type="button"
            class="nav-link"
            :class="{ active: tab === item.key }"
            :data-testid="`reports-tab-${ item.key}`"
            @click="selectTab(item.key)"
          >
            {{ $t(item.label) }}
          </button>
        </li>
      </ul>

      <div class="card oms-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
            <span class="text-muted tx-sm">{{ $t('reports.quickRange') }}</span>
            <div class="d-flex flex-wrap gap-1 oms-seg" role="group">
              <button
                v-for="key in PRESET_QUICK_KEYS"
                :key="key"
                type="button"
                class="seg-btn"
                :class="{ active: activeQuick === key }"
                :data-testid="`reports-quick-${ key}`"
                @click="applyQuick(key)"
              >
                {{ $t(QUICK_LABEL_KEYS[key]) }}
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: activeQuick === 'custom' }"
                data-testid="reports-quick-custom"
                @click="activeQuick = 'custom'"
              >
                {{ $t('reports.quickCustom') }}
              </button>
            </div>
          </div>

          <div class="d-flex flex-wrap align-items-end gap-2">
            <label class="d-flex flex-column">
              <span class="text-muted tx-sm">{{ $t('reports.dateFrom') }}</span>
              <Input
                v-model:value="dates.from"
                aria-label="report-from"
                class="w-44"
                type="date"
                @press-enter="load"
              />
            </label>
            <label class="d-flex flex-column">
              <span class="text-muted tx-sm">{{ $t('reports.dateTo') }}</span>
              <Input
                v-model:value="dates.to"
                aria-label="report-to"
                class="w-44"
                type="date"
                @press-enter="load"
              />
            </label>
            <label class="d-flex flex-column">
              <span class="text-muted tx-sm">{{ $t('reports.dateType') }}</span>
              <Select
                v-model:value="dates.dateType"
                aria-label="report-date-type"
                class="w-40"
                :options="dateTypeOptions"
              />
            </label>
            <label class="d-flex align-items-center gap-2 mb-1">
              <input
                v-model="includeCancelled"
                class="form-check-input mt-0"
                data-testid="reports-include-cancelled"
                type="checkbox"
                @change="load"
              />
              <span class="text-muted tx-sm">{{ $t('reports.includeCancelled') }}</span>
            </label>
            <button
              type="button"
              class="btn btn-primary btn-sm oms-filter-btn"
              data-testid="reports-query"
              @click="load"
            >
              <i class="bi bi-search me-1"></i>{{ $t('reports.query') }}
            </button>
            <button
              type="button"
              class="btn btn-sm btn-outline-secondary ms-auto"
              :disabled="!report"
              data-testid="reports-export"
              @click="exportCsv"
            >
              <i class="bi bi-download me-1"></i>{{ $t('reports.export') }}
            </button>
          </div>

          <p class="text-muted tx-xs mb-0 mt-2" data-testid="reports-range-note">
            {{ $t('reports.rangeNote', { count: report ? report.overview.orderCount : 0 }) }}
          </p>
          <p
            v-if="bookingFallback"
            class="text-muted tx-xs mb-0"
            data-testid="reports-booking-fallback"
          >
            {{ $t('reports.bookingFallback') }}
          </p>
          <p v-if="financeBasisMismatch(dates.dateType)" class="text-muted tx-xs mb-0">
            {{ $t('reports.financeBasisNote') }}
          </p>
        </div>
      </div>

      <div
        v-if="rangeError"
        class="alert alert-warning py-2"
        role="alert"
        data-testid="reports-range-error"
      >
        {{ rangeError }}
      </div>
      <div
        v-if="errorText"
        class="alert alert-warning d-flex justify-content-between align-items-center"
        role="alert"
        data-testid="reports-error"
      >
        <span>{{ errorText }}</span>
        <button type="button" class="btn btn-sm btn-outline-secondary" @click="load">
          {{ $t('reports.reload') }}
        </button>
      </div>

      <div v-if="loading" class="text-center text-muted py-5" data-testid="reports-loading">
        <i class="bi bi-arrow-repeat d-block mb-2" style="font-size: 24px; opacity: 0.35"></i>
        {{ $t('reports.loading') }}
      </div>
      <p
        v-else-if="!report && !errorText"
        class="text-center text-muted py-5"
        data-testid="reports-empty-page"
      >
        {{ $t('reports.noData') }}
      </p>

      <template v-else-if="tab === 'overview' && metrics">
        <div class="row g-2 mb-3" data-testid="report-kpi-grid">
          <div v-for="row in kpiRows" :key="row.key" class="col-6 col-md-4 col-xl-2">
            <div class="card stat-card h-100" :data-testid="`report-metric-${ row.key}`">
              <div class="card-body py-2 px-3">
                <div class="oms-stat-num">{{ row.value }}</div>
                <div class="text-muted tx-sm">{{ row.label }}</div>
                <div v-if="row.hint" class="text-muted tx-xs">{{ row.hint }}</div>
              </div>
            </div>
          </div>
        </div>

        <div class="card dash-panel mb-3">
          <div class="card-header d-flex align-items-center justify-content-between bg-white py-2 px-3">
            <span class="tx-md fw-600 c-text">
              <i class="bi bi-graph-up me-1 c-blue"></i>{{ $t('reports.trendTitle') }}
            </span>
          </div>
          <div class="card-body py-2 px-2">
            <p class="text-muted tx-xs mb-2">{{ $t('reports.trendNote') }}</p>
            <div
              v-if="trendEmpty"
              class="text-center text-muted py-4"
              data-testid="report-trend-empty"
            >
              <i class="bi bi-bar-chart d-block mb-2" style="font-size: 26px; opacity: 0.35"></i>
              <span class="tx-sm">{{ $t('reports.trendEmpty') }}</span>
            </div>
            <div v-else style="height: 260px; position: relative">
              <canvas id="reportTrendChart" height="260"></canvas>
            </div>
          </div>
        </div>

        <div class="card dash-panel border-start border-3 border-warning mb-3">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md fw-600">
              <i class="bi bi-exclamation-triangle text-warning me-2"></i>{{ $t('reports.alertTitle') }}
            </span>
          </div>
          <div class="card-body py-2 px-3">
            <div class="row g-2">
              <div v-for="alert in alerts" :key="alert.key" class="col-12 col-md-4">
                <button
                  type="button"
                  class="btn btn-light w-100 text-start border"
                  :data-testid="`report-alert-${ alert.key}`"
                  @click="followAlert(alert)"
                >
                  <span class="text-muted tx-sm">{{ $t(ALERT_LABEL_KEYS[alert.key]) }}</span>
                  <span class="fw-600 ms-2">{{ dash(alert.count) }}</span>
                  <span class="text-muted tx-xs ms-1">{{ $t('reports.alertUnit') }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="row g-3 mb-3">
          <div class="col-12 col-lg-6">
            <div class="card dash-panel h-100">
              <div class="card-header bg-white py-2 px-3">
                <span class="tx-md fw-600">{{ $t('reports.statusTitle') }}</span>
              </div>
              <div class="card-body p-0">
                <div class="oms-table-scroll">
                  <table class="table table-sm oms-data-table mb-0" data-testid="report-status-table">
                    <thead>
                      <tr>
                        <th>{{ $t('reports.colStatus') }}</th>
                        <th class="text-end">{{ $t('reports.colCount') }}</th>
                        <th class="text-end">{{ $t('reports.colAmount') }}</th>
                        <th class="text-end">{{ $t('reports.colProfit') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in statusRows" :key="row.status">
                        <td>{{ statusLabel(row.status) }}</td>
                        <td class="text-end">{{ row.count }}</td>
                        <td class="text-end">{{ money(row.amount) }}</td>
                        <td class="text-end">{{ money(row.profit) }}</td>
                      </tr>
                      <tr v-if="statusRows.length === 0">
                        <td class="text-center text-muted" colspan="4">
                          {{ $t('reports.emptyTable') }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>

          <div class="col-12 col-lg-6">
            <div class="card dash-panel h-100">
              <div class="card-header bg-white py-2 px-3">
                <span class="tx-md fw-600">{{ $t('reports.settlementTitle') }}</span>
              </div>
              <div class="card-body py-2 px-3">
                <div class="row g-2" data-testid="report-settlement-summary">
                  <div v-for="block in settlementBlocks" :key="block.key" class="col-4 text-center">
                    <div class="oms-stat-num">{{ dash(block.count) }}</div>
                    <div class="text-muted tx-xs">{{ block.label }}</div>
                  </div>
                </div>
                <p class="text-muted tx-xs mb-0 mt-2">{{ $t('reports.settlementNote') }}</p>
              </div>
            </div>
          </div>
        </div>

        <p v-if="ordersTruncated" class="text-muted tx-xs" data-testid="reports-orders-truncated">
          {{ $t('reports.ordersTruncated', { count: orderRows.length }) }}
        </p>

        <div class="row g-3">
          <div v-for="table in methodTables" :key="table.key" class="col-12 col-lg-6">
            <div class="card dash-panel h-100" :data-testid="`report-method-${ table.key}`">
              <div class="card-header bg-white py-2 px-3">
                <span class="tx-md fw-600">{{ table.title }}</span>
              </div>
              <div class="card-body p-0">
                <div class="oms-table-scroll">
                  <table class="table table-sm oms-data-table mb-0">
                    <thead>
                      <tr>
                        <th>{{ $t('reports.colMethod') }}</th>
                        <th class="text-end">{{ $t('reports.colTimes') }}</th>
                        <th class="text-end">{{ $t('reports.colMethodAmount') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in table.rows" :key="row.method">
                        <td>{{ methodLabel(row.method) }}</td>
                        <td class="text-end">{{ row.count }}</td>
                        <td class="text-end">{{ money(row.amount) }}</td>
                      </tr>
                      <tr v-if="table.rows.length === 0">
                        <td class="text-center text-muted" colspan="3">
                          {{ $t('reports.emptyTable') }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p class="text-muted tx-xs mb-0 px-3 py-1">{{ $t('reports.methodNote') }}</p>
              </div>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="tab === 'orders'">
        <div class="card oms-card">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md fw-600">{{ $t('reports.tabOrders') }}</span>
            <span class="text-muted tx-xs ms-2">{{ $t('reports.ordersTruncatedHint') }}</span>
          </div>
          <div class="card-body p-0">
            <div class="oms-table-scroll">
              <table class="table table-sm oms-data-table mb-0" data-testid="report-orders-table">
                <thead>
                  <tr>
                    <th>{{ $t('reports.colOrderNumber') }}</th>
                    <th>{{ $t('reports.colCustomer') }}</th>
                    <th>{{ $t('reports.colProduct') }}</th>
                    <th>{{ $t('reports.colDepartureDate') }}</th>
                    <th class="text-end">{{ $t('reports.colOrderAmount') }}</th>
                    <th class="text-end">{{ $t('reports.colUncollected') }}</th>
                    <th>{{ $t('reports.colCreator') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in pagedOrders" :key="row.id">
                    <td class="c-blue">{{ row.orderNumber }}</td>
                    <td>{{ row.customerName }}</td>
                    <td>{{ row.routeName }}</td>
                    <td>{{ row.departureDate ?? '—' }}</td>
                    <td class="text-end">{{ money(row.receivableTotal) }}</td>
                    <td class="text-end">{{ money(row.uncollectedAmount) }}</td>
                    <td>{{ row.creatorName ?? '—' }}</td>
                  </tr>
                  <tr v-if="pagedOrders.length === 0">
                    <td class="text-center text-muted" colspan="7">
                      {{ $t('reports.emptyOrders') }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div
            v-if="orderPageCount > 1"
            class="card-footer bg-white d-flex align-items-center justify-content-between py-2 px-3"
          >
            <span class="text-muted tx-xs">
              {{ $t('reports.pageInfo', { page: orderPage, pages: orderPageCount }) }}
            </span>
            <div class="d-flex gap-1">
              <button
                type="button"
                class="btn btn-sm btn-outline-secondary"
                :disabled="orderPage <= 1"
                @click="orderPage = orderPage - 1"
              >
                {{ $t('reports.prevPage') }}
              </button>
              <button
                type="button"
                class="btn btn-sm btn-outline-secondary"
                :disabled="orderPage >= orderPageCount"
                @click="orderPage = orderPage + 1"
              >
                {{ $t('reports.nextPage') }}
              </button>
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="card oms-card">
          <div class="card-header bg-white py-2 px-3">
            <span class="tx-md fw-600">{{ $t('reports.supplierTitle') }}</span>
          </div>
          <div class="card-body p-0">
            <div class="oms-table-scroll">
              <table class="table table-sm oms-data-table mb-0" data-testid="report-suppliers-table">
                <thead>
                  <tr>
                    <th>{{ $t('reports.colSupplier') }}</th>
                    <th class="text-end">{{ $t('reports.colOrderCount') }}</th>
                    <th class="text-end">{{ $t('reports.colPayable') }}</th>
                    <th class="text-end">{{ $t('reports.colConfirmed') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in suppliers" :key="row.supplierId">
                    <td>{{ row.supplierName }}</td>
                    <td class="text-end">{{ row.orderCount }}</td>
                    <td class="text-end">{{ money(row.payableAmount) }}</td>
                    <td class="text-end">{{ money(row.confirmedAmount) }}</td>
                  </tr>
                  <tr v-if="suppliers.length === 0">
                    <td class="text-center text-muted" colspan="4">
                      {{ $t('reports.emptySuppliers') }}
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
.reports-page .oms-pills .nav-link {
  border: 1px solid transparent;
  border-radius: 6px;
  color: #495057;
  cursor: pointer;
  font-size: 13px;
  padding: 0.25rem 0.75rem;
}

.reports-page .oms-pills .nav-link.active {
  background: #0d6efd;
  color: #fff;
}

.reports-page .oms-seg .seg-btn {
  background: #fff;
  border: 1px solid #dee2e6;
  border-radius: 4px;
  color: #495057;
  cursor: pointer;
  font-size: 12px;
  padding: 0.15rem 0.6rem;
}

.reports-page .oms-seg .seg-btn.active {
  background: #0d6efd;
  border-color: #0d6efd;
  color: #fff;
}

.reports-page :deep(.w-44) {
  width: 11rem;
}

.reports-page :deep(.w-40) {
  width: 10rem;
}

.reports-page .oms-stat-num {
  font-size: 18px;
  font-weight: 600;
  line-height: 1.2;
}
</style>
