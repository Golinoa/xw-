<script lang="ts" setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  type FinanceApplicationItem,
  type FinanceApplicationStatus,
  type SortOrder,
} from '@erp/contracts';
import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { Button, InputSearch, Modal, Select, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import AttachmentPanel from '../attachment-panel.vue';
import {
  applicantLabelKey,
  APPLICATION_ACTION_HINT_KEYS,
  APPLICATION_ACTION_LABEL_KEYS,
  APPLICATION_STATUS_LABEL_KEYS,
  APPLICATION_STATUS_TAG_COLORS,
  APPLICATION_TAB_EMPTY_KEYS,
  APPLICATION_TAB_HINT_KEYS,
  APPLICATION_TAB_LABEL_KEYS,
  type ApplicationAction,
  applicationActions,
  applicationStageLabelKey,
  type ApplicationStatusFilter,
  type ApplicationTab,
  ARCHIVED_STATUS_FILTERS,
  FINANCE_APPLICATION_TABS,
  isApplicationKind,
  isApplicationTab,
  isArchivedStatus,
  PAYMENT_METHOD_LABEL_KEYS,
  stepChainOf,
  sumPendingAmount,
  tabStatus,
} from '../finance-application-display';

defineOptions({ name: 'FinanceApplications' });

/**
 * 三个页签回答三种不同的「我现在要做什么」：待我处理 / 已完成 / 已驳回。
 * 两级审批（财务初审 → 公司管理员终审）由服务端 currentStep 给，页面只负责把它摆出来；
 * 按钮可见性不是权限，只是少给点错机会，真正的判定在服务端与库函数里。
 */

interface DictationState {
  action: ApplicationAction | null;
  error: string;
  submitting: boolean;
  target: FinanceApplicationItem | null;
  text: string;
}

const SORT_FIELD = 'createdAt';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.ORDER_READ),
);
const currentUserId = computed(() => authStore.session?.user.id ?? null);

const rows = ref<FinanceApplicationItem[]>([]);
const total = ref(0);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');

const state = reactive({
  doneStatus: 'approved' as FinanceApplicationStatus,
  kind: 'all' as 'all' | 'payment' | 'receipt',
  keyword: '',
  order: 'desc' as SortOrder,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE as number,
  sort: SORT_FIELD as string,
  tab: 'todo' as ApplicationTab,
});
const keywordInput = ref('');
const voucherOpen = ref(false);
const voucherFor = ref<null | string>(null);

const dictation = reactive<DictationState>({
  action: null,
  error: '',
  submitting: false,
  target: null,
  text: '',
});

let requestSeq = 0;

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}
function toPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}
function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_PAGE_SIZE;
}

/** URL 是筛选状态唯一来源：刷新、返回、分享链接都回到同一屏。 */
function readState(): void {
  const tabValue = firstQuery(route.query.tab);
  state.tab = tabValue && isApplicationTab(tabValue) ? tabValue : 'todo';
  const doneValue = firstQuery(route.query.doneStatus);
  state.doneStatus =
    doneValue && isArchivedStatus(doneValue) ? doneValue : 'approved';
  const kindValue = firstQuery(route.query.kind);
  state.kind = kindValue && isApplicationKind(kindValue) ? kindValue : 'all';
  state.keyword = (firstQuery(route.query.keyword) ?? '').slice(0, 100);
  state.page = toPage(firstQuery(route.query.page));
  state.pageSize = toPageSize(firstQuery(route.query.pageSize));
  state.order = firstQuery(route.query.order) === 'asc' ? 'asc' : 'desc';
  const sortValue = firstQuery(route.query.sort);
  state.sort =
    sortValue === 'amount' ||
    sortValue === 'occurredOn' ||
    sortValue === SORT_FIELD
      ? sortValue
      : SORT_FIELD;
  keywordInput.value = state.keyword;
}

