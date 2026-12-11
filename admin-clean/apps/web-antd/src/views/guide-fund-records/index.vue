<script setup lang="ts">
import type { FinanceApplicationItem, OrderDetail, Permission } from '@erp/contracts';

import type { FundQuery, FundRecordRow, FundStatusFilter, OrderGuide } from './fund-record-display';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, FINANCE_APPLICATION_STATUSES, PERMISSIONS } from '@erp/contracts';
import { Button, Pagination, Select, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  filterFundRows,
  FUND_PAGE_SIZES,
  FUND_STATUS_LABEL_KEYS,
  FUND_STATUS_TAG_COLORS,
  fundQueryToParams,
  fundQueryToRoute,
  isFundStatus,
  readFundQuery,
  summarizeFundRows,
  toFundRows,
} from './fund-record-display';

defineOptions({ name: 'GuideFundRecords' });

/**
 * 导游报账。
 *
 * 契约缺口（页面顶部 Alert 同步说明，不编端点）：
 * 1. 契约里没有「导游」实体，也没有 guide / leader 字段；本页把订单的计调负责人
 *    departureOwnerId 当作导游，没有时退到 salesOwnerId，姓名由 listMembers 映射。
 *    所以页面必须为当页的每个订单补一次 getOrder，才能知道是谁垫的钱。
 * 2. 没有「垫付 / 报销」单据类型；本页用付款申请（kind = payment）作为报账凭据，
 *    「垫付合计 / 已报销 / 未报销」是同一批付款申请的三种口径。
 * 3. listFinanceApplications 不支持按导游、按日期区间查，所以导游筛选与汇总卡
 *    只作用于当前这一页 —— 界面直说，换页数字会变，不能让人当成全量统计。
 */

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

/** 一次付款申请页最多取多少条；与分页白名单上限一致。 */
const PAGE_LIMIT = 100;
/** 逐单补取负责人时的并发批大小，避免一次打满浏览器连接数。 */
const BATCH_SIZE = 10;

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));

const state = reactive<FundQuery>(readFundQuery(route.query));

const items = ref<FinanceApplicationItem[]>([]);
const rows = ref<FundRecordRow[]>([]);
const memberNames = ref<Map<string, string>>(new Map());
const ownerIndex = ref<Map<string, OrderGuide>>(new Map());
const total = ref(0);
const loading = ref(false);
const loadFailed = ref('');
const forbidden = ref(false);
const ownerFailed = ref('');
const progressDone = ref(0);
const progressTotal = ref(0);
let requestSeq = 0;

const statusOptions = computed(() => [
  { label: $t('business-resources.guideFundRecords.statusAll'), value: 'all' },
  ...FINANCE_APPLICATION_STATUSES.map((value) => ({
    label: $t(FUND_STATUS_LABEL_KEYS[value]),
    value,
  })),
]);

/** 导游下拉只能来自当前页出现过的导游，因为服务端不支持按导游查。 */
const guideOptions = computed(() => {
  const seen = new Map<string, string>();
  let hasUnassigned = false;
  for (const row of rows.value) {
    if (row.guideId === null) {
      hasUnassigned = true;
      continue;
    }
    if (!seen.has(row.guideId)) seen.set(row.guideId, displayText(row.guideName));
  }
  const options = [{ label: $t('business-resources.guideFundRecords.guideAll'), value: 'all' }];
  for (const [value, label] of seen) options.push({ label, value });
  if (hasUnassigned) {
    options.push({
      label: $t('business-resources.guideFundRecords.guideUnassigned'),
      value: 'none',
    });
  }
  return options;
});

const filteredRows = computed(() => filterFundRows(rows.value, state));
const summary = computed(() => summarizeFundRows(filteredRows.value));

/** 表格 bodyCell 的 record 是 any，这里用契约状态白名单收口，不写类型断言。 */
function statusLabel(value: unknown): string {
  return typeof value === 'string' && isFundStatus(value)
    ? $t(FUND_STATUS_LABEL_KEYS[value])
    : displayText(typeof value === 'string' ? value : null);
}

function statusColor(value: unknown): string {
  return typeof value === 'string' && isFundStatus(value)
    ? FUND_STATUS_TAG_COLORS[value]
    : 'default';
}

function guideOfOrder(order: OrderDetail): OrderGuide {
  const ownerId = order.departureOwnerId ?? order.salesOwnerId ?? null;
  if (!ownerId) return { guideId: null, guideName: '' };
  return {
    guideId: ownerId,
    guideName: memberNames.value.get(ownerId) ?? ownerId.slice(0, 8),
  };
}

