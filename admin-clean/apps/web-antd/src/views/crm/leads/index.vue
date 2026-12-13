<script lang="ts" setup>
import type { Lead, LeadStage } from '@erp/contracts';

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import {
  authorizationForRole,
  type Permission,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Input,
  InputNumber,
  message,
  Modal,
  Select,
  SelectOption,
} from 'ant-design-vue';

import { ApiClientError, ContractViolationError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { monthRangeOf, todayIso } from '../../workbench/workbench-display';
import {
  type DashboardKpi,
  dashboardKpis,
  expectedAmount,
  isOverdueLead,
  rankingEntries,
  riskLabelKey,
  todayFollowLeads,
} from './lead-dashboard-display';
import {
  budgetFilled,
  funnelRows,
  maskPhone,
  stageLabelKey,
} from './lead-display';

/**
 * CRM 仪表盘（目标站「CRM管理」入口，1:1 浅色 OMS）。
 * 业务数据全部走真实 API：getLeadFunnel / listLeads / listOrders / getTenantReport。
 * 线索列表保留在 /leads/list，跟进/认领/转客户/转订单等动作仍在列表页完成。
 */
defineOptions({ name: 'CrmDashboard' });

const authStore = useAuthStore();
const router = useRouter();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.ORDER_READ),
);
const canWrite = computed(() =>
  permissions.value.includes(PERMISSIONS.ORDER_WRITE),
);

const loading = ref(true);
const errorText = ref('');
const leads = ref<Lead[]>([]);
const funnel = ref<null | {
  convertedCustomers: number;
  convertedOrders: number;
  from: string;
  stages: Record<string, number>;
  to: string;
  total: number;
}>(null);
const departureTotal = ref(0);
const trendRange = ref<'7' | '30' | 'month'>('month');
const chartReady = ref(false);
let chartInstance: any = null;
let timer: ReturnType<typeof setInterval> | undefined;

const todayLabel = computed(() => {
  const n = new Date();
  return (
    n.getFullYear() +
    '年' +
    String(n.getMonth() + 1).padStart(2, '0') +
    '月' +
    String(n.getDate()).padStart(2, '0') +
    '日'
  );
});
const monthOrders = computed(() => funnel.value?.convertedOrders ?? 0);

function isToday(value: null | string | undefined): boolean {
  return Boolean(value && String(value).slice(0, 10) === todayIso());
}
function isOverdue(lead: Lead): boolean {
  return isOverdueLead(lead, new Date());
}
function inStages(lead: Lead, stages: LeadStage[]): boolean {
  return stages.includes(lead.stage);
}

/** 预计成交金额：未终态线索的预算上限求和（无上限取下限），口径见 lead-dashboard-display。 */
const expectedTotal = computed(() => expectedAmount(leads.value));

/** 五张 KPI 全部由纯逻辑层给出，页面只负责取数与渲染。 */
const kpis = computed(() =>
  dashboardKpis({
    amount: expectedTotal.value,
    funnel: funnel.value,
    leads: leads.value,
    now: new Date(),
    today: todayIso(),
  }),
);
function kpiText(kpi: DashboardKpi): string {
  if (kpi.ratio) return kpi.value === null ? '0%' : formatRatio(kpi.value);
  if (kpi.money) {
    return Number(kpi.value) === 0 ? '¥0' : formatMoney(Number(kpi.value));
  }
  return String(kpi.value);
}

const stageRows = computed(() => funnelRows(funnel.value));
const stageWon = computed(() => funnel.value?.stages?.won ?? 0);
const stageLost = computed(() => funnel.value?.stages?.lost ?? 0);

