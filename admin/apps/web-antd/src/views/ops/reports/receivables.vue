<script lang="ts" setup>
import type { TableColumnsType } from 'ant-design-vue';
import type { Dayjs } from 'dayjs';

import type {
  OpsReportGroupBy,
  ReceivableReportQuery,
  ReceivableReportResult,
  ReportErrorView,
} from '#/api/ops/reports';

import { computed, onMounted, reactive, ref, shallowRef } from 'vue';

import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Input,
  Select,
  Table,
} from 'ant-design-vue';

import {
  formatDateTime,
  formatMoney,
  RECEIVABLE_STATUS_OPTIONS,
} from '#/api/ops/billing';
import { describeReportError, fetchReceivableReport } from '#/api/ops/reports';
import { OPS_PERMISSION } from '#/constants/permissions';
import { useOpsPermission } from '#/views/ops/_shared/use-ops-permission';
import DevDataNotice from '#/views/ops/billing/components/dev-data-notice.vue';

defineOptions({ name: 'ReportsReceivables' });

const { hasPermission } = useOpsPermission();
const canRead = computed(() => hasPermission(OPS_PERMISSION.RECEIVABLE_READ));

const GROUP_BY_OPTIONS: Array<{ label: string; value: OpsReportGroupBy }> = [
  { label: '按客户', value: 'customer' },
  { label: '按合同', value: 'contract' },
  { label: '按到期月份', value: 'dueMonth' },
];

const STATUS_OPTIONS: Array<{ label: string; value: string }> =
  RECEIVABLE_STATUS_OPTIONS.map((item) => ({ ...item }));

const filters = reactive({
  contractId: '',
  customerId: '',
  dueFrom: undefined as Dayjs | undefined,
  dueTo: undefined as Dayjs | undefined,
  groupBy: 'customer' as OpsReportGroupBy,
  status: [] as string[],
});

const rows = ref<ReceivableReportResult['rows']>([]);
const totals = ref<null | ReceivableReportResult['totals']>(null);
const statisticsAt = ref<string>('');
const loading = ref(false);
const loadError = shallowRef<null | ReportErrorView>(null);

const columns: TableColumnsType = [
  { dataIndex: 'label', key: 'label', title: '分组', width: 220 },
  {
    dataIndex: 'count',
    key: 'count',
    title: '笔数',
    width: 90,
    align: 'right',
  },
  {
    dataIndex: 'totalAmount',
    key: 'totalAmount',
    title: '应收合计',
    width: 150,
    align: 'right',
  },
  {
    dataIndex: 'settledAmount',
    key: 'settledAmount',
    title: '已收金额',
    width: 150,
    align: 'right',
  },
  {
    dataIndex: 'outstandingAmount',
    key: 'outstandingAmount',
    title: '未收金额',
    width: 150,
    align: 'right',
  },
  {
    dataIndex: 'overdueAmount',
    key: 'overdueAmount',
    title: '逾期金额',
    width: 150,
    align: 'right',
  },
];

function buildQuery(): ReceivableReportQuery {
  return {
    contractId: filters.contractId.trim() || undefined,
    customerId: filters.customerId.trim() || undefined,
    dueFrom: filters.dueFrom?.format('YYYY-MM-DD'),
    dueTo: filters.dueTo?.format('YYYY-MM-DD'),
    groupBy: filters.groupBy,
    status: filters.status.length > 0 ? filters.status : undefined,
  };
}

async function load(): Promise<void> {
  if (!canRead.value) {
    return;
  }
  loading.value = true;
  loadError.value = null;
  try {
    const result = await fetchReceivableReport(buildQuery());
    rows.value = result.rows;
    totals.value = result.totals;
    statisticsAt.value = result.statisticsAt;
  } catch (error: unknown) {
    rows.value = [];
    totals.value = null;
    statisticsAt.value = '';
    loadError.value = describeReportError(error);
  } finally {
    loading.value = false;
  }
}

function onSearch(): void {
  void load();
}

