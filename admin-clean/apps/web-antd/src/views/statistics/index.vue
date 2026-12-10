<script lang="ts" setup>
import type { Permission, ReportResponse } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Checkbox, DatePicker, message } from 'ant-design-vue';
import dayjs, { type Dayjs } from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  averageProfit,
  csvRows,
  csvText,
  defaultReportRange,
  isEmptyReport,
  isValidReportRange,
  profitRatio,
  statusRows,
} from './statistics-display';

defineOptions({ name: 'Statistics' });

const authStore = useAuthStore();

const initial = defaultReportRange(dayjs().format('YYYY-MM-DD'));
const filters = reactive({
  from: initial.from,
  to: initial.to,
  includeCancelled: false,
});
const range = ref<[Dayjs, Dayjs]>([dayjs(initial.from), dayjs(initial.to)]);

const report = ref<null | ReportResponse>(null);
const loading = ref(true);
const loadFailed = ref('');
const rangeError = ref('');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
/** 报表需要公司上下文；成员身份本身（能看到本页）即足够，服务端按 RLS 限制数据范围。 */
const canRead = computed(
  () =>
    permissions.value.includes(PERMISSIONS.ORDER_READ) && Boolean(authStore.currentOrganization),
);

const statusRowsComputed = computed(() => (report.value ? statusRows(report.value) : []));
const empty = computed(() => (report.value ? isEmptyReport(report.value) : false));

const statusColumns = [
  { dataIndex: 'key', key: 'key', title: $t('basic-system.statistics.colStatus') },
  {
    align: 'right' as const,
    dataIndex: 'count',
    key: 'count',
    title: $t('basic-system.statistics.colCount'),
    width: 110,
  },
  {
    align: 'right' as const,
    dataIndex: 'share',
    key: 'share',
    title: $t('basic-system.statistics.colShare'),
    width: 110,
  },
];

function statusLabel(status: string): string {
  switch (status) {
    case 'active': {
      return $t('basic-system.statistics.statusActive');
    }
    case 'booking': {
      return $t('basic-system.statistics.statusBooking');
    }
    case 'cancelled': {
      return $t('basic-system.statistics.statusCancelled');
    }
    case 'completed': {
      return $t('basic-system.statistics.statusCompleted');
    }
    default: {
      return $t('basic-system.statistics.unknownStatus', { status });
    }
  }
}

async function load() {
  if (!canRead.value) {
    report.value = null;
    loading.value = false;
    return;
  }
  if (!isValidReportRange(filters.from, filters.to)) {
    rangeError.value = $t('basic-system.statistics.invalidRange');
    loading.value = false;
    return;
  }
  rangeError.value = '';
  loading.value = true;
  loadFailed.value = '';
  try {
    report.value = await authStore.api.call('getTenantReport', {
      body: {
        from: filters.from,
        to: filters.to,
        includeCancelled: filters.includeCancelled,
      },
    });
  } catch (error) {
    report.value = null;
    loadFailed.value =
      error instanceof ApiClientError ? error.message : $t('basic-system.statistics.loadFailed');
  } finally {
    loading.value = false;
  }
}

function onRangeChange(value: unknown) {
  const pair = value as [Dayjs, Dayjs] | null;
  if (!pair?.[0] || !pair[1]) return;
  filters.from = pair[0].format('YYYY-MM-DD');
  filters.to = pair[1].format('YYYY-MM-DD');
  void load();
}