const taskTiles = computed(() => {
  const rows = leads.value;
  return [
    {
      label: '待跟进客户',
      value: rows.filter(
        (l) => inStages(l, ['new', 'contacting']) && Boolean(l.nextFollowUpAt),
      ).length,
      icon: 'bi-person-lines-fill',
      tone: 'blue',
    },
    {
      label: '超时客户',
      value: rows.filter((l) => isOverdue(l)).length,
      icon: 'bi-alarm',
      tone: 'red',
    },
    {
      label: '待报价客户',
      value: rows.filter((l) => inStages(l, ['quoting'])).length,
      icon: 'bi-file-earmark-text',
      tone: 'amber',
    },
    {
      label: '待成交客户',
      value: rows.filter((l) => inStages(l, ['proposal'])).length,
      icon: 'bi-patch-check',
      tone: 'green',
    },
    {
      label: '今日出发',
      value: departureTotal.value,
      icon: 'bi-airplane',
      tone: 'sky',
    },
    {
      label: '今日返团',
      value: rows.filter((l) => isToday(l.expectedDate) && l.stage === 'won')
        .length,
      icon: 'bi-bus-front',
      tone: 'purple',
    },
  ];
});
/** 今日待跟进行：目标站跟进面板的九列表格数据源。 */
const todayRows = computed(() =>
  todayFollowLeads(leads.value, todayIso()).map((lead) => ({
    budget: budgetFilled(lead.budgetMin, lead.budgetMax)
      ? formatMoney(Number(lead.budgetMax ?? lead.budgetMin))
      : $t('leads.budgetUnset'),
    intent: lead.intentLevel || '—',
    key: lead.id,
    name: lead.name,
    owner: lead.ownerName || '—',
    phone: maskPhone(lead.phone) || '—',
    riskKey: riskLabelKey(lead, new Date(), todayIso()),
    source: lead.source || '—',
    stageKey: stageLabelKey(lead.stage),
  })),
);

/** 排行：按负责人聚合成交数 / 跟进数 / 成交率，首行与目标站同口径。 */
const ranking = computed(() => rankingEntries(leads.value).slice(0, 5));

const overdueCount = computed(() => leads.value.filter((l) => isOverdue(l)).length);
const adviceText = computed(() =>
  overdueCount.value > 0
    ? '有 ' + overdueCount.value + ' 条线索跟进超时，请及时处理。'
    : '当前所有线索跟进正常，继续保持！',
);

async function loadFunnel() {
  if (!canRead.value) {
    funnel.value = null;
    return;
  }
  funnel.value = await authStore.api.call('getLeadFunnel', {
    body: monthRangeOf(),
  });
}
async function loadLeads() {
  if (!canRead.value) {
    leads.value = [];
    return;
  }
  const result = await authStore.api.call('listLeads', {
    body: {
      inPool: false,
      order: 'desc',
      page: 1,
      pageSize: 100,
      sort: 'createdAt',
    },
  });
  leads.value = result.items;
}
async function loadDepartures() {
  if (!canRead.value) {
    departureTotal.value = 0;
    return;
  }
  const today = todayIso();
  const r = await authStore.api.call('listOrders', {
    body: { departureFrom: today, departureTo: today, page: 1, pageSize: 15 },
  });
  departureTotal.value = r.total;
}
async function load() {
  loading.value = true;
  errorText.value = '';
  const results = await Promise.allSettled([
    loadFunnel(),
    loadLeads(),
    loadDepartures(),
  ]);
  if (results.some((x) => x.status === 'rejected'))
    errorText.value = 'CRM 仪表盘数据加载失败';
  loading.value = false;
  await nextTick();
  void renderChart();
}

