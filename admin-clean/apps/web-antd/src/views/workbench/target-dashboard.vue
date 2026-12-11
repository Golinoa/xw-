<script lang="ts" setup>
import type { AuditEvent, DashboardOverviewResponse, ReportResponse } from '@erp/contracts';

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { authorizationForRole, type Permission, PERMISSIONS } from '@erp/contracts';

import NotificationDrawer from '#/components/notification-drawer.vue';
import { useAuthStore } from '#/store';

import MemberManagementPanel from './member-management-panel.vue';
import {
  buildKpiCards,
  type KpiCard,
  monthRangeOf,
  statusSlices,
  todayIso,
} from './workbench-display';

defineOptions({ name: 'Workbench' });

const authStore = useAuthStore();
const router = useRouter();
const organization = computed(() => authStore.currentOrganization);
const isAdmin = computed(() => organization.value?.role === 'admin');
const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canReadOrders = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canReadAudit = computed(() => permissions.value.includes(PERMISSIONS.AUDIT_READ));

const loading = ref(true);
const errorText = ref('');
const report = ref<null | ReportResponse>(null);
const overview = ref<DashboardOverviewResponse | null>(null);
const pendingApplications = ref<null | number>(null);
const todoLeadTotal = ref<null | number>(null);
const departuresToday = ref<null | number>(null);
const activities = ref<AuditEvent[]>([]);
const unreadCount = ref(0);
const drawerOpen = ref(false);
const chartReady = ref(false);
let chartInstances: any[] = [];
let timer: ReturnType<typeof setInterval> | undefined;

const kpiCards = computed<KpiCard[]>(() =>
  buildKpiCards({
    pendingApplications: pendingApplications.value,
    report: report.value,
    todoLeads: todoLeadTotal.value,
  }),
);
const kpiValue = (key: string) => {
  const c = kpiCards.value.find((x) => x.key === key);
  if (!c || c.value === null) return c?.format === 'money' ? '¥0.00' : '0';
  return c.format === 'money' ? `¥${Number(c.value).toFixed(2)}` : String(c.value);
};
const statusRows = computed(() => statusSlices(overview.value?.byStatus));
// 没有任何有效订单时环形图没有可画的弧段，画布会留一片空白，改为显示空态文案。
const statusChartEmpty = computed(() => statusRows.value.every((row) => row.count <= 0));
// 本月既没收款也没付款时柱状图是一排空柱、y 轴只剩「¥1/¥0」两个假刻度，改为显示空态文案。
const trendChartEmpty = computed(() =>
  (overview.value?.daily ?? []).every((day) => (day.received ?? 0) === 0 && (day.paid ?? 0) === 0),
);

