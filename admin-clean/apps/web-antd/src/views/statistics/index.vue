<script lang="ts" setup>
import type { Permission, ReportResponse } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  DatePicker,
  message,
  Spin,
  Table,
} from 'ant-design-vue';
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
  () => permissions.value.includes(PERMISSIONS.ORDER_READ) && Boolean(authStore.currentOrganization),
);

const statusRowsComputed = computed(() => (report.value ? statusRows(report.value) : []));
const empty = computed(() => (report.value ? isEmptyReport(report.value) : false));

const statusColumns = [
  { dataIndex: 'key', key: 'key', title: $t('basic-system.statistics.colStatus') },
  { align: 'right' as const, dataIndex: 'count', key: 'count', title: $t('basic-system.statistics.colCount'), width: 110 },
  { align: 'right' as const, dataIndex: 'share', key: 'share', title: $t('basic-system.statistics.colShare'), width: 110 },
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
      error instanceof ApiClientError
        ? error.message
        : $t('basic-system.statistics.loadFailed');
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
  <Page :description="$t('basic-system.statistics.description')" :title="$t('shell.menu.statistics')">
    <Alert v-if="!canRead" :message="$t('basic-system.statistics.forbidden')" show-icon type="warning" />

    <Card v-else>
      <p class="mb-2 text-sm text-muted-foreground">{{ $t('basic-system.statistics.note') }}</p>
      <p class="mb-4 text-sm text-muted-foreground">{{ $t('basic-system.statistics.dateBasis') }}</p>

      <div class="mb-4 flex flex-wrap items-center gap-3">
        <DatePicker.RangePicker
          :allow-clear="false"
          :value="range"
          @change="onRangeChange"
          @update:value="(value: unknown) => (range = value as [Dayjs, Dayjs])"
        />
        <Checkbox v-model:checked="filters.includeCancelled" @change="load">
          {{ $t('basic-system.statistics.includeCancelled') }}
        </Checkbox>
        <Button :disabled="!report" class="ml-auto" @click="exportCsv">
          {{ $t('common.export') }}
        </Button>
      </div>

      <p v-if="rangeError" class="mb-4 text-sm text-red-600" role="alert">{{ rangeError }}</p>
      <p v-if="loadFailed" class="mb-4 text-sm text-red-600" role="alert">{{ loadFailed }}</p>

      <Spin :spinning="loading">
        <div v-if="empty" class="py-12 text-center text-muted-foreground">
          {{ $t('basic-system.statistics.empty') }}
        </div>

        <template v-else-if="report">
          <div class="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricOrders') }}</div>
              <div class="mt-1 text-2xl font-semibold">{{ report.overview.orderCount }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricReceivable') }}</div>
              <div class="mt-1 text-2xl font-semibold">{{ formatMoney(report.overview.receivableTotal) }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricPayable') }}</div>
              <div class="mt-1 text-2xl font-semibold">{{ formatMoney(report.overview.payableTotal) }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricProfit') }}</div>
              <div class="mt-1 text-2xl font-semibold">{{ formatMoney(report.overview.profit) }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricProfitRatio') }}</div>
              <div class="mt-1 text-2xl font-semibold">
                {{
                  profitRatio(report.overview.receivableTotal, report.overview.profit) === null
                    ? $t('basic-system.statistics.ratioUnavailable')
                    : formatRatio(profitRatio(report.overview.receivableTotal, report.overview.profit))
                }}
              </div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricAvgProfit') }}</div>
              <div class="mt-1 text-2xl font-semibold">
                {{ formatMoney(averageProfit(report.overview.profit, report.overview.orderCount)) }}
              </div>
            </Card>
          </div>

          <h3 class="mb-3 text-base font-medium">{{ $t('basic-system.statistics.financeTitle') }}</h3>
          <div class="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricConfirmedIn') }}</div>
              <div class="mt-1 text-lg">{{ formatMoney(report.finance.confirmedIn) }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricPendingIn') }}</div>
              <div class="mt-1 text-lg">{{ formatMoney(report.finance.pendingIn) }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricConfirmedOut') }}</div>
              <div class="mt-1 text-lg">{{ formatMoney(report.finance.confirmedOut) }}</div>
            </Card>
            <Card size="small">
              <div class="text-sm text-muted-foreground">{{ $t('basic-system.statistics.metricPendingOut') }}</div>
              <div class="mt-1 text-lg">{{ formatMoney(report.finance.pendingOut) }}</div>
            </Card>
          </div>

          <h3 class="mb-3 text-base font-medium">{{ $t('basic-system.statistics.statusTitle') }}</h3>
          <Table
            :columns="statusColumns"
            :data-source="statusRowsComputed"
            :pagination="false"
            row-key="key"
            size="small"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'key'">{{ statusLabel((record as { key: string }).key) }}</template>
              <template v-else-if="column.key === 'share'">
                {{
                  (record as { share: null | number }).share === null
                    ? '—'
                    : formatRatio((record as { share: null | number }).share)
                }}
              </template>
            </template>
          </Table>
        </template>
      </Spin>
    </Card>
  </Page>
</template>