function trendDays(): string[] {
  const n = new Date();
  const count =
    trendRange.value === '7' ? 7 : (trendRange.value === '30' ? 30 : n.getDate());
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() - i);
    out.push(
      String(d.getMonth() + 1).padStart(2, '0') +
        '/' +
        String(d.getDate()).padStart(2, '0'),
    );
  }
  return out;
}
function trendData(): { added: number[]; converted: number[] } {
  const days = trendDays();
  const added = days.map(() => 0);
  const converted = days.map(() => 0);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const span =
    trendRange.value === '7'
      ? 7
      : (trendRange.value === '30'
        ? 30
        : start.getDate());
  start.setDate(start.getDate() - (span - 1));
  for (const lead of leads.value) {
    const created = new Date(lead.createdAt);
    if (Number.isNaN(created.getTime())) continue;
    const idx = Math.floor((created.getTime() - start.getTime()) / 86_400_000);
    if (idx >= 0 && idx < days.length) {
      const pos = days.length - 1 - idx;
      added[pos] = (added[pos] ?? 0) + 1;
      if (lead.convertedOrderId) converted[pos] = (converted[pos] ?? 0) + 1;
    }
  }
  return { added, converted };
}
async function renderChart() {
  const w = window as any;
  if (!w.Chart) return;
  const canvas = document.querySelector(
    '#crmTrendChart',
  ) as HTMLCanvasElement | null;
  if (!canvas) return;
  if (chartInstance) chartInstance.destroy();
  const { added, converted } = trendData();
  chartInstance = new w.Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: trendDays(),
      datasets: [
        {
          label: '新增',
          data: added,
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59,130,246,.12)',
          fill: true,
          tension: 0.25,
          pointRadius: 2,
          borderWidth: 2,
        },
        {
          label: '转单',
          data: converted,
          borderColor: '#22c55e',
          backgroundColor: 'rgba(34,197,94,.12)',
          fill: true,
          tension: 0.25,
          pointRadius: 2,
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: { boxWidth: 10, padding: 8, font: { size: 10 } },
        },
      },
      scales: {
        y: { beginAtZero: true, ticks: { stepSize: 0.5, font: { size: 9 } } },
        x: { ticks: { font: { size: 9 } } },
      },
    },
  });
  chartReady.value = true;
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
function setRange(range: '7' | '30' | 'month') {
  trendRange.value = range;
  void renderChart();
}
function refresh() {
  void load();
}
function go(to: string) {
  void router.push(to);
}

const createOpen = ref(false);
const saving = ref(false);
const createForm = {
  adultCount: 2,
  budgetMax: 0,
  budgetMin: 0,
  childCount: 0,
  departureCity: '',
  destination: '',
  email: '',
  expectedDate: '',
  intentLevel: '中',
  name: '',
  phone: '',
  remark: '',
  source: '',
  tripType: '跟团游',
  wechat: '',
};
const requiredFields = [
  ['name', 'leads.formName'],
  ['phone', 'leads.formPhone'],
  ['source', 'leads.formSource'],
  ['destination', 'leads.formDestination'],
  ['departureCity', 'leads.formDepartureCity'],
  ['expectedDate', 'leads.formExpectedDate'],
] as const;
async function createLead() {
  const missing = requiredFields
    .filter(([key]) => String((createForm as any)[key] ?? '').trim() === '')
    .map(([, label]) => $t(label));
  if (missing.length > 0) {
    errorText.value = $t('leads.createRequired', {
      fields: missing.join('、'),
    });
    return;
  }
  saving.value = true;
  try {
    await authStore.api.call('createLead', {
      body: {
        adultCount: createForm.adultCount,
        budgetMax: createForm.budgetMax,
        budgetMin: createForm.budgetMin,
        childCount: createForm.childCount,
        departureCity: createForm.departureCity.trim(),
        destination: createForm.destination.trim(),
        expectedDate: createForm.expectedDate,
        intentLevel: createForm.intentLevel.trim(),
        name: createForm.name.trim(),
        phone: createForm.phone.trim(),
        source: createForm.source.trim(),
        tripType: createForm.tripType.trim(),
        ...(createForm.email.trim() ? { email: createForm.email.trim() } : {}),
        ...(createForm.remark.trim()
          ? { remark: createForm.remark.trim() }
          : {}),
        ...(createForm.wechat.trim()
          ? { wechat: createForm.wechat.trim() }
          : {}),
      },
    });
    createOpen.value = false;
    message.success($t('leads.created'));
    refresh();
  } catch (error) {
    if (error instanceof ApiClientError) errorText.value = error.message;
    else if (error instanceof ContractViolationError)
      errorText.value = error.issues
        .map((i) => i.path + ':' + i.code)
        .join('、');
    else errorText.value = $t('leads.createFailed');
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  await loadChartLib();
  await load();
  timer = setInterval(() => void refresh(), 60_000);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  if (chartInstance) chartInstance.destroy();
});
</script>