function stateQuery(): Record<string, string> {
  const query: Record<string, string> = {
    tab: state.tab,
    page: String(state.page),
    pageSize: String(state.pageSize),
  };
  if (state.tab === 'done' && state.doneStatus !== 'approved') {
    query.doneStatus = state.doneStatus;
  }
  if (state.kind !== 'all') query.kind = state.kind;
  if (state.keyword) query.keyword = state.keyword;
  if (state.sort !== SORT_FIELD || state.order !== 'desc') {
    query.order = state.order;
    query.sort = state.sort;
  }
  return query;
}

async function load(): Promise<void> {
  const seq = ++requestSeq;
  if (!canRead.value) {
    rows.value = [];
    total.value = 0;
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  const body = {
    order: state.order,
    page: state.page,
    pageSize: state.pageSize,
    sort:
      state.sort === 'amount' || state.sort === 'occurredOn'
        ? state.sort
        : SORT_FIELD,
    status: tabStatus(state.tab, state.doneStatus),
    ...(state.kind === 'all' ? {} : { kind: state.kind }),
    ...(state.keyword ? { keyword: state.keyword } : {}),
  };
  try {
    const page = await authStore.api.call('listFinanceApplications', { body });
    if (seq !== requestSeq) return;
    rows.value = page.items;
    total.value = page.total;
    viewState.value = 'ready';
  } catch (error_) {
    if (seq !== requestSeq) return;
    rows.value = [];
    total.value = 0;
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
      viewState.value = 'forbidden';
      errorText.value = error_.message;
      return;
    }
    // 失败与空列表是两种事实：不能让「请求失败」看起来像「没有待审申请」。
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.applications.loadFailed');
  }
}

async function applyState(patch: Partial<typeof state>): Promise<void> {
  Object.assign(state, patch);
  if (state.page < 1) state.page = 1;
  await router.replace({ query: stateQuery() });
  await load();
}

function queryMatchesState(query: Record<string, unknown>): boolean {
  const expected = stateQuery();
  const keys = new Set([...Object.keys(expected), ...Object.keys(query)]);
  for (const key of keys) {
    const left = expected[key] ?? '';
    const right =
      typeof query[key] === 'string'
        ? (query[key] as string)
        : (firstQuery(query[key]) ?? '');
    if (left !== right) return false;
  }
  return true;
}

watch(
  () => route.query,
  () => {
    // 自家 applyState 引起的路由变化已经发过请求，这里只处理浏览器前进后退与外部链接。
    if (queryMatchesState(route.query)) return;
    readState();
    void load();
  },
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    // 换公司后必须清空，否则会看到上一家公司的申请。
    rows.value = [];
    total.value = 0;
    void load();
  },
);

onMounted(() => {
  readState();
  void load();
});

/** 页签切换是筛选条件的一部分，所以同样的写回 URL。 */
function onTabChange(key: number | string): void {
  const tab = typeof key === 'string' && isApplicationTab(key) ? key : 'todo';
  void applyState({ page: 1, tab });
}

function submitKeyword(): void {
  void applyState({
    keyword: keywordInput.value.trim().slice(0, 100),
    page: 1,
  });
}

function onKindChange(value: unknown): void {
  void applyState({
    kind: typeof value === 'string' && isApplicationKind(value) ? value : 'all',
    page: 1,
  });
}

function onDoneStatusChange(value: unknown): void {
  void applyState({
    doneStatus:
      typeof value === 'string' && isArchivedStatus(value) ? value : 'approved',
    page: 1,
  });
}

function onPageChange(page: number, pageSize: number): void {
  void applyState({ page: pageSize === state.pageSize ? page : 1, pageSize });
}

const statusFilter = computed<ApplicationStatusFilter>(() => state.doneStatus);

function onTableChange(
  _pagination: unknown,
  _filters: unknown,
  sorter:
    | { columnKey?: number | string; order?: 'ascend' | 'descend' | null }
    | { columnKey?: number | string; order?: 'ascend' | 'descend' | null }[],
): void {
  const active = Array.isArray(sorter) ? sorter[0] : sorter;
  const key = typeof active?.columnKey === 'string' ? active.columnKey : '';
  if ((key !== 'amount' && key !== 'occurredOn') || !active?.order) {
    void applyState({ order: 'desc', page: 1, sort: SORT_FIELD });
    return;
  }
  void applyState({
    order: active.order === 'ascend' ? 'asc' : 'desc',
    page: 1,
    sort: key,
  });
}

