<script setup lang="ts">
import type { Guide, GuideExpense } from '@erp/contracts';

import type { ExpenseQuery } from './fund-record-display';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, message, Pagination, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from '#/views/trade/order/lookup-options';

import ExpenseDecideModal from './expense-decide-modal.vue';
import ExpenseFormModal from './expense-form-modal.vue';
import {
  EXPENSE_KIND_LABEL_KEYS,
  EXPENSE_PAGE_SIZES,
  EXPENSE_STATUS_LABEL_KEYS,
  EXPENSE_STATUS_TAG_COLORS,
  expenseQueryToParams,
  expenseQueryToRoute,
  isDecidable,
  readExpenseQuery,
  summarizeExpenses,
} from './fund-record-display';

defineOptions({ name: 'GuideFundRecords' });

/**
 * 导游报账。
 *
 * 以前这一页是「付款申请（kind=payment）里挑出像导游垫付的那几条」，导游靠订单负责人推导，
 * 所以才会出现「这是推断出来的，需要后端补导游域」的缺口提示。现在单据本身带 guide_id：
 * 选导游 → GET /api/guides/:guideId/expenses → 待审批的当场批或驳（POST /decide）。
 *
 * 导游是这一页的筛选主轴（路径参数），因为报账天然按人看账；状态/类型/日期是服务端过滤，
 * 合计只统计当前这页加载到的单据，卡片上写明范围，免得把「本页合计」当成「全部欠款」。
 */

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

const permissions = computed<readonly string[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.GUIDE_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.GUIDE_WRITE));
/** 服务端 decide_guide_expense 接受 guide.write 或 finance.approve，界面按同一口径放按钮。 */
const canDecide = computed(
  () =>
    permissions.value.includes(PERMISSIONS.GUIDE_WRITE) ||
    permissions.value.includes(PERMISSIONS.FINANCE_APPROVE),
);

const state = reactive<ExpenseQuery>(readExpenseQuery(route.query));

const guides = ref<Guide[]>([]);
const items = ref<GuideExpense[]>([]);
const total = ref(0);
const loading = ref(false);
const loadFailed = ref('');
const guideLookupWarning = ref('');
const forbidden = ref(false);
const createOpen = ref(false);
const decideOpen = ref(false);
const decideDecision = ref<'approve' | 'reject'>('approve');
const decideTarget = ref<GuideExpense | null>(null);
let requestSeq = 0;

const summary = computed(() => summarizeExpenses(items.value));

const guideOptions = computed(() =>
  guides.value.map((guide) => ({
    label: guide.status === 'active' ? guide.name : `${guide.name}（停用）`,
    value: guide.id,
  })),
);

const statusOptions = [
  { label: $t('business-resources.guideFundRecords.statusAll'), value: 'all' },
  ...(['pending', 'approved', 'rejected'] as const).map((status) => ({
    label: $t(EXPENSE_STATUS_LABEL_KEYS[status]),
    value: status,
  })),
];

const kindOptions = [
  { label: $t('business-resources.guideFundRecords.kindAll'), value: 'all' },
  ...(['advance', 'reimburse'] as const).map((kind) => ({
    label: $t(EXPENSE_KIND_LABEL_KEYS[kind]),
    value: kind,
  })),
];

const pageSizeOptions = EXPENSE_PAGE_SIZES.map(String);

/** 导游下拉的请求序号：重复触发时，慢返回的旧响应不能覆盖新一轮的选项与提示。 */
let guideLookupSeq = 0;

async function loadGuides() {
  const seq = ++guideLookupSeq;
  guideLookupWarning.value = '';
  try {
    // 导游超过一页 100 人时逐页拉全，否则后面的人在下拉里永远选不到。
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listGuides', {
        body: { order: 'asc', page, pageSize, sort: 'name' },
      }),
    );
    if (seq !== guideLookupSeq) return;
    guides.value = result.items;
    if (result.truncated) {
      guideLookupWarning.value = $t(
        lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
        { count: result.items.length },
      );
    }
  } catch (error_) {
    if (seq !== guideLookupSeq) return;
    if (error_ instanceof ApiClientError && error_.status === 403) {
      forbidden.value = true;
      return;
    }
    const partial = partialItemsOf<Guide>(error_);
    if (partial.length > 0) guides.value = partial;
    guideLookupWarning.value = $t('shell.common.lookupPartialFailed', { count: partial.length });
  }
}

