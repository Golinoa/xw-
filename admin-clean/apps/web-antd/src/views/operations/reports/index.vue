<script lang="ts" setup>
import type { Permission, ReportResponse, SupplierReportResponse } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Checkbox, Input } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  computeReportMetrics,
  csvCell,
  describeRange,
  orderedStatusEntries,
  REPORT_RATIO_KEYS,
  reportMetricRows,
  type ReportMetricKey,
  type ReportMetrics,
  statusCountTotal,
} from './report-display';

/**
 * 经营分析（REPLICATION_SPEC §4 口径）。
 *
 * 所有指标都由 report-display 的 computeReportMetrics 一次算清，页面与 CSV 共用同一份：
 * - 利润 = 应收 − 应付；毛利率 = 利润 ÷ 应收；
 * - 收款进度 = 已确认收款 ÷ 应收；付款进度 = 已确认付款 ÷ 应付；净现金流 = 已收 − 已付；
 * - 待收 = 应收 − 已收 − 审批中，待付同理；审批中的金额绝不并入「已收 / 已付」；
 * - 客单价 = 应收 ÷ 人数，而**报表端点没有人数汇总字段**（reportResponseSchema 只有
 *   orderCount / receivableTotal / payableTotal / profit + 四个资金数字），
 *   所以客单价显示「—」并标注契约缺口，不用订单条数去猜人数。
 * 分母为 0 一律「—」，不是 0%：一分钱没收和根本没有应收是两件事。
 */