function rowSortOrder(key: string): 'ascend' | 'descend' | null {
  if (state.sort !== key) return null;
  return state.order === 'asc' ? 'ascend' : 'descend';
}

/** 表格 bodyCell 的 record 是 antd 的宽类型，收窄一次再用。 */
function asApplicationRow(record: unknown): FinanceApplicationItem {
  return record as FinanceApplicationItem;
}

const visibleRows = computed<FinanceApplicationItem[]>(() => [...rows.value]);
const occupancyTotal = computed(() =>
  state.tab === 'todo' ? sumPendingAmount(visibleRows.value) : 0,
);

const TAB_ICONS: Record<ApplicationTab, string> = {
  todo: 'bi-list-check',
  done: 'bi-check2-circle',
  rejected: 'bi-x-circle',
};

const tabItems = computed(() =>
  FINANCE_APPLICATION_TABS.map((tab) => ({
    key: tab,
    icon: TAB_ICONS[tab],
    label: $t(APPLICATION_TAB_LABEL_KEYS[tab]),
  })),
);

const tabHint = computed(() => $t(APPLICATION_TAB_HINT_KEYS[state.tab]));
const emptyText = computed(() => $t(APPLICATION_TAB_EMPTY_KEYS[state.tab]));

const doneStatusOptions = computed(() =>
  ARCHIVED_STATUS_FILTERS.map((value) => ({
    label: $t(APPLICATION_STATUS_LABEL_KEYS[value]),
    value,
  })),
);

const kindOptions = computed(() => [
  { label: $t('finance-pages.applications.kindAll'), value: 'all' },
  { label: $t('finance-pages.applications.kindReceipt'), value: 'receipt' },
  { label: $t('finance-pages.applications.kindPayment'), value: 'payment' },
]);

const columns = computed(() => [
  {
    dataIndex: 'orderNumber',
    key: 'orderNumber',
    title: $t('finance-pages.applications.colOrderNumber'),
    width: 160,
  },
  {
    dataIndex: 'customerName',
    key: 'customerName',
    title: $t('finance-pages.applications.colCustomer'),
    width: 130,
  },
  {
    dataIndex: 'kind',
    key: 'kind',
    title: $t('finance-pages.applications.colKind'),
    width: 90,
  },
  {
    dataIndex: 'lineName',
    key: 'lineName',
    title: $t('finance-pages.applications.colLine'),
  },
  {
    align: 'right' as const,
    dataIndex: 'amount',
    key: 'amount',
    sorter: true,
    sortOrder: rowSortOrder('amount'),
    title: $t('finance-pages.applications.colAmount'),
    width: 130,
  },
  {
    dataIndex: 'method',
    key: 'method',
    title: $t('finance-pages.applications.colMethod'),
    width: 110,
  },
  {
    dataIndex: 'status',
    key: 'status',
    title: $t('finance-pages.applications.colStatus'),
    width: 100,
  },
  {
    dataIndex: 'currentStep',
    key: 'step',
    title: $t('finance-pages.applications.colStep'),
    width: 180,
  },
  {
    dataIndex: 'createdBy',
    key: 'applicant',
    title: $t('finance-pages.applications.colApplicant'),
    width: 100,
  },
  {
    dataIndex: 'occurredOn',
    key: 'occurredOn',
    sorter: true,
    sortOrder: rowSortOrder('occurredOn'),
    title: $t('finance-pages.applications.colOccurredOn'),
    width: 120,
  },
  {
    key: 'voucher',
    title: $t('finance-pages.applications.colVoucher'),
    width: 90,
  },
  {
    key: 'action',
    title: $t('finance-pages.applications.colAction'),
    width: 220,
  },
]);

function openDictation(
  action: ApplicationAction,
  target: FinanceApplicationItem,
): void {
  dictation.action = action;
  dictation.target = target;
  dictation.text = '';
  dictation.error = '';
}

