<script setup lang="ts">
import type { OrderDetail, Permission } from '@erp/contracts';

import type { ResourceQuery, ResourceRow } from './resource-display';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, DatePicker, Select, Tag } from 'ant-design-vue';
import dayjs from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { displayText } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from '#/views/trade/order/lookup-options';

import {
  BATCH_SIZE,
  chunk,
  filterRows,
  groupByType,
  ORDER_LIMIT,
  readResourceQuery,
  RESOURCE_STATUS_LABEL_KEYS,
  RESOURCE_STATUS_TAG_COLORS,
  RESOURCE_TYPE_LABEL_KEYS,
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
const suppliers = ref<Map<string, { contactName?: null | string; phone?: null | string }>>(
  new Map(),
);
const progressDone = ref(0);
const progressTotal = ref(0);
/** 区间内订单数超过单次上限时的真实总数，>0 就在页面上说明被截断了。 */
const truncatedTotal = ref(0);
let requestSeq = 0;
/** 供应商目录单独计数：重试按钮可以绕过 load() 直接重拉，旧响应不能覆盖新结果/新提示。 */
let supplierRequestSeq = 0;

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

function contactOf(row: ResourceRow): string {
  const supplier = suppliers.value.get(row.supplierId);
  return displayText(supplier?.contactName ?? supplier?.phone ?? undefined);
}

async function loadSuppliers() {
  const seq = ++supplierRequestSeq;
  // 每次重拉先清上一轮提示：否则新请求往返期间会残留上一轮的「分页异常/部分失败」，
  // 且无权限分支提前 return 时旧提示会一直挂着。
  supplierFailed.value = '';
  if (!canReadSupplier.value) {
    suppliers.value = new Map();
    return;
  }
  const asMap = (
    items: ReadonlyArray<{ contactName?: null | string; id: string; phone?: null | string }>,
  ) =>
    new Map(
      items.map((supplier) => [
        supplier.id,
        { contactName: supplier.contactName ?? null, phone: supplier.phone ?? null },
      ]),
    );
  try {
    // 供应商目录同样按契约逐页拉全：只拉 100 家会让第 101 家起的联系人列全部退化成「—」。
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listSuppliers', { body: { page, pageSize } }),
    );
    // 慢响应守卫：期间又发起了新一轮（重试/筛选切换），这份结果直接丢弃，
    // 不能把旧目录和旧提示写回页面。
    if (seq !== supplierRequestSeq) return;
    suppliers.value = asMap(result.items);
    supplierFailed.value = result.truncated
      ? $t(lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated', {
          count: result.items.length,
        })
      : '';
  } catch (error_) {
    // 失败分支同样守卫：过期请求的错误不能盖掉新一轮的目录/提示。
    if (seq !== supplierRequestSeq) return;
    // 供应商目录失败不影响资源主体：联系人列退化成「—」，已成功页仍保留联系方式，
    // 同时在筛选条上方讲明白原因，不把一次失败伪装成「供应商没有联系人」。
    const partial = partialItemsOf<{
      contactName?: null | string;
      id: string;
      phone?: null | string;
    }>(error_);
    if (partial.length > 0) {
      suppliers.value = asMap(partial);
      supplierFailed.value = $t('shell.common.lookupPartialFailed', {
        count: partial.length,
      });
    } else {
      suppliers.value = new Map();
      supplierFailed.value =
        error_ instanceof ApiClientError
          ? error_.message
          : $t('business-resources.travelResources.loadFailed');
    }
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
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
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
  const next =
    typeof value === 'string' && value in RESOURCE_TYPE_LABEL_KEYS
      ? (value as ResourceQuery['type'])
      : 'all';
  void applyState({ type: next });
}