async function load() {
  if (!canRead.value) {
    forbidden.value = true;
    return;
  }
  forbidden.value = false;
  if (!state.guideId) {
    items.value = [];
    total.value = 0;
    return;
  }
  const seq = (requestSeq += 1);
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('listGuideExpenses', {
      body: expenseQueryToParams(state),
      params: { guideId: state.guideId },
    });
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
  } catch (error_) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    if (error_ instanceof ApiClientError && error_.status === 403) {
      forbidden.value = true;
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

/** 筛选与分页都进地址栏：换导游/翻页后刷新还停在同一屏。 */
function applyState(patch: Partial<ExpenseQuery>) {
  Object.assign(state, patch);
  void router.replace({ query: expenseQueryToRoute(state) });
  void load();
}

function onGuideChange(value: unknown) {
  applyState({ guideId: typeof value === 'string' ? value : '', page: 1 });
}

function onStatusChange(value: unknown) {
  applyState({ page: 1, status: value === 'pending' || value === 'approved' || value === 'rejected' ? value : 'all' });
}

function onKindChange(value: unknown) {
  applyState({ page: 1, kind: value === 'advance' || value === 'reimburse' ? value : 'all' });
}

function inputText(event: Event): string {
  const target = event.target;
  return target instanceof HTMLInputElement ? target.value : '';
}

function onFromChange(event: Event) {
  applyState({ from: inputText(event) || undefined, page: 1 });
}

function onToChange(event: Event) {
  applyState({ page: 1, to: inputText(event) || undefined });
}

function resetFilters() {
  applyState({ from: undefined, kind: 'all', page: 1, status: 'all', to: undefined });
}

function onPageChange(page: number, pageSize: number) {
  applyState({ page, pageSize });
}

function onPageSizeChange(_current: number, size: number) {
  applyState({ page: 1, pageSize: size });
}

function openCreate() {
  createOpen.value = true;
}

function askDecide(expense: GuideExpense, decision: 'approve' | 'reject') {
  decideTarget.value = expense;
  decideDecision.value = decision;
  decideOpen.value = true;
}

function onDecisionSaved() {
  void load();
}

/**
 * 建单成功后必须切到这张单所属的导游：列表以导游为路径参数（未选导游时是空表），
 * 只 load() 会让用户看到「保存成功」加一张空表，以为没保存上。
 */
function onExpenseSaved(expense: GuideExpense) {
  applyState({ guideId: expense.guideId, page: 1 });
  void message.success($t('business-resources.guideFundRecords.expenseCreated'));
}

watch(
  () => route.query,
  (query) => {
    const next = readExpenseQuery(query);
    if (
      next.guideId === state.guideId &&
      next.status === state.status &&
      next.kind === state.kind &&
      next.from === state.from &&
      next.to === state.to &&
      next.page === state.page &&
      next.pageSize === state.pageSize
    ) {
      return;
    }
    const guideChanged = next.guideId !== state.guideId;
    Object.assign(state, next);
    if (guideChanged) {
      void load();
    }
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    void loadGuides();
    void load();
  },
);

onMounted(() => {
  void loadGuides();
  void load();
});
</script>

<template>
  <div class="target-page guide-fund-records-page">
    <div class="ov-page-title d-flex flex-wrap align-items-start gap-2">
      <div class="me-auto">
        <h5 class="mb-1">{{ $t('business-resources.guideFundRecords.title') }}</h5>
        <p class="mb-0">{{ $t('business-resources.guideFundRecords.description') }}</p>
      </div>
      <Button v-if="canWrite && canRead" type="primary" @click="openCreate">
        {{ $t('business-resources.guideFundRecords.create') }}
      </Button>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i
      >{{ $t('business-resources.guideFundRecords.forbidden') }}
    </div>

    <template v-else>
      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <i class="bi bi-x-circle me-2"></i>{{ loadFailed }}
      </div>
      <div
        v-if="guideLookupWarning"
        class="alert alert-warning py-2 d-flex align-items-center gap-2"
        role="alert"
      >
        <span>{{ guideLookupWarning }}</span>
        <Button size="small" type="link" @click="loadGuides">
          {{ $t('shell.common.retry') }}
        </Button>
      </div>

      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-end gap-2">
          <div>
            <label class="form-label small mb-1">
              {{ $t('business-resources.guideFundRecords.formGuide') }}
            </label>
            <Select
              class="guide-filter-select"
              :options="guideOptions"
              :placeholder="$t('business-resources.guideFundRecords.guidePlaceholder')"
              :value="state.guideId || undefined"
              option-filter-prop="label"
              show-search
              style="min-width: 180px"
              @change="onGuideChange"
            />
          </div>
          <div>
            <label class="form-label small mb-1">
              {{ $t('business-resources.guideFundRecords.statusPlaceholder') }}
            </label>
            <Select
              :options="statusOptions"
              :value="state.status"
              style="min-width: 130px"
              @change="onStatusChange"
            />
          </div>
          <div>
            <label class="form-label small mb-1">
              {{ $t('business-resources.guideFundRecords.kindPlaceholder') }}
            </label>
            <Select
              :options="kindOptions"
              :value="state.kind"
              style="min-width: 130px"
              @change="onKindChange"
            />
          </div>
          <div>
            <label class="form-label small mb-1">
              {{ $t('business-resources.guideFundRecords.rangePlaceholder') }}
            </label>
            <div class="d-flex align-items-center gap-1">
              <input
                class="form-control form-control-sm"
                style="max-width: 150px"
                type="date"
                :value="state.from ?? ''"
                @change="onFromChange"
              />
              <span class="text-muted">~</span>
              <input
                class="form-control form-control-sm"
                style="max-width: 150px"
                type="date"
                :value="state.to ?? ''"
                @change="onToChange"
              />
            </div>
          </div>
          <Button @click="resetFilters">
            {{ $t('business-resources.guideFundRecords.resetFilters') }}
          </Button>
        </div>
      </div>

      <div class="row g-3 mb-3">
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryAdvance') }}
              </p>
              <p class="mb-0 fw-semibold">{{ formatMoney(summary.advanceTotal) }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryReimbursed') }}
              </p>
              <p class="mb-0 fw-semibold text-success">{{ formatMoney(summary.reimbursed) }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryOutstanding') }}
              </p>
              <p class="mb-0 fw-semibold text-warning">{{ formatMoney(summary.outstanding) }}</p>
            </div>
          </div>
        </div>
        <div class="col-6 col-md-3">
          <div class="card oms-card h-100">
            <div class="card-body py-2">
              <p class="text-muted small mb-1">
                {{ $t('business-resources.guideFundRecords.summaryRejected') }}
              </p>
              <p class="mb-0 fw-semibold text-danger">{{ formatMoney(summary.rejected) }}</p>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body">
          <div v-if="!state.guideId" class="text-muted small mb-0">
            {{ $t('business-resources.guideFundRecords.emptyHint') }}
          </div>
          <template v-else>
            <p class="text-muted small mb-2">
              {{ $t('business-resources.guideFundRecords.summaryRowCount', { count: summary.rowCount }) }}
              ·
              {{
                $t('business-resources.guideFundRecords.summaryScope', {
                  count: summary.rowCount,
                  total,
                })
              }}
            </p>

            <div class="table-responsive oms-table-scroll">
              <table class="table table-hover oms-data-table mb-0">
                <thead>
                  <tr>
                    <th>{{ $t('business-resources.guideFundRecords.colDate') }}</th>
                    <th>{{ $t('business-resources.guideFundRecords.colGuide') }}</th>
                    <th>{{ $t('business-resources.guideFundRecords.colKind') }}</th>
                    <th>{{ $t('business-resources.guideFundRecords.colOrderNumber') }}</th>
                    <th class="text-end">{{ $t('business-resources.guideFundRecords.colAmount') }}</th>
                    <th>{{ $t('business-resources.guideFundRecords.colStatus') }}</th>
                    <th>{{ $t('business-resources.guideFundRecords.colRemark') }}</th>
                    <th>{{ $t('business-resources.guideFundRecords.colDecision') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in items" :key="row.id">
                    <td>{{ displayText(row.occurredOn) }}</td>
                    <td>{{ displayText(row.guideName) }}</td>
                    <td>{{ $t(EXPENSE_KIND_LABEL_KEYS[row.kind]) }}</td>
                    <td>{{ displayText(row.orderNumber) }}</td>
                    <td class="text-end">{{ formatMoney(row.amount) }}</td>
                    <td>
                      <span :class="`badge bg-${EXPENSE_STATUS_TAG_COLORS[row.status]}`">
                        {{ $t(EXPENSE_STATUS_LABEL_KEYS[row.status]) }}
                      </span>
                    </td>
                    <td class="text-truncate" style="max-width: 200px">
                      {{ displayText(row.remark) }}
                    </td>
                    <td>
                      <template v-if="canDecide && isDecidable(row.status)">
                        <Button
                          size="small"
                          type="link"
                          @click="askDecide(row, 'approve')"
                        >
                          {{ $t('business-resources.guideFundRecords.approve') }}
                        </Button>
                        <Button size="small" danger type="link" @click="askDecide(row, 'reject')">
                          {{ $t('business-resources.guideFundRecords.reject') }}
                        </Button>
                      </template>
                      <span v-else class="text-muted small">
                        {{
                          row.decidedAt
                            ? formatDateTime(row.decidedAt)
                            : $t('business-resources.guideFundRecords.empty')
                        }}
                      </span>
                    </td>
                  </tr>
                  <tr v-if="items.length === 0">
                    <td class="text-center text-muted" colspan="8">
                      {{ $t('business-resources.guideFundRecords.empty') }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div class="d-flex justify-content-between align-items-center mt-3">
              <span class="text-muted small">
                {{ $t('business-resources.guideFundRecords.total', { total }) }}
              </span>
              <Pagination
                :current="state.page"
                :page-size="state.pageSize"
                :page-size-options="pageSizeOptions"
                :total="total"
                show-size-changer
                @change="onPageChange"
                @show-size-change="onPageSizeChange"
              />
            </div>
          </template>
        </div>
      </div>
    </template>

    <ExpenseFormModal
      v-model:open="createOpen"
      :guides="guides"
      @saved="onExpenseSaved"
    />
    <ExpenseDecideModal
      v-model:open="decideOpen"
      :decision="decideDecision"
      :expense="decideTarget"
      @decided="onDecisionSaved"
    />
  </div>
</template>