function onReset(): void {
  filters.contractId = '';
  filters.customerId = '';
  filters.dueFrom = undefined;
  filters.dueTo = undefined;
  filters.groupBy = 'customer';
  filters.status = [];
  void load();
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="p-5">
    <DevDataNotice />

    <Alert
      v-if="!canRead"
      data-testid="reports-receivables-permission-denied"
      description="当前账号缺少 receivable.read 动作码，按最小可见原则本页不展示任何应收统计数据。如需开通请联系运营管理员。"
      message="无查看应收报表权限"
      show-icon
      type="error"
    />

    <template v-else>
      <Card class="mb-3">
        <div class="flex flex-wrap items-end gap-3">
          <div>
            <div class="mb-1 text-xs text-muted-foreground">客户 ID</div>
            <Input
              v-model:value="filters.customerId"
              allow-clear
              placeholder="按客户 ID 精确筛选"
              style="width: 200px"
            />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">合同 ID</div>
            <Input
              v-model:value="filters.contractId"
              allow-clear
              placeholder="按合同 ID 精确筛选"
              style="width: 200px"
            />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">应收状态</div>
            <Select
              v-model:value="filters.status"
              :options="STATUS_OPTIONS"
              allow-clear
              mode="multiple"
              placeholder="全部状态"
              style="width: 220px"
            />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">到期日 起</div>
            <DatePicker v-model:value="filters.dueFrom" />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">到期日 止</div>
            <DatePicker v-model:value="filters.dueTo" />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">分组方式</div>
            <Select
              v-model:value="filters.groupBy"
              :options="GROUP_BY_OPTIONS"
              style="width: 150px"
            />
          </div>
          <Button type="primary" @click="onSearch">查询</Button>
          <Button @click="onReset">重置</Button>
        </div>
      </Card>

      <Card>
        <Alert
          v-if="loadError"
          class="mb-3"
          data-testid="reports-receivables-error"
          :message="loadError.title"
          show-icon
          type="error"
        >
          <template #description>
            <div class="space-y-1">
              <p>{{ loadError.description }}</p>
              <p v-if="loadError.requestId" class="text-xs">
                请求 ID：<span class="font-mono">{{
                  loadError.requestId
                }}</span>
              </p>
              <Button v-if="loadError.canRetry" size="small" @click="load">
                重试
              </Button>
            </div>
          </template>
        </Alert>

        <div v-if="statisticsAt" class="mb-2 text-xs text-muted-foreground">
          统计时间：{{ formatDateTime(statisticsAt) }}
        </div>

        <Table
          :columns="columns"
          :data-source="rows"
          :loading="loading"
          :pagination="false"
          :row-key="(row: ReceivableReportResult['rows'][number]) => row.key"
          :scroll="{ x: 1000 }"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'label'">
              <span class="font-medium">{{ record.label }}</span>
            </template>
            <template v-else-if="column.key === 'count'">
              {{ record.count }}
            </template>
            <template v-else-if="column.key === 'totalAmount'">
              {{ formatMoney(record.totalAmount, 'CNY') }}
            </template>
            <template v-else-if="column.key === 'settledAmount'">
              {{ formatMoney(record.settledAmount, 'CNY') }}
            </template>
            <template v-else-if="column.key === 'outstandingAmount'">
              {{ formatMoney(record.outstandingAmount, 'CNY') }}
            </template>
            <template v-else-if="column.key === 'overdueAmount'">
              <span :class="record.overdueAmount > 0 ? 'text-red-500' : ''">
                {{ formatMoney(record.overdueAmount, 'CNY') }}
              </span>
            </template>
          </template>
          <template #emptyText>
            <Empty description="暂无符合条件的应收数据" />
          </template>
        </Table>

        <div
          v-if="totals"
          class="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 border-t pt-3 text-sm"
          data-testid="reports-receivables-totals"
        >
          <span
            >合计笔数：<span class="font-medium">{{ totals.count }}</span></span
          >
          <span
            >应收合计：<span class="font-medium">{{
              formatMoney(totals.totalAmount, 'CNY')
            }}</span></span
          >
          <span
            >已收：<span class="font-medium">{{
              formatMoney(totals.settledAmount, 'CNY')
            }}</span></span
          >
          <span
            >未收：<span class="font-medium">{{
              formatMoney(totals.outstandingAmount, 'CNY')
            }}</span></span
          >
          <span
            >逾期：<span class="font-medium text-red-500">{{
              formatMoney(totals.overdueAmount, 'CNY')
            }}</span></span
          >
        </div>
      </Card>
    </template>
  </div>
</template>
