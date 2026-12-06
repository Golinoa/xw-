<script setup lang="ts">
import type { OrderDetail, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Page } from '@vben/common-ui';
import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Alert, Button, Card, DatePicker, Select, Table, Tag } from 'ant-design-vue';
import dayjs from 'dayjs';
import { ApiClientError } from '#/lib/api-client';
import { displayText } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import type { ResourceQuery, ResourceRow } from './resource-display';
import {
  BATCH_SIZE,
  ORDER_LIMIT,
  RESOURCE_STATUS_LABEL_KEYS,
  RESOURCE_STATUS_TAG_COLORS,
  RESOURCE_TYPE_LABEL_KEYS,
  chunk,
  filterRows,
  groupByType,
  readResourceQuery,
  resourceQueryToOrderParams,
  resourceQueryToRoute,
  rowsOfOrders,
  summarizeRows,
} from './resource-display';

defineOptions({ name: 'TravelResources' });

/**
 * 出团资源：把「团期内所有订单的应付明细行」摊成一张跨订单的资源清单。
 *
 * 为什么这样取数（不是偷懒，是契约决定的）：
 * 资源安排 arrangement 挂在 orderPayableSchema 上，契约里只有 upsertResourceArrangement
 * 一个写端点，没有任何跨订单的资源查询端点（REPLICATION_SPEC 里也没有这条业务线）。
 * 所以只能 listOrders 取团期内的订单，再逐单 getOrder 读 payables[].arrangement，
 * 由前端聚合。代价是 N 次详情请求，因此：分批（BATCH_SIZE 一批并发）、
 * 单次上限 ORDER_LIMIT 个团期、并且把「正在汇总 N 个团期」的进度显式摆出来，
 * 而不是让页面静默转圈。
 */

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
/** 供应商目录是附加信息：销售角色没有 supplier.read，此时联系人列只能空着并说明原因。 */
const canReadSupplier = computed(() => permissions.value.includes(PERMISSIONS.SUPPLIER_READ));

/** 每页条数必须在契约白名单 PAGE_SIZE_OPTIONS 里，100 是最大值；真正的汇总条数按 ORDER_LIMIT 截断。 */
const ORDER_PAGE_SIZE = 100;

function defaultRange(): { from: string; to: string } {
  const now = dayjs();
  return {
    from: now.startOf('month').format('YYYY-MM-DD'),
    to: now.endOf('month').format('YYYY-MM-DD'),
  };
}

const state = reactive<ResourceQuery>(readResourceQuery(route.query, defaultRange()));

const rows = ref<ResourceRow[]>([]);
const loading = ref(false);
const forbidden = ref(false);
const loadFailed = ref('');
const supplierFailed = ref('');
const suppliers = ref<Map<string, { contactName?: null | string; phone?: null | string }>>(new Map());
const progressDone = ref(0);
const progressTotal = ref(0);
/** 区间内订单数超过单次上限时的真实总数，>0 就在页面上说明被截断了。 */
const truncatedTotal = ref(0);
let requestSeq = 0;

const rangeValue = computed<[string, string]>(() => [state.from ?? '', state.to ?? '']);

const typeOptions = computed(() =>
  (Object.keys(RESOURCE_TYPE_LABEL_KEYS) as Array<keyof typeof RESOURCE_TYPE_LABEL_KEYS>).map(
    (value) => ({ label: $t(RESOURCE_TYPE_LABEL_KEYS[value]), value }),
  ),
);
const statusOptions = computed(() =>
  (Object.keys(RESOURCE_STATUS_LABEL_KEYS) as Array<keyof typeof RESOURCE_STATUS_LABEL_KEYS>).map(
    (value) => ({ label: $t(RESOURCE_STATUS_LABEL_KEYS[value]), value }),
  ),
);

const filteredRows = computed(() => filterRows(rows.value, state));
const groups = computed(() => groupByType(filteredRows.value));
const summary = computed(() => summarizeRows(filteredRows.value));

interface ColumnSpec {
  align?: 'left' | 'right';
  dataIndex: string;
  key: string;
  title: string;
  width?: number;
}

const columns = computed<ColumnSpec[]>(() => [
  { dataIndex: 'orderNumber', key: 'orderNumber', title: $t('business-resources.travelResources.colOrderNumber'), width: 170 },
  { dataIndex: 'routeName', key: 'routeName', title: $t('business-resources.travelResources.colRoute') },
  { dataIndex: 'departureDate', key: 'departureDate', title: $t('business-resources.travelResources.colDeparture'), width: 110 },
  { dataIndex: 'payableName', key: 'payableName', title: $t('business-resources.travelResources.colName') },
  { dataIndex: 'supplierName', key: 'supplierName', title: $t('business-resources.travelResources.colSupplier'), width: 160 },
  { dataIndex: 'supplierContact', key: 'supplierContact', title: $t('business-resources.travelResources.colContact'), width: 130 },
  { dataIndex: 'status', key: 'status', title: $t('business-resources.travelResources.colStatus'), width: 110 },
  { dataIndex: 'contactNote', key: 'contactNote', title: $t('business-resources.travelResources.colNote') },
]);

