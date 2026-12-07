<script lang="ts" setup>
import type { Permission, ReportResponse, SupplierReportResponse } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Alert, Button, Card, Checkbox, Input, Spin, Table, Tag } from 'ant-design-vue';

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
const statusEntries = computed(() => (report.value ? orderedStatusEntries(report.value.byStatus) : []));
const statusDrift = computed(() => {
  const current = report.value;
  if (!current) return null;
  const basis = statusCountTotal(current.byStatus);
  if (basis === current.overview.orderCount) return null;
  return { basis, orders: current.overview.orderCount };
});

const supplierColumns = computed(() => [
  { dataIndex: 'supplierName', key: 'supplierName', title: $t('reports.colSupplier') },
  { align: 'right' as const, dataIndex: 'orderCount', key: 'orderCount', title: $t('reports.colOrderCount') },
  { align: 'right' as const, dataIndex: 'payableAmount', key: 'payableAmount', title: $t('reports.colPayable') },
  { align: 'right' as const, dataIndex: 'confirmedAmount', key: 'confirmedAmount', title: $t('reports.colConfirmed') },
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
  lines.push([csvCell($t('reports.csvRange')), csvCell(describeRange(current.from, current.to))].join(','));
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
  <Page :description="$t('reports.description')" :title="$t('shell.menu.reports')">
    <Card>
      <Alert
        v-if="!canRead"
        class="mb-4"
        data-testid="reports-no-permission"
        show-icon
        type="warning"
        :message="$t('reports.noPermission')"
      />
      <template v-else>
        <p class="mb-4 text-sm text-muted-foreground">{{ $t('reports.note') }}</p>

        <div class="mb-4 flex flex-wrap items-center gap-3">
          <Input
            v-model:value="dates.from"
            aria-label="report-from"
            class="w-[160px]"
            type="date"
            @change="load"
          />
          <span class="text-muted-foreground">{{ $t('reports.to') }}</span>
          <Input
            v-model:value="dates.to"
            aria-label="report-to"
            class="w-[160px]"
            type="date"
            @change="load"
          />
          <Checkbox v-model:checked="dates.includeCancelled" @change="load">
            {{ $t('reports.includeCancelled') }}
          </Checkbox>
          <Button
            class="ml-auto"
            :disabled="!report"
            data-testid="reports-export"
            @click="exportCsv"
          >
            {{ $t('reports.export') }}
          </Button>
        </div>

        <Alert
          v-if="errorText"
          class="mb-4"
          data-testid="reports-error"
          show-icon
          type="warning"
          :message="errorText"
        >
          <template #action>
            <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
          </template>
        </Alert>

        <Alert
          v-if="statusDrift"
          class="mb-4"
          data-testid="reports-basis-mismatch"
          show-icon
          type="info"
          :message="$t('reports.basisMismatch', { basis: statusDrift.basis, orders: statusDrift.orders })"
        />

        <Spin :spinning="loading">
          <p v-if="!loading && !report && !errorText" class="py-8 text-center text-muted-foreground">
            {{ $t('reports.noData') }}
          </p>

          <template v-if="report && metrics">
            <div v-for="section in METRIC_SECTIONS" :key="section.titleKey" class="mb-6">
              <div class="mb-2 font-medium">{{ $t(section.titleKey) }}</div>
              <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
                <div
                  v-for="row in metricRows.filter((item) => section.keys.includes(item.key))"
                  :key="row.key"
                  class="rounded border border-border bg-muted/40 p-4"
                  :data-testid="`report-metric-${row.key}`"
                >
                  <div class="font-mono text-xl font-semibold">{{ metricText(row.key, row.value) }}</div>
                  <div class="mt-1 text-sm text-muted-foreground">{{ $t(METRIC_LABEL_KEYS[row.key]) }}</div>
                </div>
              </div>
              <p
                v-if="section.keys.includes('avgTicket')"
                class="mt-2 text-xs text-muted-foreground"
                data-testid="reports-avg-ticket-note"
              >
                {{ $t('reports.avgTicketUnavailable') }}
              </p>
            </div>

            <div class="mb-6 flex flex-wrap items-center gap-2">
              <span class="text-sm text-muted-foreground">{{ $t('reports.statusTitle') }}</span>
              <Tag v-for="entry in statusEntries" :key="entry.status">
                {{ STATUS_LABEL_KEYS[entry.status] ? $t(STATUS_LABEL_KEYS[entry.status] as string) : entry.status }}
                · {{ entry.count }}
              </Tag>
              <span v-if="statusEntries.length === 0" class="text-sm text-muted-foreground">
                {{ $t('reports.noData') }}
              </span>
            </div>
          </template>

          <div class="mb-1 font-medium">{{ $t('reports.supplierTitle') }}</div>
          <Table
            :columns="supplierColumns"
            :data-source="suppliers"
            :locale="{ emptyText: $t('reports.emptySuppliers') }"
            :pagination="false"
            row-key="supplierId"
            size="small"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'payableAmount' || column.key === 'confirmedAmount'">
                {{ formatMoney((record as unknown as Record<string, number>)[String(column.key)]) }}
              </template>
            </template>
          </Table>
        </Spin>
      </template>
    </Card>
  </Page>
</template>