function exportCsv() {
  const current = report.value;
  if (!current) return;
  const body = csvText(
    csvRows(current, {
      money: (value) => (value === null ? '—' : formatMoney(value)),
      ratio: (value) => (value === null ? '—' : formatRatio(value)),
    }),
  );
  // 带 BOM，Excel 才会按 UTF-8 解析中文。
  const blob = new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `tenant-report-${current.from}-${current.to}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
  message.success($t('basic-system.statistics.csvTitle'));
}

onMounted(load);
</script>

<template>
  <div class="target-page statistics-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-bar-chart-line"></i></span>
      <div>
        <h5>{{ $t('shell.menu.statistics') }}</h5>
        <p>{{ $t('basic-system.statistics.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" role="alert">
      {{ $t('basic-system.statistics.forbidden') }}
    </div>

    <div v-else class="card oms-card">
      <div class="card-body">
        <p class="mb-2 text-muted small">{{ $t('basic-system.statistics.note') }}</p>
        <p class="mb-3 text-muted small">{{ $t('basic-system.statistics.dateBasis') }}</p>

        <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
          <DatePicker.RangePicker
            :allow-clear="false"
            :value="range"
            @change="onRangeChange"
            @update:value="(value: unknown) => (range = value as [Dayjs, Dayjs])"
          />
          <label class="form-check mb-0">
            <Checkbox v-model:checked="filters.includeCancelled" class="me-1" @change="load" />
            {{ $t('basic-system.statistics.includeCancelled') }}
          </label>
          <button
            type="button"
            class="btn btn-sm btn-primary ms-auto"
            :disabled="!report"
            @click="exportCsv"
          >
            {{ $t('common.export') }}
          </button>
        </div>

        <p v-if="rangeError" class="text-danger small mb-3" role="alert">{{ rangeError }}</p>
        <p v-if="loadFailed" class="text-danger small mb-3" role="alert">{{ loadFailed }}</p>

        <div v-if="loading" class="text-center text-muted py-5">{{ $t('common.loading') }}</div>
        <div v-else-if="empty" class="text-center text-muted py-5">
          {{ $t('basic-system.statistics.empty') }}
        </div>

        <template v-else-if="report">
          <div class="row g-3 mb-4">
            <div class="col-6 col-md-4 col-xl-2">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricOrders') }}
                  </div>
                  <div class="fs-4 fw-semibold mt-1">{{ report.overview.orderCount }}</div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-4 col-xl-2">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricReceivable') }}
                  </div>
                  <div class="fs-4 fw-semibold mt-1">
                    {{ formatMoney(report.overview.receivableTotal) }}
                  </div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-4 col-xl-2">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricPayable') }}
                  </div>
                  <div class="fs-4 fw-semibold mt-1">
                    {{ formatMoney(report.overview.payableTotal) }}
                  </div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-4 col-xl-2">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricProfit') }}
                  </div>
                  <div class="fs-4 fw-semibold mt-1">{{ formatMoney(report.overview.profit) }}</div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-4 col-xl-2">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricProfitRatio') }}
                  </div>
                  <div class="fs-4 fw-semibold mt-1">
                    {{
                      profitRatio(report.overview.receivableTotal, report.overview.profit) === null
                        ? $t('basic-system.statistics.ratioUnavailable')
                        : formatRatio(
                            profitRatio(report.overview.receivableTotal, report.overview.profit),
                          )
                    }}
                  </div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-4 col-xl-2">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricAvgProfit') }}
                  </div>
                  <div class="fs-4 fw-semibold mt-1">
                    {{
                      formatMoney(averageProfit(report.overview.profit, report.overview.orderCount))
                    }}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <h3 class="h6 fw-semibold mb-3">{{ $t('basic-system.statistics.financeTitle') }}</h3>
          <div class="row g-3 mb-4">
            <div class="col-6 col-md-3">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricConfirmedIn') }}
                  </div>
                  <div class="fs-5 mt-1">{{ formatMoney(report.finance.confirmedIn) }}</div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-3">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricPendingIn') }}
                  </div>
                  <div class="fs-5 mt-1">{{ formatMoney(report.finance.pendingIn) }}</div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-3">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricConfirmedOut') }}
                  </div>
                  <div class="fs-5 mt-1">{{ formatMoney(report.finance.confirmedOut) }}</div>
                </div>
              </div>
            </div>
            <div class="col-6 col-md-3">
              <div class="card oms-card h-100">
                <div class="card-body">
                  <div class="text-muted small">
                    {{ $t('basic-system.statistics.metricPendingOut') }}
                  </div>
                  <div class="fs-5 mt-1">{{ formatMoney(report.finance.pendingOut) }}</div>
                </div>
              </div>
            </div>
          </div>

          <h3 class="h6 fw-semibold mb-3">{{ $t('basic-system.statistics.statusTitle') }}</h3>
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table">
              <thead>
                <tr>
                  <th v-for="column in statusColumns" :key="column.key">{{ column.title }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in statusRowsComputed" :key="row.key">
                  <td>{{ statusLabel(row.key) }}</td>
                  <td class="text-end">{{ row.count }}</td>
                  <td class="text-end">{{ row.share === null ? '—' : formatRatio(row.share) }}</td>
                </tr>
                <tr v-if="statusRowsComputed.length === 0">
                  <td :colspan="statusColumns.length" class="text-center text-muted">
                    {{ $t('basic-system.statistics.empty') }}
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
