<script lang="ts" setup>
import type {
  DashboardOverviewResponse,
  Lead,
  OrderListItem,
  Permission,
  ReportResponse,
} from '@erp/contracts';

import type { OrderTableRow, QuickAction } from './workbench-display';

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';

import NotificationDrawer from '#/components/notification-drawer.vue';
import { setPendingReviewCount } from '#/layouts/review-badge';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { canAccessTarget } from '#/router/route-access';
import { useAuthStore } from '#/store';

import MemberManagementPanel from './member-management-panel.vue';
import {
  DASHBOARD_QUICK_ACTIONS,
  followUpBuckets,
  formatCnDate,
  monthRangeOf,
  orderTableRows,
  outstandingOf,
  riskItems,
  shiftIso,
  statusSlices,
  todayIso,
} from './workbench-display';

defineOptions({ name: 'Workbench' });

/**
 * 仪表盘 / —— 目标站 pages/dashboard.json 的 1:1 复刻。
 *
 * 区块顺序与目标站一致：标题 + 日期 → 快捷入口（新建订单 / 申请收款 / 申请付款 /
 * 去审核 / 查看经营分析）→ 四张 KPI → 待我审核收款 · 待我审核付款 → 待收款订单 ·
 * 待付款订单 → 本月资金收付趋势 · 有效订单状态 → CRM（我的线索 / 今日待跟进 /
 * 逾期未跟）→ 风险提醒 → 近期出发订单 · 最近有效订单 → 查看完整经营分析。
 *
 * 口径（全部来自真实端点，端点给不出的一律显示「—」，不写死 0）：
 * - 今日有效订单 = 今天创建、状态为进行中(active) + 已锁团(completed) 的订单条数
 *   （listOrders 两次按 status 取 total 相加，不在前端按首页条数估算）；
 * - 进行中订单 = getDashboardOverview 的 byStatus 里 active 的条数；
 * - 待我审核事项 = listFinanceApplications 全部待审（receipt + payment）的 total；
 * - 本月已收款 = getTenantReport 的 finance.confirmedIn（只算已确认，审批中不计）；
 * - 待收款 / 待付款金额 = 应收（应付）总额 − 已确认 − 审批中，与经营分析同口径；
 * - 待收款 / 待付款单数 = listReceivables / listPayables 的 outstanding=true total；
 * - 我的线索 / 今日待跟进 / 逾期未跟 = listLeads 我负责的线索（跟进日期取 nextFollowUpAt）；
 * - 近期出发订单 = 今天起 7 天内出发、且进行中/已锁团的订单；
 * - 最近有效订单 = 全部订单按创建时间倒序里的进行中/已锁团前 5 条。
 *
 * 契约缺口（页面如实降级，见验收文档）：
 * - 后端没有「服务即将到期」字段（organizations 契约无到期日），续费横幅不渲染；
 * - 订单契约没有 routeId/region 过滤、没有订单详情路由，表格里的订单号是纯文本。
 */
const STATUS_LABEL_KEYS: Record<string, string> = {
  booking: 'workbench.status.booking',
  active: 'workbench.status.active',
  completed: 'workbench.status.completed',
  cancelled: 'workbench.status.cancelled',
};

interface PendingApplicationRow {
  amount: number;
  applicant: string;
  id: string;
  orderNumber: string;
}

interface DashboardRiskRow {
  count: number;
  key: string;
  labelKey: string;
  to: string;
}

interface ModalColumn {
  field: keyof OrderTableRow;
  labelKey: string;
  money: boolean;
}

interface ModalConfig {
  columns: ModalColumn[];
  rows: OrderTableRow[];
  titleKey: string;
}

type ModalKey = 'loss' | 'nearUnpaid' | 'unsettled';

const authStore = useAuthStore();
const router = useRouter();
const organization = computed(() => authStore.currentOrganization);
const isAdmin = computed(() => organization.value?.role === 'admin');
const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canReadOrders = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
/** 工作台快捷入口/卡片与侧栏共用同一套页面权限，避免出现点进去 403 的死入口。 */
const visibleQuickActions = computed(() =>
  DASHBOARD_QUICK_ACTIONS.filter((action) =>
    canAccessTarget(action.to, permissions.value),
  ),
);
const canReadCrm = computed(() => canAccessTarget('/leads', permissions.value));
const canApproveFinance = computed(() =>
  permissions.value.includes(PERMISSIONS.FINANCE_APPROVE),
);
const canViewReports = computed(() => canAccessTarget('/reports', permissions.value));

const today = todayIso();
const todayLabel = formatCnDate(today);
const monthRange = monthRangeOf();
const nearDepartureTo = shiftIso(today, 6);

const loading = ref(true);
const errorText = ref('');
const report = ref<null | ReportResponse>(null);
const overview = ref<DashboardOverviewResponse | null>(null);
const todayValidOrderCount = ref<null | number>(null);
const pendingTotal = ref<null | number>(null);
const pendingReceiptRows = ref<PendingApplicationRow[]>([]);
const pendingPaymentRows = ref<PendingApplicationRow[]>([]);
const receivableCount = ref<null | number>(null);
const payableCount = ref<null | number>(null);
const myLeadCount = ref<null | number>(null);
const followUp = ref({ overdue: 0, today: 0 });
const followUpTruncated = ref(false);
const nearDepartureRows = ref<OrderTableRow[]>([]);
const nearDepartureTotal = ref<null | number>(null);
const recentRows = ref<OrderTableRow[]>([]);
const riskPool = ref<OrderListItem[]>([]);
const riskPoolTruncated = ref(false);
const modalKey = ref<ModalKey | null>(null);
const unreadCount = ref(0);
const drawerOpen = ref(false);
const chartReady = ref(false);
let chartInstances: Array<{ destroy: () => void }> = [];
let timer: ReturnType<typeof setInterval> | undefined;