async function loadReport() {
  if (!canReadOrders.value) return;
  report.value = await authStore.api.call('getTenantReport', { body: monthRangeOf() });
}
async function loadOverview() {
  if (!canReadOrders.value) return;
  overview.value = await authStore.api.call('getDashboardOverview', { body: monthRangeOf() });
}
async function loadPendingApplications() {
  if (!canReadOrders.value) return;
  const r = await authStore.api.call('listFinanceApplications', {
    body: { page: 1, pageSize: 15, status: 'pending' },
  });
  pendingApplications.value = r.total;
}
async function loadTodoLeads() {
  const ownerId = authStore.session?.user.id;
  if (!canReadOrders.value || !ownerId) return;
  const stages = ['new', 'contacting', 'quoting', 'proposal'];
  const totals = await Promise.all(
    stages.map(async (stage) => {
      const page = await authStore.api.call('listLeads', {
        body: { ownerId, page: 1, pageSize: 15, stage },
      });
      return page.total;
    }),
  );
  todoLeadTotal.value = totals.reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0);
}
async function loadDepartures() {
  if (!canReadOrders.value) return;
  const today = todayIso();
  const r = await authStore.api.call('listOrders', {
    body: { departureFrom: today, departureTo: today, page: 1, pageSize: 15 },
  });
  departuresToday.value = r.total;
}
async function loadActivities() {
  if (!canReadAudit.value) return;
  try {
    const r = await authStore.api.call('listAuditEvents', {
      body: { order: 'desc', page: 1, pageSize: 8, sort: 'createdAt' },
    });
    activities.value = r.items;
  } catch {
    activities.value = [];
  }
}
async function loadUnread() {
  try {
    const result = await authStore.api.call('notificationUnreadCount');
    unreadCount.value = result.count;
  } catch {
    unreadCount.value = 0;
  }
}
async function load() {
  loading.value = true;
  errorText.value = '';
  const results = await Promise.allSettled([
    loadReport(),
    loadOverview(),
    loadPendingApplications(),
    loadTodoLeads(),
    loadDepartures(),
  ]);
  if (results.some((result) => result.status === 'rejected')) {
    errorText.value = '仪表盘数据加载失败';
  }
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
async function renderCharts() {
  const w = window as any;
  if (!w.Chart) return;
  chartInstances.forEach((c) => c.destroy());
  chartInstances = [];
  const trend = document.querySelector('#trendChart') as HTMLCanvasElement | null;
  const status = document.querySelector('#statusChart') as HTMLCanvasElement | null;
  const days = overview.value?.daily ?? [];
  const labels = Array.from({ length: 7 }, (_, i) => i + 1 + '日');
  const values = (field: 'paid' | 'received') =>
    Array.from({ length: 7 }, (_, i) => days[i]?.[field] ?? 0);
  if (trend && !trendChartEmpty.value) {
    chartInstances.push(
      new w.Chart(trend.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: '已收款',
              data: values('received'),
              backgroundColor: 'rgba(34,197,94,.7)',
              borderColor: '#22c55e',
              borderWidth: 1,
              borderRadius: 4,
            },
            {
              label: '退款',
              data: Array.from({length: 7}).fill(0),
              backgroundColor: 'rgba(251,146,60,.8)',
              borderColor: '#f97316',
              borderWidth: 1,
              borderRadius: 4,
            },
            {
              label: '已付款',
              data: values('paid'),
              backgroundColor: 'rgba(239,68,68,.7)',
              borderColor: '#ef4444',
              borderWidth: 1,
              borderRadius: 4,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'top', labels: { boxWidth: 10, padding: 8, font: { size: 10 } } },
          },
          scales: { y: { beginAtZero: true, ticks: { callback: axisMoney, font: { size: 9 } } } },
        },
      }),
    );
  }
  const bg = ['#f59e0b', '#3b82f6', '#22c55e', '#ef4444'];
  const keys = ['booking', 'active', 'completed', 'cancelled'];
  const names = ['预订单', '进行中', '已锁团', '已取消'];
  const counts = keys.map((k) => statusRows.value.find((s) => s.status === k)?.count ?? 0);
  renderStatusLegend(keys, names, bg, counts);
  if (status && counts.some((count) => count > 0)) {
    chartInstances.push(
      new w.Chart(status.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: names,
          datasets: [{ data: counts, backgroundColor: bg, borderWidth: 2, borderColor: '#fff' }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: 0,
          layout: { padding: { left: 60, right: 60, top: 25, bottom: 25 } },
          plugins: { legend: { display: false } },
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
    .map((_key, index) => ({ count: counts[index] ?? 0, color: colors[index], name: names[index] }))
    .filter((row) => row.count > 0)
    .map((row) => {
      const percent = Math.round((row.count / total) * 1000) / 10;
      return `<span style="display:inline-flex;align-items:center;gap:4px;margin:0 6px;font-size:11px;color:#4b5563"><i style="width:8px;height:8px;border-radius:2px;background:${row.color};display:inline-block"></i>${row.name} ${row.count} 单 · ${percent}%</span>`;
    })
    .join('');
}
function loadChartLib(): Promise<void> {
  const w = window as any;
  if (w.Chart) return Promise.resolve();
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = '/vendor/chartjs/chart.umd.min.js';
    s.addEventListener('load', () => resolve());
    s.addEventListener('error', () => resolve());
    document.head.append(s);
  });
}
async function refresh() {
  await load();
  await loadActivities();
  await loadUnread();
}
function onRead(count: number) {
  unreadCount.value = Math.max(0, unreadCount.value - count);
}
onMounted(async () => {
  await loadChartLib();
  await Promise.all([load(), loadActivities(), loadUnread()]);
  timer = setInterval(() => void refresh(), 60_000);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  chartInstances.forEach((c) => c.destroy());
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
          <p>查看今日业务、待办事项与需要关注的订单 · 2026年12月07日</p>
        </div>
      </div>
      <div
        class="oms-page-actions mt-md-0"
        data-testid="workbench-account"
        :data-account="authStore.session?.user.email ?? ''"
      >
        <button class="btn btn-sm btn-submit" @click="router.push('/review')">
          <i class="bi bi-check2-circle me-1"></i>去审核
</button
        ><button class="btn btn-sm btn-view" @click="router.push('/reports')">
          <i class="bi bi-graph-up me-1"></i>查看经营分析
        </button>
      </div>
    </div>
    <p v-if="!authStore.initialized" role="status">加载中…</p>
    <p v-else-if="!organization" data-testid="no-membership">尚未加入公司</p>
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
          <i class="bi bi-arrow-clockwise me-1"></i>重新加载
        </button>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-3">
          <div class="card stat-card dash-panel h-100">
            <div class="card-body d-flex align-items-center py-2 px-3">
              <div class="stat-icon me-2 oms-stat-icon oms-stat-icon-blue">
                <i class="bi bi-file-text"></i>
              </div>
              <div>
                <div class="text-muted tx-m">今日有效订单</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-kpiOrders">
                  {{ kpiValue('kpiOrders') }}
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
                <div class="text-muted tx-m">进行中订单</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-kpiMyLeads">
                  {{ overview?.byStatus?.find((s) => s.status === 'active')?.count ?? 0 }}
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
                <div class="text-muted tx-m">待我审核事项</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-kpiPendingApplications">
                  {{ kpiValue('kpiPendingApplications') }}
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
                <div class="text-muted tx-m">本月已收款</div>
                <div class="oms-stat-num" data-testid="workbench-kpi-kpiReceived">
                  {{ kpiValue('kpiReceived') }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-85 c-text"
                ><i class="bi bi-cash-stack me-1 c-emerald"></i>待我审核收款</span
              ><span class="badge rounded-pill oms-todo-badge oms-todo-badge-green">0</span>
            </div>
            <div class="card-body p-0">
              <div class="text-center text-muted py-3 tx-85">暂无待审核收款</div>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-85 c-text"
                ><i class="bi bi-credit-card me-1 c-danger"></i>待我审核付款</span
              ><span class="badge rounded-pill oms-todo-badge oms-todo-badge-red">0</span>
            </div>
            <div class="card-body p-0">
              <div class="text-center text-muted py-3 tx-85">暂无待审核付款</div>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"><i class="bi bi-clock me-1 c-amber"></i>待收款订单</span>
            </div>
            <div class="card-body py-2 px-3">
              <div class="d-flex justify-content-between align-items-center">
                <span class="fw-600 tx-85 c-text" data-testid="workbench-go-departures"
                  >{{ departuresToday ?? 0 }} 单</span
                ><span class="text-warning tx-85"
                  >¥{{ (report?.finance.pendingIn ?? 0).toFixed(2) }}</span
                >
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-hourglass-split me-1 c-danger"></i>待付款订单</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <div class="d-flex justify-content-between align-items-center">
                <span class="fw-600 tx-85 c-text">0 单</span
                ><span class="text-danger tx-85"
                  >¥{{ (report?.finance.pendingOut ?? 0).toFixed(2) }}</span
                >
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
                ><i class="bi bi-graph-up me-1 c-blue"></i>本月资金收付趋势</span
              ><span class="text-muted tx-sm">已审核收付款</span>
            </div>
            <div class="card-body py-1 px-2 d-flex flex-column justify-content-center">
              <div
                v-if="trendChartEmpty"
                class="text-center text-muted py-5"
                data-testid="trend-chart-empty"
              >
                <i class="bi bi-bar-chart d-block mb-2" style="font-size: 30px; opacity: 0.35"></i>
                <span class="tx-sm">本月暂无收付款记录</span>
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
                ><i class="bi bi-pie-chart me-1 c-sky"></i>有效订单状态</span
              >
            </div>
            <div class="card-body py-1 px-2 d-flex flex-column justify-content-center">
              <div
                v-if="statusChartEmpty"
                class="text-center text-muted py-5"
                data-testid="status-chart-empty"
              >
                <i class="bi bi-pie-chart d-block mb-2" style="font-size: 30px; opacity: 0.35"></i>
                <span class="tx-sm">暂无有效订单</span>
              </div>
              <template v-else>
                <div style="height: 260px; position: relative">
                  <canvas id="statusChart" height="260"></canvas>
                </div>
                <div id="statusChartLegend" style="margin-top: 6px; text-align: center"></div>
              </template>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-12">
          <div class="oms-dashboard-surface dash-panel p-3">
            <div class="d-flex justify-content-between align-items-center mb-2">
              <span class="tx-md fw-600"><i class="bi bi-person-plus c-blue me-2"></i>CRM</span
              ><button
                class="crm-btn-sm crm-btn-o"
                style="font-size: 0.7rem"
                data-testid="workbench-go-leads"
                @click="router.push('/leads')"
              >
                全部 <i class="bi bi-arrow-right"></i>
              </button>
            </div>
            <div class="row g-2 mb-2">
              <div class="col-4">
                <div class="text-center py-1 rounded-3" style="background: #f0f9ff">
                  <div class="tx-xs text-muted">我的线索</div>
                  <div class="fw-600 c-blue" data-testid="workbench-kpi-kpiMyLeads">
                    {{ kpiValue('kpiMyLeads') }}
                  </div>
                </div>
              </div>
              <div class="col-4">
                <div class="text-center py-1 rounded-3" style="background: #fef3c7">
                  <div class="tx-xs text-muted">今日待跟进</div>
                  <div class="fw-600 c-amber">0</div>
                </div>
              </div>
              <div class="col-4">
                <div class="text-center py-1 rounded-3" style="background: #fef2f2">
                  <div class="tx-xs text-muted">逾期未跟</div>
                  <div class="fw-600 c-danger">0</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-12">
          <div class="card dash-panel border-start border-warning border-3">
            <div class="card-header bg-white d-flex align-items-center py-2 px-3">
              <i class="bi bi-exclamation-triangle text-warning me-2"></i
              ><span class="tx-md fw-600">风险提醒</span>
            </div>
            <div class="card-body py-2 px-3">
              <div
                class="text-center text-muted py-2 tx-md"
                data-testid="workbench-activity-no-permission"
              >
                <i class="bi bi-check-circle me-1 c-emerald"></i>当前暂无风险提醒
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-calendar-event me-1 c-sky"></i>近期出发订单</span
              ><span class="text-muted tx-sm">近7天</span>
            </div>
            <div class="card-body p-0">
              <div class="text-center text-muted py-3 tx-md">暂无近期出发订单</div>
            </div>
          </div>
        </div>
        <div class="col-md-6">
          <div class="card dash-panel h-100">
            <div class="card-header bg-white d-flex justify-content-between py-2 px-3">
              <span class="tx-md c-text"><i class="bi bi-list-ul me-1 c-blue"></i>最近有效订单</span
              ><button
                class="text-decoration-none tx-sm"
                data-testid="workbench-activity-view-all"
                @click="router.push('/orders')"
              >
                查看全部 →
              </button>
            </div>
            <div class="card-body p-0">
              <div class="text-center text-muted py-3 tx-md">暂无订单</div>
            </div>
          </div>
        </div>
      </div>
      <div class="text-center mb-3">
        <button
          class="btn btn-sm btn-outline-secondary"
          data-testid="workbench-reload"
          @click="refresh"
        >
          <i class="bi bi-graph-up-arrow me-1"></i>查看完整经营分析
        </button>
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
</style>