<template>
  <div class="crm-dashboard">
    <nav
      class="crm-nav d-flex align-items-center gap-1 pb-2 mb-3"
      aria-label="CRM 导航"
    >
      <a
        href="/leads"
        class="crm-nav-btn crm-btn-p"
        @click.prevent="go('/leads')"
        ><i class="bi bi-speedometer2"></i> 仪表盘</a
      >
      <a
        href="/leads/list"
        class="crm-nav-btn crm-btn-o"
        @click.prevent="go('/leads/list')"
        ><i class="bi bi-list-ul"></i> 线索列表</a
      >
      <a
        href="/leads/pool"
        class="crm-nav-btn crm-btn-o"
        @click.prevent="go('/leads/pool')"
        ><i class="bi bi-water"></i> 公海</a
      >
      <a
        href="/leads/trash"
        class="crm-nav-btn crm-btn-o"
        @click.prevent="go('/leads/trash')"
        ><i class="bi bi-trash"></i> 回收站</a
      >
      <a
        href="/leads/settings"
        class="crm-nav-btn crm-btn-o"
        @click.prevent="go('/leads/settings')"
        ><i class="bi bi-gear"></i> 设置</a
      >
    </nav>

    <div
      class="d-flex flex-wrap justify-content-between align-items-start mb-3"
    >
      <div data-testid="crm-dashboard-title">
        <h1 class="crm-title mb-0">CRM 仪表盘</h1>
        <div class="crm-sm mt-0">
          {{ todayLabel }} · 本月 {{ monthOrders }} 单成交
        </div>
      </div>
      <div class="d-flex gap-2">
        <button
          v-if="canWrite"
          class="btn btn-sm btn-primary"
          type="button"
          data-testid="crm-create-lead"
          @click="createOpen = true"
        >
          <i class="bi bi-plus-lg me-1"></i>新建线索
        </button>
        <button
          class="btn btn-sm btn-light"
          type="button"
          data-testid="crm-quick-follow"
          @click="go('/leads/list')"
        >
          <i class="bi bi-lightning-charge me-1"></i>快速跟进
        </button>
      </div>
    </div>

    <div
      v-if="errorText"
      class="alert alert-warning py-2 px-3 mb-3"
      role="alert"
      data-testid="crm-dashboard-error"
    >
      <i class="bi bi-exclamation-triangle me-1"></i>{{ errorText }}
      <button
        type="button"
        class="btn btn-sm btn-outline-secondary ms-2"
        @click="refresh"
      >
        重新加载
      </button>
    </div>

    <template v-if="canRead">
      <div class="row g-3 mb-3">
        <div v-for="kpi in kpis" :key="kpi.key" class="col-6 col-md-4 col-xl-2">
          <div class="card oms-card stat-card h-100">
            <div class="card-body d-flex align-items-center py-2 px-3">
              <div
                class="stat-icon me-2 oms-stat-icon"
                :class="`oms-stat-icon-${ kpi.tone}`"
              >
                <i class="bi" :class="kpi.icon"></i>
              </div>
              <div class="min-w-0">
                <div class="text-muted tx-m">{{ $t(kpi.labelKey) }}</div>
                <div class="oms-stat-num" :data-testid="`crm-kpi-${ kpi.key}`">
                  {{ kpiText(kpi) }}
                </div>
                <div
                  class="tx-xs"
                  :class="kpi.subTone === 'danger'
                      ? 'c-danger'
                      : kpi.subTone === 'success'
                        ? 'c-success'
                        : 'text-muted'"
                >
                  {{ $t(kpi.subKey, kpi.subParams ?? {}) }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="row g-3 mb-3">
        <div class="col-lg-8">
          <div class="card oms-card dash-panel h-100">
            <div
              class="card-header bg-white d-flex justify-content-between align-items-center py-2 px-3"
            >
              <span class="tx-md c-text"
                ><i class="bi bi-graph-up me-1 c-blue"></i>客户趋势</span
              >
              <div
                class="btn-group btn-group-sm"
                role="group"
                aria-label="trend range"
              >
                <button
                  type="button"
                  class="btn"
                  :class="trendRange === '7' ? 'btn-primary' : 'btn-light'"
                  @click="setRange('7')"
                >
                  7天
                </button>
                <button
                  type="button"
                  class="btn"
                  :class="trendRange === '30' ? 'btn-primary' : 'btn-light'"
                  @click="setRange('30')"
                >
                  30天
                </button>
                <button
                  type="button"
                  class="btn"
                  :class="trendRange === 'month' ? 'btn-primary' : 'btn-light'"
                  @click="setRange('month')"
                >
                  本月
                </button>
              </div>
            </div>
            <div class="card-body py-2 px-3">
              <div style="height: 240px; position: relative">
                <canvas id="crmTrendChart" height="240"></canvas>
              </div>
              <p v-if="!chartReady" class="text-center text-muted tx-xs mb-0">
                图表加载中…
              </p>
            </div>
          </div>
        </div>
        <div class="col-lg-4">
          <div class="card oms-card dash-panel h-100">
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-pie-chart me-1 c-sky"></i>销售漏斗</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <div
                v-for="row in stageRows.slice(0, 4)"
                :key="row.stage"
                class="d-flex justify-content-between align-items-center py-1 tx-sm"
              >
                <span
                  ><i
                    class="bi bi-circle-fill me-2"
                    :class="
                      `c-${ 
                      row.stage === 'new'
                        ? 'blue'
                        : row.stage === 'contacting'
                          ? 'amber'
                          : row.stage === 'quoting'
                            ? 'purple'
                            : 'sky'}`
                    "
                  ></i
                  >{{ $t(stageLabelKey(row.stage)) }}</span
                >
                <span class="fw-600">{{ formatRatio(row.ratio) }}</span>
              </div>
              <div class="d-flex justify-content-around border-top pt-2 mt-2">
                <div class="text-center">
                  <div class="fw-600 c-emerald">{{ stageWon }}</div>
                  <div class="text-muted tx-xs">已成单</div>
                </div>
                <div class="text-center">
                  <div class="fw-600 c-danger">{{ stageLost }}</div>
                  <div class="text-muted tx-xs">已放弃</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="row g-3 mb-3">
        <div class="col-lg-8">
          <div class="card oms-card dash-panel h-100">
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-list-check me-1 c-blue"></i>CRM 任务中心</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <div class="row g-2">
                <div
                  v-for="tile in taskTiles"
                  :key="tile.label"
                  class="col-4 col-md-2"
                >
                  <div class="text-center py-2 rounded-3 oms-crm-task">
                    <i
                      class="bi d-block mb-1"
                      :class="[tile.icon, `c-${ tile.tone}`]"
                    ></i>
                    <div class="fw-600">{{ tile.value }}</div>
                    <div class="tx-xs text-muted">{{ tile.label }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-lg-4">
          <div
            class="card oms-card h-100"
            style="background: #fffdf5; border: 1px solid #fde68a"
          >
            <div class="card-header bg-transparent py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-lightbulb me-1 c-amber"></i>AI 工作建议</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <p class="tx-sm mb-2">
                <i
                  class="bi bi-circle-fill c-emerald me-2"
                  style="font-size: 0.5rem"
                ></i
                >{{ adviceText }}
              </p>
              <button
                class="btn btn-sm btn-outline-secondary"
                type="button"
                data-testid="crm-handle-overdue"
                @click="go('/leads/list')"
              >
                <i class="bi bi-arrow-right me-1"></i>处理超时
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="row g-3 mb-3">
        <div class="col-12">
          <div class="card oms-card dash-panel">
            <div
              class="card-header bg-white d-flex justify-content-between align-items-center py-2 px-3"
            >
              <span class="tx-md c-text"
                ><i class="bi bi-people me-1 c-blue"></i>今日待跟进客户</span
              >
              <a
                href="/leads/list"
                class="tx-sm c-blue"
                data-testid="crm-today-view-all"
                @click.prevent="go('/leads/list')"
                >查看全部</a
              >
            </div>
            <div class="card-body p-0">
              <table
                class="table table-sm align-middle mb-0"
                data-testid="crm-today-follow-table"
              >
                <thead>
                  <tr>
                    <th>{{ $t('leads.colCustomer') }}</th>
                    <th>{{ $t('leads.colStage') }}</th>
                    <th>{{ $t('leads.colIntent') }}</th>
                    <th>{{ $t('leads.colRisk') }}</th>
                    <th>{{ $t('leads.colPhone') }}</th>
                    <th>{{ $t('leads.colBudget') }}</th>
                    <th>{{ $t('leads.colSource') }}</th>
                    <th>{{ $t('leads.colOwner') }}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in todayRows" :key="row.key">
                    <td>{{ row.name }}</td>
                    <td>{{ $t(row.stageKey) }}</td>
                    <td>{{ row.intent }}</td>
                    <td
                      :class="
                        row.riskKey === 'leads.riskOverdue'
                          ? 'c-danger'
                          : 'c-amber'
                      "
                    >
                      {{ row.riskKey ? $t(row.riskKey) : '' }}
                    </td>
                    <td>{{ row.phone }}</td>
                    <td>{{ row.budget }}</td>
                    <td>{{ row.source }}</td>
                    <td>{{ row.owner }}</td>
                    <td class="text-end">
                      <button
                        class="btn btn-sm btn-outline-primary"
                        type="button"
                        data-testid="crm-today-follow"
                        @click="go('/leads/list')"
                      >
                        {{ $t('leads.followUp') }}
                      </button>
                    </td>
                  </tr>
                  <tr v-if="todayRows.length === 0">
                    <td colspan="9" class="text-center text-muted py-4">
                      🎉 暂无待跟进客户
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div class="row g-3">
        <div class="col-12">
          <div class="card oms-card dash-panel">
            <div class="card-header bg-white py-2 px-3">
              <span class="tx-md c-text"
                ><i class="bi bi-trophy me-1 c-amber"></i>团队排行榜</span
              >
            </div>
            <div class="card-body py-2 px-3">
              <ol class="list-unstyled mb-0" data-testid="crm-ranking">
                <li
                  v-for="(row, index) in ranking"
                  :key="row.ownerId"
                  class="d-flex align-items-center gap-2 py-1 tx-sm"
                >
                  <span class="badge bg-light text-dark">{{ index + 1 }}</span>
                  <span class="fw-600">{{ row.name || '未分配' }}</span>
                  <span class="text-muted"
                    >{{ $t('leads.rankingWon', { count: row.won }) }} ·
                    {{ $t('leads.rankingFollows', { count: row.follows }) }} ·
                    {{ $t('leads.rankingRate', { rate: formatRatio(row.rate) }) }}</span
                  >
                </li>
                <li
                  v-if="ranking.length === 0"
                  class="text-center text-muted py-3"
                >
                  暂无排行数据
                </li>
              </ol>
            </div>
          </div>
        </div>
      </div>
    </template>
    <div
      v-else
      class="alert alert-warning"
      data-testid="crm-dashboard-no-permission"
    >
      <i class="bi bi-shield-lock me-2"></i>{{ $t('leads.noPermission') }}
    </div>

    <Modal
      :cancel-text="$t('common.cancel')"
      :confirm-loading="saving"
      :ok-text="$t('leads.create')"
      :open="createOpen"
      :title="$t('leads.createTitle')"
      :width="720"
      @cancel="createOpen = false"
      @ok="createLead"
    >
      <div class="row g-3">
        <div class="col-md-6">
          <label class="form-label" for="cd-name">{{
            $t('leads.formName')
          }}</label
          ><Input
            id="cd-name"
            v-model:value="createForm.name"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-phone">{{
            $t('leads.formPhone')
          }}</label
          ><Input
            id="cd-phone"
            v-model:value="createForm.phone"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-source">{{
            $t('leads.formSource')
          }}</label
          ><Input
            id="cd-source"
            v-model:value="createForm.source"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-dest">{{
            $t('leads.formDestination')
          }}</label
          ><Input
            id="cd-dest"
            v-model:value="createForm.destination"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-city">{{
            $t('leads.formDepartureCity')
          }}</label
          ><Input
            id="cd-city"
            v-model:value="createForm.departureCity"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-date">{{
            $t('leads.formExpectedDate')
          }}</label
          ><Input
            id="cd-date"
            v-model:value="createForm.expectedDate"
            class="oms-input-rounded"
            placeholder="YYYY-MM-DD"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-min">预算下限</label
          ><InputNumber
            id="cd-min"
            v-model:value="createForm.budgetMin"
            :min="0"
            class="w-100"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-max">预算上限</label
          ><InputNumber
            id="cd-max"
            v-model:value="createForm.budgetMax"
            :min="0"
            class="w-100"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-adult">成人</label
          ><InputNumber
            id="cd-adult"
            v-model:value="createForm.adultCount"
            :min="0"
            class="w-100"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-child">儿童</label
          ><InputNumber
            id="cd-child"
            v-model:value="createForm.childCount"
            :min="0"
            class="w-100"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-intent">意向</label
          ><Select
            id="cd-intent"
            v-model:value="createForm.intentLevel"
            class="w-100"
            >