defineOptions({ name: 'OpsReports' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const report = ref<null | ReportResponse>(null);
const suppliers = ref<SupplierReportResponse['items']>([]);

/** 默认本月 1 日到今天：报表按订单创建日期统计，跨月看要手动改。 */
function defaultDates() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    from: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`,
    to: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
  };
}

const dates = reactive({ ...defaultDates(), includeCancelled: false });

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));

const STATUS_LABEL_KEYS: Record<string, string> = {
  active: 'reports.statusActive',
  booking: 'reports.statusBooking',
  cancelled: 'reports.statusCancelled',
  completed: 'reports.statusCompleted',
};

const METRIC_LABEL_KEYS: Record<ReportMetricKey, string> = {
  avgTicket: 'reports.metricAvgTicket',
  collectionRate: 'reports.metricCollectionRate',
  confirmedIn: 'reports.metricConfirmedIn',
  confirmedOut: 'reports.metricConfirmedOut',
  grossMargin: 'reports.metricGrossMargin',
  netCashFlow: 'reports.metricNetCashFlow',
  orderCount: 'reports.metricOrderCount',
  payableOutstanding: 'reports.metricPayableOutstanding',
  payableTotal: 'reports.metricPayableTotal',
  paymentRate: 'reports.metricPaymentRate',
  pendingIn: 'reports.metricPendingIn',
  pendingOut: 'reports.metricPendingOut',
  profit: 'reports.metricProfit',
  receivableOutstanding: 'reports.metricReceivableOutstanding',
  receivableTotal: 'reports.metricReceivableTotal',
};

/** 三段分组：经营概览 / 资金 / 在途与待收待付（顺序即页面顺序）。 */
const METRIC_SECTIONS: { keys: ReportMetricKey[]; titleKey: string }[] = [
  {
    keys: ['orderCount', 'receivableTotal', 'payableTotal', 'profit', 'grossMargin', 'avgTicket'],
    titleKey: 'reports.metricSectionOverview',
  },
  {
    keys: ['confirmedIn', 'collectionRate', 'confirmedOut', 'paymentRate', 'netCashFlow'],
    titleKey: 'reports.metricSectionFinance',
  },
  {
    keys: ['pendingIn', 'pendingOut', 'receivableOutstanding', 'payableOutstanding'],
    titleKey: 'reports.metricSectionOutstanding',
  },
];

const metrics = computed<null | ReportMetrics>(() => {
  const current = report.value;
  if (!current) return null;
  return computeReportMetrics({
    confirmedIn: current.finance.confirmedIn,
    confirmedOut: current.finance.confirmedOut,
    // 人数汇总字段在报表契约里不存在 ⇒ 客单价只能是 null，页面显示「—」并说明缺口。
    includeCancelled: current.includeCancelled,
    orderCount: current.overview.orderCount,
    payableTotal: current.overview.payableTotal,
    pendingIn: current.finance.pendingIn,
    pendingOut: current.finance.pendingOut,
    personCount: null,
    profit: current.overview.profit,
    receivableTotal: current.overview.receivableTotal,
  });
});

const metricRows = computed(() => (metrics.value ? reportMetricRows(metrics.value) : []));
const statusEntries = computed(() =>
  report.value ? orderedStatusEntries(report.value.byStatus) : [],
);
const statusDrift = computed(() => {
  const current = report.value;
  if (!current) return null;
  const basis = statusCountTotal(current.byStatus);
  if (basis === current.overview.orderCount) return null;
  return { basis, orders: current.overview.orderCount };
});

const supplierColumns = computed(() => [
  { dataIndex: 'supplierName', key: 'supplierName', title: $t('reports.colSupplier') },
  {
    align: 'right' as const,
    dataIndex: 'orderCount',
    key: 'orderCount',
    title: $t('reports.colOrderCount'),
  },
  {
    align: 'right' as const,
    dataIndex: 'payableAmount',
    key: 'payableAmount',
    title: $t('reports.colPayable'),
  },
  {
    align: 'right' as const,
    dataIndex: 'confirmedAmount',
    key: 'confirmedAmount',
    title: $t('reports.colConfirmed'),
  },
]);

function metricText(key: ReportMetricKey, value: null | number): string {
  if (value === null || value === undefined) return '—';
  if (REPORT_RATIO_KEYS.has(key)) return formatRatio(value);
  if (key === 'orderCount') return String(value);
  return formatMoney(value);
}

async function load() {
  if (!canRead.value) {
    report.value = null;
    suppliers.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  errorText.value = '';
  const query = { from: dates.from, includeCancelled: dates.includeCancelled, to: dates.to };
  try {
    const [overview, bySupplier] = await Promise.all([
      authStore.api.call('getTenantReport', { body: query }),
      authStore.api.call('getSupplierReport', { body: query }),
    ]);
    report.value = overview;
    suppliers.value = bySupplier.items;
  } catch (error) {
    report.value = null;
    suppliers.value = [];
    errorText.value = error instanceof ApiClientError ? error.message : $t('reports.loadFailed');
  } finally {
    loading.value = false;
  }
}

/**
 * 导出与页面同源的指标：数值不格式化（CSV 里保留原值，方便再计算），
 * 比率转成百分比字符串，另外附上统计基准与供应商明细。
 */
function exportCsv() {
  const current = report.value;
  const currentMetrics = metrics.value;
  if (!current || !currentMetrics) return;
  const lines: string[] = [];
  lines.push([csvCell($t('reports.csvMetric')), csvCell($t('reports.csvValue'))].join(','));
  lines.push(
    [
      csvCell($t('reports.csvBasis')),
      csvCell(
        $t('reports.csvBasisValue', {
          scope: current.includeCancelled
            ? $t('reports.includeCancelledYes')
            : $t('reports.includeCancelledNo'),
        }),
      ),
    ].join(','),
  );
  lines.push([csvCell($t('reports.csvFrom')), csvCell(current.from)].join(','));
  lines.push([csvCell($t('reports.csvTo')), csvCell(current.to)].join(','));
  lines.push(
    [csvCell($t('reports.csvRange')), csvCell(describeRange(current.from, current.to))].join(','),
  );
  for (const row of reportMetricRows(currentMetrics)) {
    const label = $t(METRIC_LABEL_KEYS[row.key]);
    const value =
      row.value === null
        ? ''
        : REPORT_RATIO_KEYS.has(row.key)
          ? formatRatio(row.value)
          : String(row.value);
    lines.push([csvCell(label), csvCell(value)].join(','));
  }
  lines.push('');
  lines.push(
    [
      csvCell($t('reports.colSupplier')),
      csvCell($t('reports.colOrderCount')),
      csvCell($t('reports.colPayable')),
      csvCell($t('reports.colConfirmed')),
    ].join(','),
  );
  for (const item of suppliers.value) {
    lines.push(
      [
        csvCell(item.supplierName),
        csvCell(item.orderCount),
        csvCell(item.payableAmount),
        csvCell(item.confirmedAmount),
      ].join(','),
    );
  }
  // BOM + CRLF：Excel 直接双击打开中文才不乱码，换行才不会被某些版本吞掉。
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${$t('reports.fileName')}_${current.from}_${current.to}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

onMounted(load);
</script>

<template>
  <div class="target-page reports-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-graph-up"></i></span>
      <div>
        <h5>{{ $t('shell.menu.reports') }}</h5>
        <p>{{ $t('reports.description') }}</p>
      </div>
    </div>

    <div class="card oms-card">
      <div class="card-body">
        <div
          v-if="!canRead"
          class="alert alert-warning"
          role="alert"
          data-testid="reports-no-permission"
        >
          {{ $t('reports.noPermission') }}
        </div>
        <template v-else>
          <p class="mb-3 text-muted small">{{ $t('reports.note') }}</p>

          <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
            <Input
              v-model:value="dates.from"
              aria-label="report-from"
              class="w-44"
              type="date"
              @change="load"
            />
            <span class="text-muted small">{{ $t('reports.to') }}</span>
            <Input
              v-model:value="dates.to"
              aria-label="report-to"
              class="w-44"
              type="date"
              @change="load"
            />
            <label class="form-check mb-0">
              <Checkbox v-model:checked="dates.includeCancelled" class="me-1" @change="load" />
              {{ $t('reports.includeCancelled') }}
            </label>
            <button
              type="button"
              class="btn btn-sm btn-primary ms-auto"
              :disabled="!report"
              data-testid="reports-export"
              @click="exportCsv"
            >
              {{ $t('reports.export') }}
            </button>
          </div>

          <div
            v-if="errorText"
            class="alert alert-warning d-flex justify-content-between align-items-center"
            role="alert"
            data-testid="reports-error"
          >
            <span>{{ errorText }}</span>
            <button type="button" class="btn btn-sm btn-outline-secondary" @click="load">
              {{ $t('common.reload') }}
            </button>
          </div>
          <div
            v-if="statusDrift"
            class="alert alert-info"
            role="alert"
            data-testid="reports-basis-mismatch"
          >
            {{
              $t('reports.basisMismatch', { basis: statusDrift.basis, orders: statusDrift.orders })
            }}
          </div>

          <div v-if="loading" class="text-center text-muted py-5">{{ $t('common.loading') }}</div>
          <p v-else-if="!report" class="text-center text-muted py-5">{{ $t('reports.noData') }}</p>

          <template v-if="report && metrics">
            <div v-for="section in METRIC_SECTIONS" :key="section.titleKey" class="mb-4">
              <h3 class="h6 fw-semibold mb-2">{{ $t(section.titleKey) }}</h3>
              <div class="row g-3">
                <div
                  v-for="row in metricRows.filter((item) => section.keys.includes(item.key))"
                  :key="row.key"
                  class="col-6 col-md-4 col-xl-2"
                  :data-testid="'report-metric-' + row.key"
                >
                  <div class="card oms-card h-100">
                    <div class="card-body">
                      <div class="fs-5 fw-semibold">{{ metricText(row.key, row.value) }}</div>
                      <div class="text-muted small mt-1">{{ $t(METRIC_LABEL_KEYS[row.key]) }}</div>
                    </div>
                  </div>
                </div>
              </div>
              <p
                v-if="section.keys.includes('avgTicket')"
                class="text-muted small mt-2 mb-0"
                data-testid="reports-avg-ticket-note"
              >
                {{ $t('reports.avgTicketUnavailable') }}
              </p>
            </div>

            <div class="d-flex flex-wrap align-items-center gap-2 mb-4">
              <span class="text-muted small">{{ $t('reports.statusTitle') }}</span>
              <span
                v-for="entry in statusEntries"
                :key="entry.status"
                class="badge bg-light text-dark border"
              >
                {{
                  STATUS_LABEL_KEYS[entry.status]
                    ? $t(STATUS_LABEL_KEYS[entry.status] as string)
                    : entry.status
                }}
                · {{ entry.count }}
              </span>
              <span v-if="statusEntries.length === 0" class="text-muted small">{{
                $t('reports.noData')
              }}</span>
            </div>
          </template>

          <h3 class="h6 fw-semibold mb-2">{{ $t('reports.supplierTitle') }}</h3>
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table">
              <thead>
                <tr>
                  <th v-for="column in supplierColumns" :key="column.key">{{ column.title }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in suppliers" :key="item.supplierId">
                  <td>{{ item.supplierName }}</td>
                  <td class="text-end">{{ item.orderCount }}</td>
                  <td class="text-end">{{ formatMoney(item.payableAmount) }}</td>
                  <td class="text-end">{{ formatMoney(item.confirmedAmount) }}</td>
                </tr>
                <tr v-if="suppliers.length === 0">
                  <td :colspan="supplierColumns.length" class="text-center text-muted">
                    {{ $t('reports.emptySuppliers') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