async function loadMembers() {
  const organizationId = authStore.currentOrganization?.organizationId;
  if (!organizationId) return;
  try {
    const result = await authStore.api.call('listMembers', { params: { id: organizationId } });
    const names = new Map<string, string>();
    for (const member of result.members) {
      names.set(member.userId, member.displayName ?? member.userId.slice(0, 8));
    }
    memberNames.value = names;
  } catch {
    // 成员名单失败只影响显示名：负责人 id 前 8 位仍能定位到人，不能让整页报失败。
    memberNames.value = new Map();
  }
}

async function loadOwners(targets: readonly FinanceApplicationItem[], seq: number) {
  const orderIds = [...new Set(targets.map((item) => item.orderId))];
  const owners = new Map<string, OrderGuide>();
  ownerFailed.value = '';
  progressDone.value = 0;
  progressTotal.value = orderIds.length;
  for (let start = 0; start < orderIds.length; start += BATCH_SIZE) {
    const batch = orderIds.slice(start, start + BATCH_SIZE);
    try {
      const loaded = await Promise.all(
        batch.map((orderId) => authStore.api.call('getOrder', { params: { orderId } })),
      );
      if (seq !== requestSeq) return;
      for (const result of loaded) owners.set(result.order.id, guideOfOrder(result.order));
    } catch (error_) {
      if (seq !== requestSeq) return;
      // 补取负责人失败只让导游列退化，不阻塞报账主体；原因单独显示。
      ownerFailed.value =
        error_ instanceof ApiClientError
          ? error_.message
          : $t('business-resources.guideFundRecords.loadFailed');
      break;
    }
    progressDone.value = Math.min(start + batch.length, orderIds.length);
  }
  ownerIndex.value = owners;
}

