<script lang="ts" setup>
import type { TableColumnsType } from 'ant-design-vue';

import type {
  ExpiringEntitlementReportQuery,
  ExpiringEntitlementReportRow,
  OpsReportSubjectType,
  ReportErrorView,
} from '#/api/ops/reports';

import { computed, onMounted, reactive, ref, shallowRef } from 'vue';

import {
  Alert,
  Button,
  Card,
  Empty,
  InputNumber,
  Select,
  Table,
  Tag,
} from 'ant-design-vue';

import { formatDateTime } from '#/api/ops/billing';
import { entitlementStatusView, formatDate } from '#/api/ops/entitlement';
import {
  describeReportError,
  fetchExpiringEntitlementReport,
} from '#/api/ops/reports';
import { OPS_PERMISSION } from '#/constants/permissions';
import { useOpsPermission } from '#/views/ops/_shared/use-ops-permission';
import DevDataNotice from '#/views/ops/billing/components/dev-data-notice.vue';

defineOptions({ name: 'ReportsExpiringEntitlements' });

const { hasPermission } = useOpsPermission();
const canRead = computed(() => hasPermission(OPS_PERMISSION.ENTITLEMENT_READ));

const SUBJECT_TYPE_OPTIONS: Array<{
  label: string;
  value: OpsReportSubjectType;
}> = [
  { label: 'SaaS 订阅', value: 'subscription' },
  { label: '授权与权益', value: 'licence' },
];

const SUBJECT_TYPE_LABEL: Record<OpsReportSubjectType, string> = {
  licence: '授权',
  subscription: '订阅',
};

const filters = reactive({
  subjectType: undefined as OpsReportSubjectType | undefined,
  windowDays: undefined as number | undefined,
});

const rows = ref<ExpiringEntitlementReportRow[]>([]);
const windowDays = ref<null | number>(null);
const statisticsAt = ref<string>('');
const loading = ref(false);
const loadError = shallowRef<null | ReportErrorView>(null);

const columns: TableColumnsType = [
  {
    dataIndex: 'subjectType',
    key: 'subjectType',
    title: '权益类型',
    width: 110,
  },
  { dataIndex: 'customer', key: 'customer', title: '客户', width: 220 },
  { dataIndex: 'product', key: 'product', title: '产品', width: 200 },
  { dataIndex: 'status', key: 'status', title: '状态', width: 120 },
  { dataIndex: 'validTo', key: 'validTo', title: '到期日', width: 130 },
  {
    dataIndex: 'daysRemaining',
    key: 'daysRemaining',
    title: '剩余天数',
    width: 110,
    align: 'right',
  },
];

function buildQuery(): ExpiringEntitlementReportQuery {
  return {
    subjectType: filters.subjectType,
    windowDays: filters.windowDays,
  };
}

async function load(): Promise<void> {
  if (!canRead.value) {
    return;
  }
  loading.value = true;
  loadError.value = null;
  try {
    const result = await fetchExpiringEntitlementReport(buildQuery());
    rows.value = result.rows;
    windowDays.value = result.windowDays;
    statisticsAt.value = result.statisticsAt;
  } catch (error: unknown) {
    rows.value = [];
    windowDays.value = null;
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
  filters.subjectType = undefined;
  filters.windowDays = undefined;
  void load();
}

function daysColor(days: number): string {
  if (days <= 0) {
    return 'red';
  }
  if (days <= 7) {
    return 'orange';
  }
  return 'green';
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
      data-testid="reports-expiring-permission-denied"
      description="当前账号缺少 entitlement.read 动作码，按最小可见原则本页不展示任何临期权益数据。如需开通请联系运营管理员。"
      message="无查看临期权益报表权限"
      show-icon
      type="error"
    />

    <template v-else>
      <Card class="mb-3">
        <div class="flex flex-wrap items-end gap-3">
          <div>
            <div class="mb-1 text-xs text-muted-foreground">权益类型</div>
            <Select
              v-model:value="filters.subjectType"
              :options="SUBJECT_TYPE_OPTIONS"
              allow-clear
              placeholder="全部类型"
              style="width: 160px"
            />
          </div>
          <div>
            <div class="mb-1 text-xs text-muted-foreground">临期窗口（天）</div>
            <InputNumber
              v-model:value="filters.windowDays"
              :max="365"
              :min="1"
              placeholder="留空按系统设置"
              style="width: 180px"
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
          data-testid="reports-expiring-error"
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
          <span v-if="windowDays !== null" class="ml-3"
            >当前窗口：{{ windowDays }} 天</span
          >
        </div>

        <Table
          :columns="columns"
          :data-source="rows"
          :loading="loading"
          :pagination="false"
          :row-key="(row: ExpiringEntitlementReportRow) => row.id"
          :scroll="{ x: 900 }"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'subjectType'">
              <Tag
                :color="
                  record.subjectType === 'subscription' ? 'blue' : 'purple'
                "
              >
                {{
                  SUBJECT_TYPE_LABEL[
                    record.subjectType as OpsReportSubjectType
                  ] ?? record.subjectType
                }}
              </Tag>
            </template>
            <template v-else-if="column.key === 'customer'">
              <div class="font-medium">{{ record.customer.name }}</div>
              <div class="text-xs text-muted-foreground">
                {{ record.customer.customerNo }}
              </div>
            </template>
            <template v-else-if="column.key === 'product'">
              {{ record.product?.name ?? '—' }}
            </template>
            <template v-else-if="column.key === 'status'">
              <Tag :color="entitlementStatusView(record.status).color">
                {{ entitlementStatusView(record.status).label }}
              </Tag>
            </template>
            <template v-else-if="column.key === 'validTo'">
              {{ formatDate(record.validTo) }}
            </template>
            <template v-else-if="column.key === 'daysRemaining'">
              <Tag :color="daysColor(record.daysRemaining)">
                {{ record.daysRemaining }} 天
              </Tag>
            </template>
          </template>
          <template #emptyText>
            <Empty description="当前窗口内没有临期权益" />
          </template>
        </Table>
      </Card>
    </template>
  </div>
</template>