const activeOrderCount = computed(
  () => overview.value?.byStatus?.find((row) => row.status === 'active')?.count ?? null,
);
const monthReceived = computed<null | number>(() => report.value?.finance.confirmedIn ?? null);
const outstanding = computed(() => outstandingOf(report.value));
const statusRows = computed(() => statusSlices(overview.value?.byStatus));
// 没有任何有效订单时环形图没有可画的弧段，画布会留一片空白，改为显示空态文案。
const statusChartEmpty = computed(() => statusRows.value.every((row) => row.count <= 0));
const flowRows = computed(() =>
  (overview.value?.daily ?? []).map((day) => ({
    date: day.date,
    paid: Number.isFinite(day.paid) ? Math.max(0, day.paid) : 0,
    received: Number.isFinite(day.received) ? Math.max(0, day.received) : 0,
  })),
);
// 本月既没收款也没付款时柱状图是一排空柱、y 轴只剩假刻度，改为显示空态文案。
const trendChartEmpty = computed(() =>
  flowRows.value.every((day) => day.received === 0 && day.paid === 0),
);
const nearUnpaidRows = computed(() =>
  orderTableRows(riskPool.value.filter((row) => (row.uncollectedAmount ?? 0) > 0)),
);
const unsettledRows = computed(() =>
  orderTableRows(
    riskPool.value.filter((row) => row.status === 'completed' && (row.unpaidAmount ?? 0) > 0),
  ),
);
const lossRows = computed(() =>
  orderTableRows(riskPool.value.filter((row) => (row.profit ?? 0) < 0)),
);
const RISK_LABELS: Record<string, string> = {
  overdueReceivable: 'workbench.dashboardRiskOverdueReceivable',
  payable: 'workbench.dashboardRiskPayable',
  pendingApproval: 'workbench.dashboardRiskPendingApproval',
};
const riskRows = computed<DashboardRiskRow[]>(() => {
  const rows: DashboardRiskRow[] = [];
  const base = riskItems({
    payable: payableCount.value,
    pendingApplications: pendingTotal.value,
    receivable: receivableCount.value,
  });
  for (const row of base) {
    if ((row.count ?? 0) <= 0) continue;
    if (row.to && !canAccessTarget(row.to, permissions.value)) continue;
    rows.push({
      count: row.count ?? 0,
      key: row.key,
      labelKey: RISK_LABELS[row.key] ?? '',
      to: row.to,
    });
  }
  if (lossRows.value.length > 0) {
    rows.push({
      count: lossRows.value.length,
      key: 'loss',
      labelKey: 'workbench.dashboardRiskLoss',
      to: '',
    });
  }
  return rows;
});
/** 风险行跳转：亏损行没有独立路由，打开弹窗看明细；其余按 riskItems 给的真实路由走。 */
function riskTo(row: DashboardRiskRow) {
  if (row.key === 'loss') {
    modalKey.value = 'loss';
    return;
  }
  void router.push(row.to);
}
const MODAL_COLUMNS: Record<ModalKey, ModalColumn[]> = {
  nearUnpaid: [
    { field: 'orderNumber', labelKey: 'workbench.dashboardColOrderNumber', money: false },
    { field: 'customerName', labelKey: 'workbench.dashboardColCustomer', money: false },
    { field: 'routeName', labelKey: 'workbench.dashboardColProduct', money: false },
    { field: 'departureDate', labelKey: 'workbench.dashboardColDepartureDate', money: false },
    { field: 'receivableTotal', labelKey: 'workbench.dashboardColOrderAmount', money: true },
    { field: 'uncollectedAmount', labelKey: 'workbench.dashboardColUncollected', money: true },
    { field: 'creatorName', labelKey: 'workbench.dashboardColCreator', money: false },
  ],
  unsettled: [
    { field: 'orderNumber', labelKey: 'workbench.dashboardColOrderNumber', money: false },
    { field: 'customerName', labelKey: 'workbench.dashboardColCustomer', money: false },
    { field: 'routeName', labelKey: 'workbench.dashboardColProduct', money: false },
    { field: 'receivableTotal', labelKey: 'workbench.dashboardColOrderAmount', money: true },
    { field: 'uncollectedAmount', labelKey: 'workbench.dashboardColUncollected', money: true },
    { field: 'unpaidAmount', labelKey: 'workbench.dashboardColUnpaid', money: true },
    { field: 'creatorName', labelKey: 'workbench.dashboardColCreator', money: false },
  ],
  loss: [
    { field: 'orderNumber', labelKey: 'workbench.dashboardColOrderNumber', money: false },
    { field: 'customerName', labelKey: 'workbench.dashboardColCustomer', money: false },
    { field: 'routeName', labelKey: 'workbench.dashboardColProduct', money: false },
    { field: 'receivableTotal', labelKey: 'workbench.dashboardColOrderAmount', money: true },
    { field: 'payableTotal', labelKey: 'workbench.dashboardColPayable', money: true },
    { field: 'profit', labelKey: 'workbench.dashboardColProfit', money: true },
    { field: 'creatorName', labelKey: 'workbench.dashboardColCreator', money: false },
  ],
};
const modalConfig = computed<ModalConfig | null>(() => {
  const key = modalKey.value;
  if (!key) return null;
  const rows = key === 'nearUnpaid' ? nearUnpaidRows.value : (key === 'unsettled' ? unsettledRows.value : lossRows.value);
  const titleKey = key === 'nearUnpaid'
    ? 'workbench.dashboardModalNearUnpaid'
    : (key === 'unsettled' ? 'workbench.dashboardModalUnsettled' : 'workbench.dashboardModalLoss');
  return { columns: MODAL_COLUMNS[key], rows, titleKey };
});