async function load() {
  if (!canRead.value) {
    items.value = [];
    rows.value = [];
    total.value = 0;
    forbidden.value = true;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  forbidden.value = false;
  loading.value = true;
  loadFailed.value = '';
  try {
    const page = await authStore.api.call('listFinanceApplications', {
      body: { ...fundQueryToParams(state), pageSize: Math.min(state.pageSize, PAGE_LIMIT) },
    });
    if (seq !== requestSeq) return;
    items.value = page.items;
    total.value = page.total;
    await loadMembers();
    if (seq !== requestSeq) return;
    await loadOwners(page.items, seq);
    if (seq !== requestSeq) return;
    rows.value = toFundRows(page.items, (orderId) => ownerIndex.value.get(orderId));
  } catch (error_) {
    if (seq !== requestSeq) return;
    items.value = [];
    rows.value = [];
    total.value = 0;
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
          : $t('business-resources.guideFundRecords.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function applyState(patch: Partial<FundQuery>) {
  Object.assign(state, patch);
  await router.replace({ query: fundQueryToRoute(state) });
  await load();
}

function onStatusChange(value: unknown) {
  const next: FundStatusFilter = typeof value === 'string' && isFundStatus(value) ? value : 'all';
  void applyState({ page: 1, status: next });
}

function onGuideChange(value: unknown) {
  const next = typeof value === 'string' && value ? value : 'all';
  void applyState({ guide: next, page: 1 });
}

function onPageChange(page: number, pageSize: number) {
  void applyState({ page: pageSize === state.pageSize ? page : 1, pageSize });
}

function resetFilters() {
  void applyState({ guide: 'all', page: 1, status: 'all' });
}

watch(
  () => route.query,
  () => {
    const next = readFundQuery(route.query);
    if (
      next.page === state.page &&
      next.pageSize === state.pageSize &&
      next.status === state.status &&
      next.guide === state.guide
    ) {
      return;
    }
    Object.assign(state, next);
    void load();
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    rows.value = [];
    items.value = [];
    total.value = 0;
    void load();
  },
);

onMounted(load);
</script>

<template>
  <div class="target-page guide-fund-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('business-resources.guideFundRecords.title') }}</h5>
      <p class="mb-0">{{ $t('business-resources.guideFundRecords.description') }}</p>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i
      >{{ $t('business-resources.guideFundRecords.forbidden') }}
    </div>

    <template v-else>
      <div class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>
        {{ $t('business-resources.guideFundRecords.gapNotice') }}
      </div>
      <div class="alert alert-info" role="alert">
        <i class="bi bi-info-circle me-2"></i>
        {{ $t('business-resources.guideFundRecords.pageLevelNotice') }}
      </div>
      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <i class="bi bi-x-circle me-2"></i>{{ loadFailed }}
      </div>
      <div v-if="ownerFailed" class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>
        {{ $t('business-resources.guideFundRecords.guideColumnFailed') }}{{ ownerFailed }}
      </div>
      <p v-if="loading && progressTotal > 0" class="text-muted small">
        {{
          $t('business-resources.guideFundRecords.progress', {
            done: progressDone,
            total: progressTotal,
          })
        }}
      </p>

      <div class="row g-3 mb-3">
        <div class="col-6 col-lg">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryAdvance') }}
              </p>
              <p class="fs-5 fw-semibold mb-0">{{ formatMoney(summary.advanceTotal) }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryReimbursed') }}
              </p>
              <p class="fs-5 fw-semibold text-success mb-0">
                {{ formatMoney(summary.reimbursed) }}
              </p>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryOutstanding') }}
              </p>
              <p class="fs-5 fw-semibold text-warning mb-0">
                {{ formatMoney(summary.outstanding) }}
              </p>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryDropped') }}
              </p>
              <p class="fs-5 fw-semibold mb-0">{{ formatMoney(summary.dropped) }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-lg">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{
                  $t('business-resources.guideFundRecords.summaryRowCount', {
                    count: summary.rowCount,
                  })
                }}
              </p>
              <p class="fs-5 fw-semibold mb-0">
                {{ $t('business-resources.guideFundRecords.total', { total }) }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-center gap-2">
          <Select
            :options="guideOptions"
            :placeholder="$t('business-resources.guideFundRecords.guidePlaceholder')"
            :value="state.guide"
            allow-clear
            style="width: 176px"
            @change="onGuideChange"
          />
          <Select
            :options="statusOptions"
            :placeholder="$t('business-resources.guideFundRecords.statusPlaceholder')"
            :value="state.status"
            allow-clear
            style="width: 160px"
            @change="onStatusChange"
          />
          <Button @click="resetFilters">
            {{ $t('business-resources.guideFundRecords.resetFilters') }}
          </Button>
          <span class="ms-auto text-muted small">
            {{ $t('business-resources.guideFundRecords.total', { total }) }}
          </span>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th style="width: 130px">
                    {{ $t('business-resources.guideFundRecords.colDate') }}
                  </th>
                  <th style="width: 140px">
                    {{ $t('business-resources.guideFundRecords.colGuide') }}
                  </th>
                  <th style="width: 170px">
                    {{ $t('business-resources.guideFundRecords.colOrderNumber') }}
                  </th>
                  <th>{{ $t('business-resources.guideFundRecords.colProject') }}</th>
                  <th class="text-end" style="width: 130px">
                    {{ $t('business-resources.guideFundRecords.colAmount') }}
                  </th>
                  <th style="width: 120px">
                    {{ $t('business-resources.guideFundRecords.colStatus') }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in filteredRows" :key="row.id">
                  <td>{{ displayText(row.date) }}</td>
                  <td>
                    {{
                      row.guideId
                        ? displayText(row.guideName)
                        : $t('business-resources.guideFundRecords.guideUnassigned')
                    }}
                  </td>
                  <td>
                    <code class="small">{{ displayText(row.orderNumber) }}</code>
                  </td>
                  <td>{{ displayText(row.projectName) }}</td>
                  <td class="text-end">{{ formatMoney(row.amount) }}</td>
                  <td>
                    <Tag :color="statusColor(row.status)">{{ statusLabel(row.status) }}</Tag>
                  </td>
                </tr>
                <tr v-if="filteredRows.length === 0">
                  <td class="text-center text-muted py-5" colspan="6">
                    {{
                      loading
                        ? $t('common.loading')
                        : $t('business-resources.guideFundRecords.empty')
                    }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-if="filteredRows.length === 0" class="text-muted small p-3 mb-0">
            {{ $t('business-resources.guideFundRecords.emptyHint') }}
          </p>

          <div v-if="total > 0" class="d-flex justify-content-end p-3">
            <Pagination
              :current="state.page"
              :page-size="state.pageSize"
              :page-size-options="FUND_PAGE_SIZES.map(String)"
              :show-total="
                (count: number) => $t('business-resources.guideFundRecords.total', { total: count })
              "
              :total="total"
              show-quick-jumper
              show-size-changer
              @change="onPageChange"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