function contactOf(row: ResourceRow): string {
  const supplier = suppliers.value.get(row.supplierId);
  return displayText(supplier?.contactName ?? supplier?.phone ?? undefined);
}

async function loadSuppliers() {
  if (!canReadSupplier.value) {
    suppliers.value = new Map();
    return;
  }
  try {
    const page = await authStore.api.call('listSuppliers', {
      body: { page: 1, pageSize: ORDER_PAGE_SIZE },
    });
    suppliers.value = new Map(
      page.items.map((supplier) => [
        supplier.id,
        { contactName: supplier.contactName ?? null, phone: supplier.phone ?? null },
      ]),
    );
    supplierFailed.value = '';
  } catch (error_) {
    // 供应商目录失败不影响资源主体：联系人列退化成「—」，同时在筛选条上方讲明白原因，
    // 不把一次失败伪装成「供应商没有联系人」。
    suppliers.value = new Map();
    supplierFailed.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('business-resources.travelResources.loadFailed');
  }
}

async function load() {
  if (!canRead.value) {
    rows.value = [];
    forbidden.value = true;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  forbidden.value = false;
  loading.value = true;
  loadFailed.value = '';
  progressDone.value = 0;
  progressTotal.value = 0;
  truncatedTotal.value = 0;
  try {
    const page = await authStore.api.call('listOrders', {
      body: {
        order: 'asc',
        page: 1,
        pageSize: ORDER_PAGE_SIZE,
        sort: 'departureDate',
        ...resourceQueryToOrderParams(state),
      },
    });
    if (seq !== requestSeq) return;
    const orders = page.items.slice(0, ORDER_LIMIT);
    truncatedTotal.value = page.total > ORDER_LIMIT ? page.total : 0;
    progressTotal.value = orders.length;
    const details: OrderDetail[] = [];
    for (const batch of chunk(orders, BATCH_SIZE)) {
      const loaded = await Promise.all(
        batch.map((order) => authStore.api.call('getOrder', { params: { orderId: order.id } })),
      );
      // 切筛选后旧批次的结果直接丢弃，别让上一轮的数据混进来。
      if (seq !== requestSeq) return;
      for (const result of loaded) details.push(result.order);
      progressDone.value = details.length;
    }
    rows.value = rowsOfOrders(details);
    await loadSuppliers();
  } catch (error_) {
    if (seq !== requestSeq) return;
    rows.value = [];
    if (error_ instanceof ApiClientError && ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)) {
      forbidden.value = true;
      loadFailed.value = error_.message;
    } else {
      loadFailed.value =
        error_ instanceof ApiClientError
          ? error_.message
          : $t('business-resources.travelResources.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

function isSameQuery(a: ResourceQuery, b: ResourceQuery): boolean {
  return a.from === b.from && a.to === b.to && a.status === b.status && a.type === b.type;
}

async function applyState(patch: Partial<ResourceQuery>) {
  Object.assign(state, patch);
  await router.replace({ query: resourceQueryToRoute(state) });
  await load();
}

function onTypeChange(value: unknown) {
  const next = typeof value === 'string' && value in RESOURCE_TYPE_LABEL_KEYS ? (value as ResourceQuery['type']) : 'all';
  void applyState({ type: next });
}

function onStatusChange(value: unknown) {
  const next = typeof value === 'string' && value in RESOURCE_STATUS_LABEL_KEYS ? (value as ResourceQuery['status']) : 'all';
  void applyState({ status: next });
}

function onRangeChange(value: unknown) {
  const picked = Array.isArray(value) ? value : [];
  const from = picked[0];
  const to = picked[1];
  if (typeof from === 'string' && typeof to === 'string' && from && to) {
    void applyState({ from, to });
    return;
  }
  // 清空日期时回到默认区间：资源视图没有「不限时间」这种取数方式，否则会把全部历史订单拉一遍。
  void applyState(defaultRange());
}

function resetFilters() {
  void applyState({ ...defaultRange(), status: 'all', type: 'all' });
}

watch(
  () => route.query,
  (query) => {
    const next = readResourceQuery(query, defaultRange());
    if (isSameQuery(next, state)) return;
    Object.assign(state, next);
    void load();
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    void load();
  },
);

onMounted(load);
</script>

<template>
  <Page :description="$t('business-resources.travelResources.description')" :title="$t('business-resources.travelResources.title')">
    <Alert
      v-if="!canRead || forbidden"
      :message="$t('business-resources.travelResources.forbidden')"
      show-icon
      type="warning"
    />
    <template v-else>
      <Alert
        class="mb-4"
        :message="$t('business-resources.travelResources.sourceNotice')"
        show-icon
        type="info"
      />
      <Alert
        v-if="supplierFailed"
        class="mb-4"
        :message="supplierFailed"
        show-icon
        type="warning"
      />
      <Alert
        v-if="truncatedTotal > 0"
        class="mb-4"
        :message="$t('business-resources.travelResources.truncated', { limit: ORDER_LIMIT, total: truncatedTotal })"
        show-icon
        type="warning"
      />
      <p v-if="loadFailed" class="mb-4 text-sm text-red-600" role="alert">{{ loadFailed }}</p>

      <Card>
        <div class="mb-4 flex flex-wrap items-center gap-3">
          <DatePicker.RangePicker
            :value="rangeValue"
            value-format="YYYY-MM-DD"
            @change="onRangeChange"
          />
          <Select
            :options="typeOptions"
            :placeholder="$t('business-resources.travelResources.typePlaceholder')"
            :value="state.type === 'all' ? undefined : state.type"
            allow-clear
            class="w-40"
            @change="onTypeChange"
          />
          <Select
            :options="statusOptions"
            :placeholder="$t('business-resources.travelResources.statusPlaceholder')"
            :value="state.status === 'all' ? undefined : state.status"
            allow-clear
            class="w-40"
            @change="onStatusChange"
          />
          <Button @click="resetFilters">{{ $t('business-resources.travelResources.resetFilters') }}</Button>
          <span v-if="loading && progressTotal > 0" class="text-sm text-muted-foreground">
            {{ $t('business-resources.travelResources.progress', { done: progressDone, total: progressTotal }) }}
          </span>
        </div>

        <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <div class="rounded border p-3">
            <div class="text-xs text-muted-foreground">{{ $t('business-resources.travelResources.summaryTotal') }}</div>
            <div class="text-lg font-semibold">{{ summary.total }}</div>
          </div>
          <div class="rounded border p-3">
            <div class="text-xs text-muted-foreground">{{ $t('business-resources.travelResources.summaryPending') }}</div>
            <div class="text-lg font-semibold text-orange-600">{{ summary.pending }}</div>
          </div>
          <div class="rounded border p-3">
            <div class="text-xs text-muted-foreground">{{ $t('business-resources.travelResources.summaryArranged') }}</div>
            <div class="text-lg font-semibold text-green-600">{{ summary.arranged }}</div>
          </div>
          <div class="rounded border p-3">
            <div class="text-xs text-muted-foreground">{{ $t('business-resources.travelResources.summaryUnassigned') }}</div>
            <div class="text-lg font-semibold">
              {{ filteredRows.filter((row) => !row.hasArrangement).length }}
            </div>
          </div>
        </div>

        <p v-if="filteredRows.length === 0 && !loading" class="mb-0 text-sm text-muted-foreground">
          {{ $t('business-resources.travelResources.empty') }}
          {{ $t('business-resources.travelResources.emptyHint') }}
        </p>

        <div v-for="group in groups" :key="group.type" class="mb-6">
          <h3 class="mb-2 text-sm font-semibold">
            {{ $t('business-resources.travelResources.groupTitle', { count: group.rows.length, type: $t(RESOURCE_TYPE_LABEL_KEYS[group.type]) }) }}
          </h3>
          <Table
            :columns="columns"
            :data-source="group.rows"
            :locale="{ emptyText: $t('business-resources.travelResources.empty') }"
            :pagination="false"
            :scroll="{ x: 1200 }"
            row-key="payableId"
            size="small"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'status'">
                <Tag :color="RESOURCE_STATUS_TAG_COLORS[record.status as ResourceRow['status']]">
                  {{ $t(RESOURCE_STATUS_LABEL_KEYS[record.status as ResourceRow['status']]) }}
                </Tag>
              </template>
              <template v-else-if="column.key === 'supplierContact'">
                {{ contactOf(record as ResourceRow) }}
              </template>
              <template v-else-if="column.key === 'contactNote'">
                {{ displayText(record.contactNote) }}
              </template>
              <template v-else-if="column.key === 'routeName'">
                {{ displayText(record.routeName) }}
              </template>
              <template v-else-if="column.key === 'departureDate'">
                {{ displayText(record.departureDate) }}
              </template>
            </template>
          </Table>
        </div>
      </Card>
    </template>
  </Page>
</template>