function quickLabelKey(key: QuickAction['key']): string {
  return 'workbench.dashboardQuick' + key.charAt(0).toUpperCase() + key.slice(1);
}
function quickClass(key: QuickAction['key']): string {
  if (key === 'review') return 'btn-submit';
  if (key === 'reports') return 'btn-view';
  return 'btn-add';
}
function toPendingRow(item: {
  amount: number;
  createdByName?: null | string;
  id: string;
  orderNumber?: null | string;
}): PendingApplicationRow {
  return {
    amount: Number.isFinite(item.amount) ? item.amount : 0,
    applicant: (item.createdByName ?? '').trim(),
    id: item.id,
    orderNumber: (item.orderNumber ?? '').trim(),
  };
}
function isValidOrder(row: OrderListItem): boolean {
  return row.status === 'active' || row.status === 'completed';
}
async function countOrders(body: Record<string, unknown>): Promise<number> {
  const page = await authStore.api.call('listOrders', { body: { ...body, page: 1, pageSize: 1 } });
  return page.total;
}
async function loadReport() {
  report.value = await authStore.api.call('getTenantReport', { body: monthRange });
}
async function loadOverview() {
  overview.value = await authStore.api.call('getDashboardOverview', { body: monthRange });
}
async function loadTodayValidOrders() {
  const [active, completed] = await Promise.all([
    countOrders({ dateFrom: today, dateTo: today, dateType: 'created_at', status: 'active' }),
    countOrders({ dateFrom: today, dateTo: today, dateType: 'created_at', status: 'completed' }),
  ]);
  todayValidOrderCount.value = active + completed;
}
async function loadPendingApplications() {
  const [receipts, payments, all] = await Promise.all([
    authStore.api.call('listFinanceApplications', {
      body: { kind: 'receipt', page: 1, pageSize: 15, status: 'pending' },
    }),
    authStore.api.call('listFinanceApplications', {
      body: { kind: 'payment', page: 1, pageSize: 15, status: 'pending' },
    }),
    authStore.api.call('listFinanceApplications', { body: { page: 1, pageSize: 15, status: 'pending' } }),
  ]);
  pendingReceiptRows.value = receipts.items.map((item) => toPendingRow(item));
  pendingPaymentRows.value = payments.items.map((item) => toPendingRow(item));
  pendingTotal.value = all.total;
  // 仪表盘刷新时同步侧栏审核角标（非审批岗位不显示该入口，不写入）。
  if (canApproveFinance.value) setPendingReviewCount(all.total);
}
async function loadOutstanding() {
  const [receivables, payables] = await Promise.all([
    authStore.api.call('listReceivables', { body: { outstanding: 'true', page: 1, pageSize: 1 } }),
    authStore.api.call('listPayables', { body: { outstanding: 'true', page: 1, pageSize: 1 } }),
  ]);
  receivableCount.value = receivables.total;
  payableCount.value = payables.total;
}
async function loadCrm() {
  const ownerId = authStore.session?.user.id;
  if (!ownerId) return;
  const [mine, open] = await Promise.all([
    authStore.api.call('listLeads', { body: { ownerId, page: 1, pageSize: 1 } }),
    authStore.api.call('listLeads', { body: { ownerId, page: 1, pageSize: 100 } }),
  ]);
  myLeadCount.value = mine.total;
  followUp.value = followUpBuckets(open.items as Lead[], today);
  followUpTruncated.value = open.total > open.items.length;
}
async function loadOrderPanels() {
  const [near, recent, pool] = await Promise.all([
    authStore.api.call('listOrders', {
      body: {
        departureFrom: today,
        departureTo: nearDepartureTo,
        includeFinancials: true,
        order: 'asc',
        page: 1,
        pageSize: 100,
        sort: 'departureDate',
      },
    }),
    authStore.api.call('listOrders', { body: { includeFinancials: true, order: 'desc', page: 1, pageSize: 20, sort: 'createdAt' } }),
    authStore.api.call('listOrders', { body: { includeFinancials: true, order: 'desc', page: 1, pageSize: 100, sort: 'updatedAt' } }),
  ]);
  nearDepartureTotal.value = near.total;
  nearDepartureRows.value = orderTableRows(near.items.filter((order) => isValidOrder(order)));
  recentRows.value = orderTableRows(recent.items.filter((order) => isValidOrder(order))).slice(
    0,
    5,
  );
  riskPool.value = pool.items;
  riskPoolTruncated.value = pool.total > pool.items.length;
}
async function load() {
  loading.value = true;
  errorText.value = '';
  if (!canReadOrders.value) {
    loading.value = false;
    return;
  }
  const results = await Promise.allSettled([
    loadReport(),
    loadOverview(),
    loadTodayValidOrders(),
    loadPendingApplications(),
    loadOutstanding(),
    loadCrm(),
    loadOrderPanels(),
  ]);
  // 只有汇总端点失败才打断页面；图表/列表类端点失败时各自留空态。
  if (results[0]?.status === 'rejected') errorText.value = $t('workbench.loadFailed');
  loading.value = false;
  await nextTick();
  void renderCharts();
}
function axisMoney(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return '¥' + (v / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1) + 'm';
  if (a >= 1000) return '¥' + (v / 1000).toFixed(a >= 100_000 ? 0 : 1) + 'k';
  // 全零区间里 Chart.js 会给出 0.1、0.2 这类刻度，四舍五入后会印成一串重复的「¥1」，不如留空。
  if (a > 0 && a < 1) return '';
  return '¥' + Number(Math.round(v * 100) / 100).toFixed(0);
}
function renderCharts() {
  const w = window as any;
  if (!w.Chart) return;
  chartInstances.forEach((chart) => chart.destroy());
  chartInstances = [];
  const trend = document.querySelector('#trendChart') as HTMLCanvasElement | null;
  const status = document.querySelector('#statusChart') as HTMLCanvasElement | null;
  const rows = flowRows.value;
  const labels = rows.map((row) => Number(row.date.slice(8, 10)) + '日');
  if (trend && !trendChartEmpty.value) {
    chartInstances.push(
      new w.Chart(trend.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: $t('workbench.received'),
              data: rows.map((row) => row.received),
              backgroundColor: 'rgba(34,197,94,.7)',
              borderColor: '#22c55e',
              borderRadius: 4,
              borderWidth: 1,
            },
            {
              label: $t('workbench.paid'),
              data: rows.map((row) => row.paid),
              backgroundColor: 'rgba(239,68,68,.7)',
              borderColor: '#ef4444',
              borderRadius: 4,
              borderWidth: 1,
            },
          ],
        },
        options: {
          maintainAspectRatio: false,
          plugins: {
            legend: { labels: { boxWidth: 10, font: { size: 10 }, padding: 8 }, position: 'top' },
          },
          responsive: true,
          scales: { y: { beginAtZero: true, ticks: { callback: axisMoney, font: { size: 9 } } } },
        },
      }),
    );
  }
  const colors = ['#f59e0b', '#3b82f6', '#22c55e', '#ef4444'];
  const order = ['booking', 'active', 'completed', 'cancelled'];
  const counts = order.map((key) => statusRows.value.find((row) => row.status === key)?.count ?? 0);
  const names = order.map((key) => $t(STATUS_LABEL_KEYS[key] ?? 'workbench.status.booking'));
  renderStatusLegend(order, names, colors, counts);
  if (status && counts.some((count) => count > 0)) {
    chartInstances.push(
      new w.Chart(status.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: names,
          datasets: [{ backgroundColor: colors, borderColor: '#fff', borderWidth: 2, data: counts }],
        },
        options: {
          cutout: 0,
          layout: { padding: { bottom: 25, left: 60, right: 60, top: 25 } },
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          responsive: true,
        },
      }),
    );
  }
  chartReady.value = true;
}
/** 环形图自己的图例：画布不画图例，改在下方用 HTML 列出状态与单数。 */
function renderStatusLegend(keys: string[], names: string[], colors: string[], counts: number[]) {
  const box = document.querySelector('#statusChartLegend');
  if (!box) return;
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total <= 0) {
    box.innerHTML = '';
    return;
  }
  // 只列出真正有单的状态，避免「0 单 · 0%」占满一行。
  box.innerHTML = keys
    .map((_key, index) => ({ color: colors[index], count: counts[index] ?? 0, name: names[index] }))
    .filter((row) => row.count > 0)
    .map((row) => {
      const percent = Math.round((row.count / total) * 1000) / 10;
      return '<span style="display:inline-flex;align-items:center;gap:4px;margin:0 6px;font-size:11px;color:#4b5563"><i style="width:8px;height:8px;border-radius:2px;background:' + row.color + ';display:inline-block"></i>' + row.name + ' ' + row.count + ' 单 · ' + percent + '%</span>';
    })
    .join('');
}
function loadChartLib(): Promise<void> {
  const w = window as any;
  if (w.Chart) return Promise.resolve();
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = '/vendor/chartjs/chart.umd.min.js';
    script.addEventListener('load', () => resolve());
    script.addEventListener('error', () => resolve());
    document.head.append(script);
  });
}
async function refresh() {
  await load();
  await loadUnread();
}
async function loadUnread() {
  try {
    const result = await authStore.api.call('notificationUnreadCount');
    unreadCount.value = result.count;
  } catch {
    unreadCount.value = 0;
  }
}
function onRead(count: number) {
  unreadCount.value = Math.max(0, unreadCount.value - count);
}
onMounted(async () => {
  await loadChartLib();
  await Promise.all([load(), loadUnread()]);
  timer = setInterval(() => void refresh(), 60_000);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  chartInstances.forEach((chart) => chart.destroy());
});
</script>

