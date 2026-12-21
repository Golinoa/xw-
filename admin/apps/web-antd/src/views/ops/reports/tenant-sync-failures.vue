<script lang="ts" setup>
import type { TableColumnsType } from 'ant-design-vue';
import type { Dayjs } from 'dayjs';

import type {
  ReportErrorView,
  TenantSyncFailureReportQuery,
  TenantSyncFailureReportRow,
} from '#/api/ops/reports';

import { computed, onMounted, reactive, ref, shallowRef } from 'vue';

import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Select,
  Table,
  Tag,
} from 'ant-design-vue';

import {
  describeReportError,
  fetchTenantSyncFailureReport,
} from '#/api/ops/reports';
import {
  COMMAND_TYPE_OPTIONS,
  commandTypeLabel,
  errorCategoryView,
  formatDateTime,
} from '#/api/ops/tenant';
import { OPS_PERMISSION } from '#/constants/permissions';
import { useOpsPermission } from '#/views/ops/_shared/use-ops-permission';
import DevDataNotice from '#/views/ops/billing/components/dev-data-notice.vue';

defineOptions({ name: 'ReportsTenantSyncFailures' });

const { hasPermission } = useOpsPermission();
const canRead = computed(() => hasPermission(OPS_PERMISSION.TENANT_READ));

const COMMAND_OPTIONS: Array<{ label: string; value: string }> =
  COMMAND_TYPE_OPTIONS.map((item) => ({ ...item }));

const filters = reactive({
  commandType: undefined as string | undefined,
  createdFrom: undefined as Dayjs | undefined,
});

const rows = ref<TenantSyncFailureReportRow[]>([]);
const statisticsAt = ref<string>('');
const loading = ref(false);
const loadError = shallowRef<null | ReportErrorView>(null);

const columns: TableColumnsType = [
  { dataIndex: 'commandNo', key: 'commandNo', title: '命令编号', width: 170 },
  { dataIndex: 'mapping', key: 'mapping', title: '租户映射', width: 170 },
  { dataIndex: 'customer', key: 'customer', title: '客户', width: 220 },
  {
    dataIndex: 'commandType',
    key: 'commandType',
    title: '命令类型',
    width: 120,
  },
  {
    dataIndex: 'attemptCount',
    key: 'attemptCount',
    title: '尝试次数',
    width: 100,
    align: 'right',
  },
  {
    dataIndex: 'lastErrorCategory',
    key: 'lastErrorCategory',
    title: '错误类别',
    width: 130,
  },
  {
    dataIndex: 'lastErrorCode',
    key: 'lastErrorCode',
    title: '错误码',
    width: 200,
  },
  {
    dataIndex: 'lastAttemptAt',
    key: 'lastAttemptAt',
    title: '最近尝试时间',
    width: 160,
  },
];

function buildQuery(): TenantSyncFailureReportQuery {
  return {
    commandType: filters.commandType,
    createdFrom: filters.createdFrom?.format('YYYY-MM-DD'),
  };
}

async function load(): Promise<void> {
  if (!canRead.value) {
    return;
  }
  loading.value = true;
  loadError.value = null;
  try {
    const result = await fetchTenantSyncFailureReport(buildQuery());
    rows.value = result.rows;
    statisticsAt.value = result.statisticsAt;
  } catch (error: unknown) {
    rows.value = [];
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
  filters.commandType = undefined;
  filters.createdFrom = undefined;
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
      data-testid="reports-sync-failures-permission-denied"
      description="当前账号缺少 tenant.read 动作码，按最小可见原则本页不展示任何租户同步失败数据。如需开通请联系运营管理员。"
      message="无查看租户同步失败报表权限"
      show-icon
      type="error"
    />

    <template v-else>
      <Card class="mb-3">
        <div class="flex flex-wrap items-end gap-3">
          <div>
            <div class="mb-1 text-xs text-muted-foreground">命令类型</div>
            <Select
              v-model:value="filters.commandType"
              :options="COMMAND_OPTIONS"
              allow-clear
              placeholder="全部类型"
              style="width: 170px"
            />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">创建起始日</div>
            <DatePicker v-model:value="filters.createdFrom" />
          </div>
          <Button type="primary" @click="onSearch">查询</Button>
          <Button @click="onReset">重置</Button>
        </div>
      </Card>

      <Card>
        <Alert
          v-if="loadError"
          class="mb-3"
          data-testid="reports-sync-failures-error"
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
          :row-key="(row: TenantSyncFailureReportRow) => row.commandId"
          :scroll="{ x: 1300 }"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'commandNo'">
              <span class="font-mono text-xs">{{ record.commandNo }}</span>
            </template>
            <template v-else-if="column.key === 'mapping'">
              <span class="font-mono text-xs">{{
                record.mapping.mappingNo
              }}</span>
            </template>
            <template v-else-if="column.key === 'customer'">
              <div class="font-medium">{{ record.customer.name }}</div>
              <div class="text-xs text-muted-foreground">
                {{ record.customer.customerNo }}
              </div>
            </template>
            <template v-else-if="column.key === 'commandType'">
              {{ commandTypeLabel(record.commandType) }}
            </template>
            <template v-else-if="column.key === 'lastErrorCategory'">
              <Tag
                v-if="record.lastErrorCategory"
                :color="errorCategoryView(record.lastErrorCategory).color"
              >
                {{ errorCategoryView(record.lastErrorCategory).label }}
              </Tag>
              <span v-else>—</span>
            </template>
            <template v-else-if="column.key === 'lastErrorCode'">
              <span class="font-mono text-xs">{{
                record.lastErrorCode ?? '—'
              }}</span>
            </template>
            <template v-else-if="column.key === 'lastAttemptAt'">
              {{ formatDateTime(record.lastAttemptAt) }}
            </template>
          </template>
          <template #emptyText>
            <Empty description="没有租户同步失败记录" />
          </template>
        </Table>
      </Card>
    </template>
  </div>
</template>