function onStatusChange(value: unknown) {
  const next =
    typeof value === 'string' && value in RESOURCE_STATUS_LABEL_KEYS
      ? (value as ResourceQuery['status'])
      : 'all';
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
  <div class="target-page travel-resources-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('business-resources.travelResources.title') }}</h5>
      <p class="mb-0">{{ $t('business-resources.travelResources.description') }}</p>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i
      >{{ $t('business-resources.travelResources.forbidden') }}
    </div>

    <template v-else>
      <div class="alert alert-info" role="alert">
        <i class="bi bi-info-circle me-2"></i
        >{{ $t('business-resources.travelResources.sourceNotice') }}
      </div>
      <div v-if="supplierFailed" class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>{{ supplierFailed }}
        <button
          class="btn btn-sm btn-link p-0 ms-2 align-baseline"
          type="button"
          @click="loadSuppliers"
        >
          {{ $t('shell.common.retry') }}
        </button>
      </div>
      <div v-if="truncatedTotal > 0" class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>
        {{
          $t('business-resources.travelResources.truncated', {
            limit: ORDER_LIMIT,
            total: truncatedTotal,
          })
        }}
      </div>
      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <i class="bi bi-x-circle me-2"></i>{{ loadFailed }}
      </div>

      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-center gap-2">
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
            style="width: 160px"
            @change="onTypeChange"
          />
          <Select
            :options="statusOptions"
            :placeholder="$t('business-resources.travelResources.statusPlaceholder')"
            :value="state.status === 'all' ? undefined : state.status"
            allow-clear
            style="width: 160px"
            @change="onStatusChange"
          />
          <Button @click="resetFilters">
            {{ $t('business-resources.travelResources.resetFilters') }}
          </Button>
          <span v-if="loading && progressTotal > 0" class="ms-auto text-muted small">
            {{
              $t('business-resources.travelResources.progress', {
                done: progressDone,
                total: progressTotal,
              })
            }}
          </span>
        </div>
      </div>

      <div class="row g-3 mb-3">
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.travelResources.summaryTotal') }}
              </p>
              <p class="fs-5 fw-semibold mb-0">{{ summary.total }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.travelResources.summaryPending') }}
              </p>
              <p class="fs-5 fw-semibold text-warning mb-0">{{ summary.pending }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.travelResources.summaryArranged') }}
              </p>
              <p class="fs-5 fw-semibold text-success mb-0">{{ summary.arranged }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.travelResources.summaryUnassigned') }}
              </p>
              <p class="fs-5 fw-semibold mb-0">
                {{ filteredRows.filter((row) => !row.hasArrangement).length }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div v-if="filteredRows.length === 0" class="card oms-card oms-list-card">
        <div class="card-body text-center text-muted py-5">
          {{ $t('business-resources.travelResources.empty') }}
          <span class="d-block small mt-1">
            {{ $t('business-resources.travelResources.emptyHint') }}
          </span>
        </div>
      </div>

      <div v-for="group in groups" :key="group.type" class="card oms-card oms-list-card mb-3">
        <div class="card-header bg-white d-flex align-items-center">
          <h6 class="mb-0">
            {{
              $t('business-resources.travelResources.groupTitle', {
                count: group.rows.length,
                type: $t(RESOURCE_TYPE_LABEL_KEYS[group.type]),
              })
            }}
          </h6>
        </div>
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th style="width: 170px">
                    {{ $t('business-resources.travelResources.colOrderNumber') }}
                  </th>
                  <th>{{ $t('business-resources.travelResources.colRoute') }}</th>
                  <th style="width: 110px">
                    {{ $t('business-resources.travelResources.colDeparture') }}
                  </th>
                  <th>{{ $t('business-resources.travelResources.colName') }}</th>
                  <th style="width: 160px">
                    {{ $t('business-resources.travelResources.colSupplier') }}
                  </th>
                  <th style="width: 130px">
                    {{ $t('business-resources.travelResources.colContact') }}
                  </th>
                  <th style="width: 110px">
                    {{ $t('business-resources.travelResources.colStatus') }}
                  </th>
                  <th>{{ $t('business-resources.travelResources.colNote') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in group.rows" :key="row.payableId">
                  <td>
                    <code class="small">{{ displayText(row.orderNumber) }}</code>
                  </td>
                  <td>{{ displayText(row.routeName) }}</td>
                  <td>{{ displayText(row.departureDate) }}</td>
                  <td>{{ displayText(row.payableName) }}</td>
                  <td>{{ displayText(row.supplierName) }}</td>
                  <td>{{ contactOf(row) }}</td>
                  <td>
                    <Tag :color="RESOURCE_STATUS_TAG_COLORS[row.status]">
                      {{ $t(RESOURCE_STATUS_LABEL_KEYS[row.status]) }}
                    </Tag>
                  </td>
                  <td>{{ displayText(row.contactNote) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