<template>
  <div class="target-dashboard">
    <div class="d-flex flex-wrap justify-content-between align-items-center mb-3">
      <div
        class="ov-page-title"
        data-testid="workbench-role"
        :data-role="authStore.currentOrganization?.role ?? ''"
      >
        <span class="ov-page-title-icon"><i class="bi bi-speedometer2"></i></span>
        <div>
          <h5 class="mb-0 fw-600 c-dark">仪表盘</h5>
          <p>{{ $t('workbench.dashboardSubtitle', { date: todayLabel }) }}</p>
        </div>
      </div>
      <div
        class="oms-page-actions mt-md-0"
        data-testid="workbench-account"
        :data-account="authStore.session?.user.email ?? ''"
      >
        <button
          v-for="action in visibleQuickActions"
          :key="action.key"
          type="button"
          class="btn btn-sm"
          :class="quickClass(action.key)"
          :data-testid="`dashboard-quick-${ action.key}`"
          @click="router.push(action.to)"
        >
          <i class="bi me-1" :class="action.icon"></i>{{ $t(quickLabelKey(action.key)) }}
        </button>
        <button
          type="button"
          class="btn btn-sm btn-outline-secondary"
          data-testid="workbench-notification"
          @click="drawerOpen = true"
        >
          <i class="bi bi-bell me-1"></i>{{ unreadCount }}
        </button>
      </div>
    </div>
    <p v-if="!authStore.initialized" role="status">加载中…</p>
    <p v-else-if="!organization" data-testid="no-membership">尚未加入公司</p>
    <div
      v-else-if="!canReadOrders"
      class="alert alert-warning py-2 px-3 mb-3"
      role="alert"
      data-testid="workbench-no-permission"
    >
      <i class="bi bi-lock me-1"></i>{{ $t('workbench.dashboardNoPermission') }}
    </div>
    <template v-else>
      <div
        v-if="errorText"
        class="alert alert-warning d-flex justify-content-between align-items-center py-2 px-3 mb-3"
        role="alert"
      >
        <span data-testid="workbench-error"
          ><i class="bi bi-exclamation-triangle me-1"></i>{{ errorText }}</span
        >
        <button
          type="button"
          class="btn btn-sm btn-outline-secondary"
          data-testid="workbench-dashboard-reload"
          @click="refresh"
        >
          <i class="bi bi-arrow-clockwise me-1"></i>{{ $t('workbench.reload') }}
        </button>
      </div>
      <div
        v-if="loading"
        class="text-center text-muted py-3"
        data-testid="workbench-loading"
        role="status"
      >
        {{ $t('workbench.loading') }}
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-3">
          <div class="card stat-card dash-panel h-100">
            <div class="card-body d-flex align-items-center py-2 px-3">
              <div class="stat-icon me-2 oms-stat-icon oms-stat-icon-blue">
                <i class="bi bi-file-text"></i>
              </div>
              <div>
                <div class="text-muted tx-m">{{ $t('workbench.dashboardKpiTodayOrders') }}</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-todayOrders">
                  {{ todayValidOrderCount ?? '—' }}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-3">
          <div class="card stat-card dash-panel h-100">
            <div class="card-body d-flex align-items-center py-2 px-3">
              <div class="stat-icon me-2 oms-stat-icon oms-stat-icon-sky">
                <i class="bi bi-people"></i>
              </div>
              <div>
                <div class="text-muted tx-m">{{ $t('workbench.dashboardKpiActiveOrders') }}</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-activeOrders">
                  {{ activeOrderCount ?? '—' }}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-3">
          <div class="card stat-card dash-panel h-100">
            <div class="card-body d-flex align-items-center py-2 px-3">
              <div class="stat-icon me-2 oms-stat-icon oms-stat-icon-amber">
                <i class="bi bi-clock"></i>
              </div>
              <div>
                <div class="text-muted tx-m">{{ $t('workbench.dashboardKpiPendingReview') }}</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-pendingReview">
                  {{ pendingTotal ?? '—' }}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-3">
          <div class="card stat-card dash-panel h-100">
            <div class="card-body d-flex align-items-center py-2 px-3">
              <div class="stat-icon me-2 oms-stat-icon oms-stat-icon-green">
                <i class="bi bi-cash"></i>
              </div>
              <div>
                <div class="text-muted tx-m">{{ $t('workbench.dashboardKpiMonthReceived') }}</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-monthReceived">
                  {{ formatMoney(monthReceived) }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div v-if="canApproveFinance" class="row g-3 mb-3">
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-85 c-text"
                ><i class="bi bi-cash-stack me-1 c-emerald"></i>{{ $t('workbench.dashboardPendingReceiptTitle') }}</span
              ><span
                class="badge rounded-pill oms-todo-badge oms-todo-badge-green"
                data-testid="workbench-pending-receipt-count"
                >{{ pendingReceiptRows.length }}</span
              >
            </div>
            <div class="card-body p-0">
              <div
                v-if="pendingReceiptRows.length === 0"
                class="text-center text-muted py-3 tx-85"
                data-testid="workbench-pending-receipt-empty"
              >
                {{ $t('workbench.dashboardPendingReceiptEmpty') }}
              </div>
              <ul v-else class="list-unstyled mb-0" data-testid="workbench-pending-receipt-list">
                <li
                  v-for="row in pendingReceiptRows"
                  :key="row.id"
                  class="d-flex justify-content-between align-items-center px-3 py-2 border-bottom tx-85"
                >
                  <span class="text-truncate"
                    >{{ row.orderNumber }}<span v-if="row.applicant" class="text-muted ms-2">{{
                      row.applicant
                    }}</span></span
                  >
                  <span class="fw-600 text-success">{{ formatMoney(row.amount) }}</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-85 c-text"
                ><i class="bi bi-credit-card me-1 c-danger"></i>{{ $t('workbench.dashboardPendingPaymentTitle') }}</span
              ><span
                class="badge rounded-pill oms-todo-badge oms-todo-badge-red"
                data-testid="workbench-pending-payment-count"
                >{{ pendingPaymentRows.length }}</span
              >
            </div>
            <div class="card-body p-0">
              <div
                v-if="pendingPaymentRows.length === 0"
                class="text-center text-muted py-3 tx-85"
                data-testid="workbench-pending-payment-empty"
              >
                {{ $t('workbench.dashboardPendingPaymentEmpty') }}
              </div>
              <ul v-else class="list-unstyled mb-0" data-testid="workbench-pending-payment-list">
                <li
                  v-for="row in pendingPaymentRows"
                  :key="row.id"
                  class="d-flex justify-content-between align-items-center px-3 py-2 border-bottom tx-85"
                >
                  <span class="text-truncate"
                    >{{ row.orderNumber }}<span v-if="row.applicant" class="text-muted ms-2">{{
                      row.applicant
                    }}</span></span
                  >
                  <span class="fw-600 text-danger">{{ formatMoney(row.amount) }}</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-6">
          <div
            class="card dash-panel h-100 dashboard-clickable"
            data-testid="workbench-receivable-card"
            role="button"
            tabindex="0"
            @click="modalKey = 'nearUnpaid'"
            @keydown.enter="modalKey = 'nearUnpaid'"
          >
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-clock me-1 c-amber"></i>{{ $t('workbench.dashboardReceivableTitle') }}</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <div class="d-flex justify-content-between align-items-center">
                <span class="fw-600 tx-85 c-text" data-testid="workbench-receivable-count"
                  >{{ $t('workbench.dashboardUnitOrder', { count: receivableCount ?? '—' }) }}</span
                ><span class="text-warning tx-85" data-testid="workbench-receivable-amount">{{
                  formatMoney(outstanding.receivable)
                }}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div
            class="card dash-panel h-100 dashboard-clickable"
            data-testid="workbench-payable-card"
            role="button"
            tabindex="0"
            @click="modalKey = 'unsettled'"
            @keydown.enter="modalKey = 'unsettled'"
          >
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-hourglass-split me-1 c-danger"></i>{{ $t('workbench.dashboardPayableTitle') }}</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <div class="d-flex justify-content-between align-items-center">
                <span class="fw-600 tx-85 c-text" data-testid="workbench-payable-count"
                  >{{ $t('workbench.dashboardUnitOrder', { count: payableCount ?? '—' }) }}</span
                ><span class="text-danger tx-85" data-testid="workbench-payable-amount">{{
                  formatMoney(outstanding.payable)
                }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-8">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-graph-up me-1 c-blue"></i>{{ $t('workbench.dashboardTrendTitle') }}</span
              ><span class="text-muted tx-sm">{{ $t('workbench.dashboardTrendNote') }}</span>
            </div>
            <div class="card-body py-1 px-2 d-flex flex-column justify-content-center">
              <div
                v-if="trendChartEmpty"
                class="text-center text-muted py-5"
                data-testid="trend-chart-empty"
              >
                <i class="bi bi-bar-chart d-block mb-2" style="font-size: 30px; opacity: 0.35"></i>
                <span class="tx-sm">{{ $t('workbench.dashboardTrendEmpty') }}</span>
              </div>
              <div v-else style="height: 240px; position: relative">
                <canvas id="trendChart" height="240"></canvas>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-4">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-pie-chart me-1 c-sky"></i>{{ $t('workbench.statusTitle') }}</span
              >
            </div>
            <div class="card-body py-1 px-2 d-flex flex-column justify-content-center">
              <div
                v-if="statusChartEmpty"
                class="text-center text-muted py-5"
                data-testid="status-chart-empty"
              >
                <i class="bi bi-pie-chart d-block mb-2" style="font-size: 30px; opacity: 0.35"></i>
                <span class="tx-sm">{{ $t('workbench.dashboardStatusEmpty') }}</span>
              </div>
              <template v-else>
                <div style="height: 240px; position: relative">
                  <canvas id="statusChart" height="240"></canvas>
                </div>
                <div id="statusChartLegend" style="margin-top: 6px; text-align: center"></div>
              </template>
            </div>
          </div>
        </div>
      </div>
      <div v-if="canReadCrm" class="row g-3 mb-3">
        <div class="col-12">
          <div class="oms-dashboard-surface dash-panel p-3">
            <div class="d-flex justify-content-between align-items-center mb-2">
              <span class="tx-md fw-600"><i class="bi bi-person-plus c-blue me-2"></i>CRM</span
              ><button
                type="button"
                class="crm-btn-sm crm-btn-o"
                style="font-size: 0.7rem"
                data-testid="workbench-go-leads"
                @click="router.push('/leads')"
              >
                {{ $t('workbench.dashboardCrmAll') }} <i class="bi bi-arrow-right"></i>
              </button>
            </div>
            <div class="row g-2 mb-2">
              <div class="col-4">
                <div class="text-center py-1 rounded-3" style="background: #f0f9ff">
                  <div class="tx-xs text-muted">{{ $t('workbench.dashboardCrmMyLeads') }}</div>
                  <div class="fw-600 c-blue" data-testid="workbench-crm-my-leads">
                    {{ myLeadCount ?? '—' }}
                  </div>
                </div>
              </div>
              <div class="col-4">
                <div class="text-center py-1 rounded-3" style="background: #fef3c7">
                  <div class="tx-xs text-muted">{{ $t('workbench.dashboardCrmFollowToday') }}</div>
                  <div class="fw-600 c-amber" data-testid="workbench-crm-follow-today">
                    {{ followUp.today }}
                  </div>
                </div>
              </div>
              <div class="col-4">
                <div class="text-center py-1 rounded-3" style="background: #fef2f2">
                  <div class="tx-xs text-muted">{{ $t('workbench.dashboardCrmFollowOverdue') }}</div>
                  <div class="fw-600 c-danger" data-testid="workbench-crm-follow-overdue">
                    {{ followUp.overdue }}
                  </div>
                </div>
              </div>
            </div>
            <p
              v-if="followUpTruncated"
              class="text-muted tx-xs mb-0"
              data-testid="workbench-crm-truncated"
            >
              {{ $t('workbench.dashboardOrdersTruncated', { count: 100 }) }}
            </p>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-12">
          <div class="card dash-panel border-start border-warning border-3">
            <div class="card-header bg-white d-flex align-items-center py-2 px-3">
              <i class="bi bi-exclamation-triangle text-warning me-2"></i
              ><span class="tx-md fw-600">{{ $t('workbench.dashboardRiskTitle') }}</span>
            </div>
            <div class="card-body py-2 px-3">
              <div
                v-if="riskRows.length === 0"
                class="text-center text-muted py-2 tx-md"
                data-testid="workbench-risk-empty"
              >
                <i class="bi bi-check-circle me-1 c-emerald"></i>{{ $t('workbench.dashboardRiskEmpty') }}
              </div>
              <ul v-else class="list-unstyled mb-0" data-testid="workbench-risk-list">
                <li
                  v-for="row in riskRows"
                  :key="row.key"
                  class="d-flex justify-content-between align-items-center py-1 tx-85"
                >
                  <span class="c-text"
                    ><i class="bi bi-dot"></i>{{ $t(row.labelKey) }}</span
                  >
                  <span class="d-flex align-items-center gap-2">
                    <span class="badge rounded-pill oms-todo-badge oms-todo-badge-red">{{
                      row.count
                    }}</span>
                    <button
                      type="button"
                      class="btn btn-sm btn-outline-secondary py-0 px-2"
                      :data-testid="`workbench-risk-go-${ row.key}`"
                      @click="riskTo(row)"
                    >
                      {{ row.key === 'loss' ? $t('workbench.dashboardRiskView') : $t('workbench.dashboardRiskGo') }}
                    </button>
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-calendar-event me-1 c-sky"></i>{{ $t('workbench.dashboardNearDepartureTitle') }}</span
              ><span class="text-muted tx-sm">{{ $t('workbench.dashboardNearDepartureTag') }}</span>
            </div>
            <div class="card-body p-0">
              <div
                v-if="nearDepartureRows.length === 0"
                class="text-center text-muted py-3 tx-md"
                data-testid="workbench-near-departure-empty"
              >
                {{ $t('workbench.dashboardNearDepartureEmpty') }}
              </div>
              <div v-else class="table-responsive" data-testid="workbench-near-departure-table">
                <table class="table table-sm align-middle mb-0 tx-85">
                  <thead class="table-light">
                    <tr>
                      <th>{{ $t('workbench.dashboardColOrderNumber') }}</th>
                      <th>{{ $t('workbench.dashboardColCustomer') }}</th>
                      <th>{{ $t('workbench.dashboardColProduct') }}</th>
                      <th>{{ $t('workbench.dashboardColDepartureDate') }}</th>
                      <th class="text-end">{{ $t('workbench.dashboardColOrderAmount') }}</th>
                      <th class="text-end">{{ $t('workbench.dashboardColUncollected') }}</th>
                      <th>{{ $t('workbench.dashboardColCreator') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in nearDepartureRows" :key="row.id">
                      <td>{{ row.orderNumber }}</td>
                      <td>{{ row.customerName }}</td>
                      <td>{{ row.routeName }}</td>
                      <td>{{ row.departureDate }}</td>
                      <td class="text-end">{{ formatMoney(row.receivableTotal) }}</td>
                      <td class="text-end text-warning">{{ formatMoney(row.uncollectedAmount) }}</td>
                      <td>{{ row.creatorName }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-list-ul me-1 c-blue"></i>{{ $t('workbench.dashboardRecentOrdersTitle') }}</span
              ><button
                type="button"
                class="text-decoration-none tx-sm"
                data-testid="workbench-activity-view-all"
                @click="router.push('/orders')"
              >
                {{ $t('workbench.dashboardRecentOrdersViewAll') }}
              </button>
            </div>
            <div class="card-body p-0">
              <div
                v-if="recentRows.length === 0"
                class="text-center text-muted py-3 tx-md"
                data-testid="workbench-recent-orders-empty"
              >
                {{ $t('workbench.dashboardRecentOrdersEmpty') }}
              </div>
              <div v-else class="table-responsive" data-testid="workbench-recent-orders-table">
                <table class="table table-sm align-middle mb-0 tx-85">
                  <thead class="table-light">
                    <tr>
                      <th>{{ $t('workbench.dashboardColOrderNumber') }}</th>
                      <th>{{ $t('workbench.dashboardColCustomer') }}</th>
                      <th>{{ $t('workbench.dashboardColProduct') }}</th>
                      <th class="text-end">{{ $t('workbench.dashboardColOrderAmount') }}</th>
                      <th class="text-end">{{ $t('workbench.dashboardColUncollected') }}</th>
                      <th class="text-end">{{ $t('workbench.dashboardColUnpaid') }}</th>
                      <th>{{ $t('workbench.dashboardColCreator') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in recentRows" :key="row.id">
                      <td>{{ row.orderNumber }}</td>
                      <td>{{ row.customerName }}</td>
                      <td>{{ row.routeName }}</td>
                      <td class="text-end">{{ formatMoney(row.receivableTotal) }}</td>
                      <td class="text-end text-warning">{{ formatMoney(row.uncollectedAmount) }}</td>
                      <td class="text-end text-danger">{{ formatMoney(row.unpaidAmount) }}</td>
                      <td>{{ row.creatorName }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
      <p
        v-if="nearDepartureTotal !== null && nearDepartureTotal > nearDepartureRows.length"
        class="text-muted tx-xs text-center mb-2"
        data-testid="workbench-near-departure-truncated"
      >
        {{ $t('workbench.dashboardOrdersTruncated', { count: nearDepartureRows.length }) }}
      </p>
      <div v-if="canViewReports" class="text-center mb-3">
        <button
          type="button"
          class="btn btn-sm btn-outline-secondary"
          data-testid="workbench-reload"
          @click="router.push('/reports')"
        >
          <i class="bi bi-graph-up-arrow me-1"></i>{{ $t('workbench.dashboardFullReports') }}
        </button>
      </div>
      <div
        v-if="modalConfig"
        class="dashboard-modal-mask"
        data-testid="dashboard-modal"
        @click.self="modalKey = null"
      >
        <div class="dashboard-modal">
          <div class="dashboard-modal-header">
            <span class="fw-600">{{ $t(modalConfig.titleKey) }}</span>
            <button
              type="button"
              class="btn btn-sm btn-outline-secondary"
              data-testid="dashboard-modal-close"
              @click="modalKey = null"
            >
              <i class="bi bi-x-lg"></i>
            </button>
          </div>
          <div class="dashboard-modal-body">
            <div
              v-if="modalConfig.rows.length === 0"
              class="text-center text-muted py-3 tx-md"
              data-testid="dashboard-modal-empty"
            >
              {{ $t('workbench.dashboardModalEmpty') }}
            </div>
            <div v-else class="table-responsive" data-testid="dashboard-modal-table">
              <table class="table table-sm align-middle mb-0 tx-85">
                <thead class="table-light">
                  <tr>
                    <th v-for="column in modalConfig.columns" :key="column.field">
                      {{ $t(column.labelKey) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in modalConfig.rows" :key="row.id">
                    <td v-for="column in modalConfig.columns" :key="column.field">
                      {{
                        column.money
                          ? formatMoney(Number(row[column.field]))
                          : String(row[column.field] ?? '')
                      }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p
              v-if="riskPoolTruncated"
              class="text-muted tx-xs text-center mb-0 mt-2"
              data-testid="dashboard-modal-truncated"
            >
              {{ $t('workbench.dashboardModalTruncated', { count: riskPool.length }) }}
            </p>
          </div>
        </div>
      </div>
      <MemberManagementPanel v-if="isAdmin" class="target-dashboard-semantic" />
      <NotificationDrawer v-model:open="drawerOpen" @read="onRead" />
    </template>
  </div>
</template>
<style scoped>
.target-dashboard-semantic {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.target-dashboard .stat-icon.me-2 {
  width: 38px;
  height: 38px;
  font-size: 1.1rem;
}
.target-dashboard .oms-stat-icon-sky {
  background: #f0f9ff;
  color: #38bdf8;
}
.target-dashboard .btn-add {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}
.target-dashboard .btn-submit {
  background: #fff7ed;
  border-color: #fed7aa;
  color: #c2410c;
}
.target-dashboard .btn-view {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}
.target-dashboard .dashboard-clickable {
  cursor: pointer;
}
.dashboard-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(15 23 42 / 45%);
}
.dashboard-modal {
  width: min(1100px, 94vw);
  max-height: 82vh;
  overflow: auto;
  background: #fff;
  border-radius: 10px;
  box-shadow: 0 18px 48px rgb(15 23 42 / 22%);
}
.dashboard-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid #e5e7eb;
}
.dashboard-modal-body {
  padding: 8px 14px 14px;
}
</style>