function closeDictation(): void {
  if (dictation.submitting) return;
  dictation.action = null;
  dictation.target = null;
}

const dictationTitle = computed(() =>
  dictation.action ? $t(APPLICATION_ACTION_LABEL_KEYS[dictation.action]) : '',
);
const dictationHint = computed(() =>
  dictation.action ? $t(APPLICATION_ACTION_HINT_KEYS[dictation.action]) : '',
);
const textRequired = computed(
  () => dictation.action !== null && dictation.action !== 'approve',
);

async function submitDictation(): Promise<void> {
  const target = dictation.target;
  const action = dictation.action;
  if (!target || !action || dictation.submitting) return;

  const text = dictation.text.trim();
  if (textRequired.value && !text) {
    dictation.error = $t('finance-pages.applications.reasonRequired');
    return;
  }

  dictation.submitting = true;
  dictation.error = '';
  try {
    if (action === 'approve' || action === 'reject') {
      await authStore.api.call('decideFinanceApplication', {
        body: {
          action,
          version: target.version,
          ...(text ? { opinion: text } : {}),
        },
        params: { applicationId: target.id },
      });
    } else if (action === 'withdraw') {
      await authStore.api.call('withdrawFinanceApplication', {
        body: { reason: text, version: target.version },
        params: { applicationId: target.id },
      });
    } else {
      await authStore.api.call('undoFinanceApplication', {
        body: { reason: text, version: target.version },
        params: { applicationId: target.id },
      });
    }
    dictation.action = null;
    dictation.target = null;
    await load();
  } catch (error_) {
    if (
      error_ instanceof ApiClientError &&
      [
        'CONFLICT',
        'FINANCE_APPLICATION_STATE_CONFLICT',
        'FINANCE_SELF_APPROVAL_FORBIDDEN',
      ].includes(error_.code)
    ) {
      // 版本冲突/状态已变：这条记录已经不是你看到的样子，先刷新再让人决定。
      dictation.action = null;
      dictation.target = null;
      await load();
      return;
    }
    dictation.error =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.applications.actionFailed');
  } finally {
    dictation.submitting = false;
  }
}

function openVoucher(id: string): void {
  voucherFor.value = id;
  voucherOpen.value = true;
}
</script>