<SelectOption value="高">高</SelectOption
            ><SelectOption value="中">中</SelectOption
            ><SelectOption value="低">低</SelectOption>
</Select
          >
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-trip">行程</label
          ><Input
            id="cd-trip"
            v-model:value="createForm.tripType"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-wechat">微信</label
          ><Input
            id="cd-wechat"
            v-model:value="createForm.wechat"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="cd-email">邮箱</label
          ><Input
            id="cd-email"
            v-model:value="createForm.email"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-12">
          <label class="form-label" for="cd-remark">备注</label
          ><Input
            id="cd-remark"
            v-model:value="createForm.remark"
            class="oms-input-rounded"
          />
        </div>
      </div>
    </Modal>
  </div>
</template>
<style scoped>
.crm-dashboard .min-w-0 {
  min-width: 0;
}
/* 目标站 CRM 导航：leads.html:733-741（.crm-nav-btn + .crm-btn-p/.crm-btn-o） */
.crm-dashboard .crm-nav {
  border-bottom: 1px solid #e8ecf0;
}
.crm-dashboard .crm-nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 31px;
  padding: 5px 12px;
  border-radius: 7px;
  font-size: 0.75rem;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: all 0.15s;
}
.crm-dashboard .crm-btn-p {
  background: #3b82f6;
  color: #fff;
}
.crm-dashboard .crm-btn-o {
  background: #fff;
  color: #334155;
  border: 1px solid #e8ecf0;
}
.crm-dashboard .crm-btn-o:hover {
  background: #f8fafc;
  color: #2563eb;
}
.crm-dashboard .crm-title {
  font-size: 1.5rem;
  font-weight: 700;
  letter-spacing: -0.5px;
  color: #1e293b;
}
.crm-dashboard .crm-sm {
  font-size: 0.72rem;
  color: #94a3b8;
}
.crm-dashboard .oms-crm-task {
  background: #f8fafc;
}
.crm-dashboard .oms-stat-num {
  font-size: 1.25rem;
  font-weight: 700;
  letter-spacing: -0.02em;
}
</style>
