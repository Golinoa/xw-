<script lang="ts" setup>
import type { TableColumnsType } from 'ant-design-vue';

import type {
  DeploymentVersionReportQuery,
  DeploymentVersionReportRow,
  OpsDeploymentLiveStatus,
  ReportErrorView,
} from '#/api/ops/reports';

import { computed, onMounted, reactive, ref, shallowRef } from 'vue';

import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Select,
  Table,
  Tag,
} from 'ant-design-vue';

import { formatDateTime } from '#/api/ops/billing';
import { INSTANCE_STATUS_OPTIONS } from '#/api/ops/deployment';
import {
  describeReportError,
  fetchDeploymentVersionReport,
} from '#/api/ops/reports';
import { OPS_PERMISSION } from '#/constants/permissions';
import { useOpsPermission } from '#/views/ops/_shared/use-ops-permission';
import DevDataNotice from '#/views/ops/billing/components/dev-data-notice.vue';

defineOptions({ name: 'ReportsDeploymentVersions' });

const { hasPermission } = useOpsPermission();
const canRead = computed(() => hasPermission(OPS_PERMISSION.DEPLOYMENT_READ));

const LIVE_STATUS_OPTIONS: Array<{
  label: string;
  value: OpsDeploymentLiveStatus;
}> = INSTANCE_STATUS_OPTIONS.filter(
  (item): item is { label: string; value: OpsDeploymentLiveStatus } =>
    item.value === 'active' || item.value === 'maintenance',
).map((item) => ({ ...item }));

const filters = reactive({
  customerId: '',
  status: [] as OpsDeploymentLiveStatus[],
});

const rows = ref<DeploymentVersionReportRow[]>([]);
const unknownVersionCount = ref<null | number>(null);
const statisticsAt = ref<string>('');
const loading = ref(false);
const loadError = shallowRef<null | ReportErrorView>(null);

const columns: TableColumnsType = [
  { dataIndex: 'version', key: 'version', title: '版本', width: 160 },
  {
    dataIndex: 'instanceCount',
    key: 'instanceCount',
    title: '实例数',
    width: 110,
    align: 'right',
  },
  { dataIndex: 'customers', key: 'customers', title: '使用客户', width: 520 },
];

function buildQuery(): DeploymentVersionReportQuery {
  return {
    customerId: filters.customerId.trim() || undefined,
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
    const result = await fetchDeploymentVersionReport(buildQuery());
    rows.value = result.rows;
    unknownVersionCount.value = result.unknownVersionCount;
    statisticsAt.value = result.statisticsAt;
  } catch (error: unknown) {
    rows.value = [];
    unknownVersionCount.value = null;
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
  filters.customerId = '';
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
      data-testid="reports-deployment-versions-permission-denied"
      description="当前账号缺少 deployment.read 动作码，按最小可见原则本页不展示任何部署版本数据。如需开通请联系运营管理员。"
      message="无查看部署版本报表权限"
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
              style="width: 220px"
            />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">实例状态</div>
            <Select
              v-model:value="filters.status"
              :options="LIVE_STATUS_OPTIONS"
              allow-clear
              mode="multiple"
              placeholder="全部状态"
              style="width: 220px"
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
          data-testid="reports-deployment-versions-error"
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

        <div class="mb-2 text-xs text-muted-foreground">
          <span v-if="statisticsAt"
            >统计时间：{{ formatDateTime(statisticsAt) }}</span
          >
          <span
            v-if="unknownVersionCount !== null"
            class="ml-3"
            data-testid="reports-deployment-versions-unknown"
          >
            未上报版本实例：{{ unknownVersionCount }}
          </span>
        </div>

        <Table
          :columns="columns"
          :data-source="rows"
          :loading="loading"
          :pagination="false"
          :row-key="(row: DeploymentVersionReportRow) => row.version"
          :scroll="{ x: 900 }"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'version'">
              <span class="font-mono text-xs">{{ record.version }}</span>
            </template>
            <template v-else-if="column.key === 'instanceCount'">
              {{ record.instanceCount }}
            </template>
            <template v-else-if="column.key === 'customers'">
              <div class="flex flex-wrap gap-1">
                <Tag v-for="customer in record.customers" :key="customer.id">
                  {{ customer.name }}
                </Tag>
                <span v-if="record.customers.length === 0">—</span>
              </div>
            </template>
          </template>
          <template #emptyText>
            <Empty description="暂无部署版本数据" />
          </template>
        </Table>
      </Card>
    </template>
  </div>
</template>