<template>
  <div class="target-page">
    <div
      class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2"
    >
      <div>
        <h5 class="mb-0 fw-600 c-dark">
          <i class="bi bi-check2-square me-2 c-blue"></i
          >{{ $t('shell.menu.review') }}
        </h5>
        <p class="text-muted mb-0 tx-s">
          {{ $t('finance-pages.applications.description') }}
        </p>
      </div>
    </div>

    <div
      v-if="!canRead || viewState === 'forbidden'"
      class="alert alert-warning"
      data-testid="review-forbidden"
    >
      <i class="bi bi-shield-lock me-2"></i
      >{{ $t('finance-pages.applications.forbidden') }}
    </div>

    <template v-else>
      <div
        v-if="viewState === 'error'"
        class="alert alert-danger py-2 px-3 mb-3"
        data-testid="workbench-error"
      >
        {{ errorText || $t('finance-pages.applications.loadFailed') }}
      </div>

      <div class="card mb-3">
        <div class="card-body py-2 px-3">
          <div class="rv-tabs">
            <button
              v-for="tab in tabItems"
              :key="tab.key"
              type="button"
              class="rv-tab"
              :class="[
                `rv-tab-${tab.key}`,
                state.tab === tab.key ? 'active' : '',
              ]"
              role="tab"
              :aria-selected="state.tab === tab.key"
              @click="onTabChange(tab.key)"
            >
              <i class="bi me-1" :class="tab.icon"></i>{{ tab.label }}
              <span v-if="state.tab === tab.key" class="badge rv-tab-badge">{{
                total
              }}</span>
            </button>
          </div>
        </div>
      </div>

      <form class="card mb-3" @submit.prevent="submitKeyword">
        <div class="card-body py-2 px-3">
          <div class="d-flex gap-2 align-items-end flex-wrap rv-filter-bar">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-56 rv-filter-keyword"
              :maxlength="100"
              :placeholder="$t('finance-pages.applications.keywordPlaceholder')"
              @search="submitKeyword"
            />
            <Select
              :options="kindOptions"
              :value="state.kind"
              class="w-32"
              @change="onKindChange"
            />
            <Select
              v-if="state.tab === 'done'"
              :options="doneStatusOptions"
              :value="statusFilter"
              class="w-32"
              @change="onDoneStatusChange"
            />
            <button class="btn btn-sm btn-primary" type="submit">
              <i class="bi bi-search me-1"></i
              >{{ $t('finance-pages.applications.search') }}
            </button>
            <span class="text-muted tx-sm ms-auto">{{
              $t('finance-pages.applications.total', { total })
            }}</span>
          </div>
          <p class="text-muted tx-xs mb-0 mt-2">{{ tabHint }}</p>
        </div>
      </form>

      <div
        v-if="state.tab === 'todo'"
        class="alert alert-info py-2 px-3 mb-3"
        data-testid="review-occupancy"
      >
        <div class="fw-600">
          {{ $t('finance-pages.applications.occupancyLabel') }}：{{
            formatMoney(occupancyTotal)
          }}
        </div>
        <div class="tx-xs">
          {{ $t('finance-pages.applications.occupancyHint') }}
        </div>
      </div>
      <p v-else class="text-muted tx-sm mb-3">
        {{ $t('finance-pages.applications.stepChainHint') }}
      </p>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th
                  v-for="col in columns"
                  :key="col.key"
                  :style="col.width ? { width: `${col.width }px` } : undefined"
                  :class="
                    col.key === 'amount' || col.key === 'occurredOn'
                      ? 'oms-sortable'
                      : ''
                  "
                  @click="
                    col.key === 'amount' || col.key === 'occurredOn'
                      ? onTableChange(null, null, {
                          columnKey: col.key,
                          order:
                            rowSortOrder(col.key) === 'ascend'
                              ? 'descend'
                              : 'ascend',
                        })
                      : undefined
                  "
                >
                  {{ col.title }}
                  <i
                    v-if="rowSortOrder(col.key)"
                    class="bi"
                    :class="
                      rowSortOrder(col.key) === 'ascend'
                        ? 'bi-arrow-up'
                        : 'bi-arrow-down'
                    "
                  ></i>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in visibleRows" :key="row.id">
                <td>{{ row.orderNumber }}</td>
                <td>{{ row.customerName }}</td>
                <td>
                  {{
                    $t(
                      row.kind === 'receipt'
                        ? 'finance-pages.applications.kindReceipt'
                        : 'finance-pages.applications.kindPayment',
                    )
                  }}
                </td>
                <td>{{ row.lineName }}</td>
                <td>{{ formatMoney(asApplicationRow(row).amount) }}</td>
                <td>
                  {{
                    $t(PAYMENT_METHOD_LABEL_KEYS[asApplicationRow(row).method])
                  }}
                </td>
                <td>
                  <span
                    class="badge"
                    :style="{
                      backgroundColor:
                        APPLICATION_STATUS_TAG_COLORS[
                          asApplicationRow(row).status
                        ] || '#6b7280',
                    }"
                  >
                    {{
                      $t(
                        APPLICATION_STATUS_LABEL_KEYS[
                          asApplicationRow(row).status
                        ],
                      )
                    }}
                  </span>
                </td>
                <td>
                  <template
                    v-if="applicationStageLabelKey(asApplicationRow(row))"
                  >
                    <div>
                      {{ $t(applicationStageLabelKey(asApplicationRow(row))!) }}
                    </div>
                    <div class="text-muted tx-xs">
                      {{
                        $t('finance-pages.applications.stepChain', {
                          current: asApplicationRow(row).currentStep,
                          total: stepChainOf(asApplicationRow(row))?.total ?? 0,
                        })
                      }}
                    </div>
                  </template>
                  <span v-else class="text-muted">{{
                    $t('finance-pages.common.none')
                  }}</span>
                </td>
                <td>
                  {{
                    $t(applicantLabelKey(asApplicationRow(row), currentUserId))
                  }}
                </td>
                <td>{{ asApplicationRow(row).occurredOn }}</td>
                <td>
                  <Button
                    size="small"
                    type="link"
                    @click="openVoucher(asApplicationRow(row).id)"
                  >
                    {{ $t('finance-pages.applications.viewVoucher') }}
                  </Button>
                </td>
                <td>
                  <div class="d-flex flex-wrap gap-1">
                    <Button
                      v-for="action in applicationActions(
                        asApplicationRow(row),
                        permissions,
                        currentUserId,
                      )"
                      :key="action"
                      :danger="action === 'reject' || action === 'undo'"
                      size="small"
                      type="link"
                      @click="openDictation(action, asApplicationRow(row))"
                    >
                      {{ $t(APPLICATION_ACTION_LABEL_KEYS[action]) }}
                    </Button>
                    <span
                      v-if="
                        applicationActions(
                          asApplicationRow(row),
                          permissions,
                          currentUserId,
                        ).length === 0
                      "
                      class="text-muted tx-xs"
                    >
                      {{ $t('finance-pages.common.none') }}
                    </span>
                  </div>
                </td>
              </tr>
              <tr v-if="visibleRows.length === 0 && viewState !== 'loading'">
                <td colspan="12" class="text-center text-muted py-4">
                  <i class="bi bi-inbox me-2"></i>{{ emptyText }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <nav
        v-if="total > state.pageSize"
        class="d-flex justify-content-end mt-3"
        aria-label="review pagination"
      >
        <Pagination
          :current="state.page"
          :page-size="state.pageSize"
          :page-size-options="PAGE_SIZE_OPTIONS.map(String)"
          :total="total"
          @change="onPageChange"
        />
      </nav>

      <p class="mt-3 text-muted tx-sm">
        {{ $t('finance-pages.applications.stepChainHint') }}
      </p>
    </template>

    <Modal
      :footer="null"
      :open="voucherOpen"
      :title="$t('finance-pages.applications.voucherTitle')"
      @update:open="voucherOpen = $event"
    >
      <AttachmentPanel
        :can-write="true"
        :entity-id="voucherFor"
        entity-type="finance_voucher"
        @changed="load"
      />
    </Modal>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :confirm-loading="dictation.submitting"
      :ok-text="dictationTitle"
      :open="dictation.action !== null"
      :title="dictationTitle"
      @cancel="closeDictation"
      @ok="submitDictation"
    >
      <p class="mb-3 text-muted tx-sm">{{ dictationHint }}</p>
      <Textarea
        v-model:value="dictation.text"
        :maxlength="500"
        :placeholder="
          textRequired
            ? $t('finance-pages.applications.reasonPlaceholder')
            : $t('finance-pages.applications.reasonOptionalPlaceholder')
        "
        :rows="3"
        show-count
      />
      <div
        v-if="dictation.error"
        class="alert alert-danger mt-3"
        data-testid="review-action-error"
      >
        {{ dictation.error }}
      </div>
    </Modal>
  </div>
</template>
<style scoped>
.target-page .rv-tabs {
  display: inline-flex;
  padding: 3px;
  background: #f1f5f9;
  border-radius: 0.5rem;
}
.target-page .rv-tab {
  display: inline-flex;
  align-items: center;
  padding: 0.5rem 1.1rem;
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 0.78rem;
  font-weight: 600;
}
.target-page .rv-tab.active {
  color: #fff;
}
.target-page .rv-tab-todo.active {
  background: linear-gradient(135deg, #3b82f6, #2563eb);
}
.target-page .rv-tab-done.active {
  background: linear-gradient(135deg, #10b981, #059669);
}
.target-page .rv-tab-rejected.active {
  background: linear-gradient(135deg, #ef4444, #dc2626);
}
.target-page .rv-tab-badge {
  margin-left: 0.4rem;
  font-size: 0.65rem;
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
}
.target-page :deep(.ant-modal-body) {
  max-height: 68vh;
  overflow: auto;
}
</style>
