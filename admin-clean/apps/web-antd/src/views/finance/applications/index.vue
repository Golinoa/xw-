<script lang="ts" setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  type FinanceApplicationItem,
  type FinanceApplicationStatus,
  type PaymentMethod,
  type SortOrder,
} from '@erp/contracts';
import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { InputSearch, Select, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  amountClassOf,
  applicantLabelKey,
  APPLICATION_ACTION_LABEL_KEYS,
  APPLICATION_STATUS_LABEL_KEYS,
  APPLICATION_TAB_EMPTY_KEYS,
  APPLICATION_TAB_HINT_KEYS,
  APPLICATION_TAB_LABEL_KEYS,
  type ApplicationAction,
  applicationActions,
  type ApplicationTab,
  ARCHIVED_STATUS_FILTERS,
  FINANCE_APPLICATION_TABS,
  FLOW_STATE_CLASS,
  flowStepsOf,
  isApplicationKind,
  isApplicationTab,
  isArchivedStatus,
  type OrderGroup,
  orderGroupsOf,
  orderStatusOf,
  type OrderStatusTone,
  PAYMENT_METHOD_LABEL_KEYS,
  PAYMENT_METHODS_ORDER,
  signedAmountOf,
  submitterIdsOf,
  sumPendingAmount,
  tabStatus,
  typeBadgeClass,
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
/** 组织审批流是否放开自审；读不到配置时按关闭处理（与库函数默认一致）。 */
const allowSelfApproval = ref(false);

async function loadApprovalFlow(): Promise<void> {
  try {
    const flow = await authStore.api.call('getApprovalFlow');
    allowSelfApproval.value = Boolean(flow.allowSelfApproval);
  } catch {
    allowSelfApproval.value = false;
  }
}

const rows = ref<FinanceApplicationItem[]>([]);
const total = ref(0);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');

const state = reactive({
  doneStatus: 'approved' as FinanceApplicationStatus,
  kind: 'all' as 'all' | 'payment' | 'receipt',
  keyword: '',
  method: 'all' as 'all' | PaymentMethod,
  createdBy: '',
  order: 'desc' as SortOrder,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE as number,
  sort: SORT_FIELD as string,
  tab: 'todo' as ApplicationTab,
});
const keywordInput = ref('');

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
  const methodValue = firstQuery(route.query.method);
  state.method =
    methodValue &&
    (PAYMENT_METHODS_ORDER as readonly string[]).includes(methodValue)
      ? (methodValue as PaymentMethod)
      : 'all';
  state.createdBy = (firstQuery(route.query.createdBy) ?? '').slice(0, 64);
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
  if (state.method !== 'all') query.method = state.method;
  if (state.createdBy) query.createdBy = state.createdBy;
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
    ...(state.method === 'all' ? {} : { method: state.method }),
    ...(state.createdBy ? { createdBy: state.createdBy } : {}),
    ...(state.keyword ? { keyword: state.keyword } : {}),
  };
  try {
    const page = await authStore.api.call('listFinanceApplications', { body });
    if (seq !== requestSeq) return;
    rows.value = page.items;
    total.value = page.total;
    viewState.value = 'ready';
    void loadCounts();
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
  void loadApprovalFlow();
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

function onMethodChange(value: unknown): void {
  const method =
    typeof value === 'string' &&
    (PAYMENT_METHODS_ORDER as readonly string[]).includes(value)
      ? (value as PaymentMethod)
      : 'all';
  void applyState({ method, page: 1 });
}

function onSubmitterChange(value: unknown): void {
  void applyState({
    createdBy: typeof value === 'string' ? value.slice(0, 64) : '',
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

/* -------------------------------------------------------- 分组与展示 */

const groups = computed<OrderGroup[]>(() => orderGroupsOf(rows.value));
const groupCount = computed(() => groups.value.length);

/** 折叠只是本屏「先收起来」，不进 URL：换页或刷新回到全展开。 */
const collapsed = ref<Set<string>>(new Set());
function toggleGroup(orderId: string): void {
  const next = new Set(collapsed.value);
  if (next.has(orderId)) next.delete(orderId);
  else next.add(orderId);
  collapsed.value = next;
}

const SECTION_TONES: Record<ApplicationTab, string> = {
  done: 'rv-sec-green',
  rejected: 'rv-sec-red',
  todo: 'rv-sec-amber',
};
const SECTION_ICONS: Record<ApplicationTab, string> = {
  done: 'bi-check2-circle',
  rejected: 'bi-x-circle',
  todo: 'bi-hourglass-split',
};
const SECTION_LABEL_KEYS: Record<ApplicationTab, string> = {
  done: 'finance-pages.applications.sectionDone',
  rejected: 'finance-pages.applications.sectionRejected',
  todo: 'finance-pages.applications.sectionTodo',
};
const SECTION_BADGE_CLASSES: Record<ApplicationTab, string> = {
  done: 'rv-sec-badge-green',
  rejected: 'rv-sec-badge-red',
  todo: 'rv-sec-badge-amber',
};

const sectionTone = computed(() => SECTION_TONES[state.tab]);
const sectionIcon = computed(() => SECTION_ICONS[state.tab]);
const sectionLabel = computed(() => $t(SECTION_LABEL_KEYS[state.tab]));
const sectionBadgeClass = computed(() => SECTION_BADGE_CLASSES[state.tab]);

const ORDER_STATUS_LABEL_KEYS: Record<OrderStatusTone, string> = {
  approved: 'finance-pages.applications.orderStatusApproved',
  pending: 'finance-pages.applications.orderStatusPending',
  rejected: 'finance-pages.applications.orderStatusRejected',
};
const ORDER_STATUS_CLASSES: Record<OrderStatusTone, string> = {
  approved: 'badge-status badge-done',
  pending: 'badge-status badge-active',
  rejected: 'badge-status badge-rejected',
};

function groupStatusLabelKey(group: OrderGroup): string {
  return ORDER_STATUS_LABEL_KEYS[orderStatusOf(group)];
}
function groupStatusClass(group: OrderGroup): string {
  return ORDER_STATUS_CLASSES[orderStatusOf(group)];
}
function groupSummary(group: OrderGroup): string {
  return $t('finance-pages.applications.orderSummary', {
    payment: group.paymentCount,
    receipt: group.receiptCount,
  });
}

/** 卡头只报净额，行里带符号：收款 +、付款 −，与目标站一致。 */
function signedMoney(item: FinanceApplicationItem): string {
  const value = signedAmountOf(item);
  return `${value < 0 ? '-' : '+'}${formatMoney(Math.abs(value))}`;
}

function kindLabelKey(kind: FinanceApplicationItem['kind']): string {
  return kind === 'receipt'
    ? 'finance-pages.applications.kindReceipt'
    : 'finance-pages.applications.kindPayment';
}

function flowStepLabelKey(step: number): string {
  return step === 1
    ? 'finance-pages.applications.flowFinance'
    : 'finance-pages.applications.flowAdmin';
}

/** 目标站时间列是「10-02 16:24」这种紧凑写法，且按浏览者本地时区显示。 */
function shortTime(item: FinanceApplicationItem): string {
  const date = new Date(item.createdAt);
  if (Number.isNaN(date.getTime())) return item.occurredOn.slice(5);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const ACTION_BUTTON_CLASS: Record<ApplicationAction, string> = {
  approve: 'rv-btn rv-btn-approve',
  reject: 'rv-btn rv-btn-reject',
  undo: 'rv-btn rv-btn-confirm',
  withdraw: 'rv-btn rv-btn-confirm',
};
const ACTION_ICONS: Record<ApplicationAction, string> = {
  approve: 'bi-check2',
  reject: 'bi-x-circle',
  undo: 'bi-arrow-counterclockwise',
  withdraw: 'bi-arrow-counterclockwise',
};

const methodOptions = computed(() => [
  { label: $t('finance-pages.applications.methodAll'), value: 'all' },
  ...PAYMENT_METHODS_ORDER.map((value) => ({
    label: $t(PAYMENT_METHOD_LABEL_KEYS[value]),
    value,
  })),
]);

/**
 * 提交人下拉只能来自当前页数据：契约没有「本租户成员名单」这个读口，
 * profiles 也只有自读策略，拿不到同事姓名，所以除「你」之外标 id 前缀。
 */
const submitterOptions = computed(() => [
  { label: $t('finance-pages.applications.submitterAll'), value: '' },
  ...submitterIdsOf(rows.value).map((id) => ({
    label:
      id === currentUserId.value
        ? $t('finance-pages.applications.submitterYou')
        : $t('finance-pages.applications.submitterOther', {
            id: id.slice(0, 8),
          }),
    value: id,
  })),
]);

function onSortClick(key: 'amount' | 'occurredOn'): void {
  onTableChange(null, null, {
    columnKey: key,
    order: rowSortOrder(key) === 'ascend' ? 'descend' : 'ascend',
  });
}

/** 三个页签都要有数字，所以各查一次 total；只带 status，不带其它筛选。 */
const tabCounts = reactive<Record<ApplicationTab, number>>({
  done: 0,
  rejected: 0,
  todo: 0,
});
let countsSeq = 0;
async function loadCounts(): Promise<void> {
  if (!canRead.value) return;
  const seq = ++countsSeq;
  const results = await Promise.all(
    FINANCE_APPLICATION_TABS.map(async (tab) => {
      try {
        const page = await authStore.api.call('listFinanceApplications', {
          body: {
            order: 'desc' as SortOrder,
            page: 1,
            pageSize: DEFAULT_PAGE_SIZE,
            sort: SORT_FIELD,
            status: tabStatus(tab, state.doneStatus),
          },
        });
        return [tab, page.total] as const;
      } catch {
        // 数不出来就不报数：这里失败不该把整页拖进错误态。
        return [tab, 0] as const;
      }
    }),
  );
  if (seq !== countsSeq) return;
  for (const [tab, value] of results) tabCounts[tab] = value;
}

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
const textRequired = computed(
  () => dictation.action !== null && dictation.action !== 'approve',
);

/** 弹窗标题：与目标站 rvApproveModal / rvRejectModal 的两套标题一致。 */
const dictationDialogTitle = computed(() => {
  const action = dictation.action;
  if (action === 'approve') return $t('finance-pages.applications.approveTitle');
  if (action === 'reject') return $t('finance-pages.applications.rejectTitle');
  if (action === 'withdraw') return $t('finance-pages.applications.withdrawTitle');
  if (action === 'undo') return $t('finance-pages.applications.undoTitle');
  return '';
});

/** 目标站弹窗里那行「收款 ¥300.00」。 */
const dictationInfo = computed(() => {
  const target = dictation.target;
  if (!target) return '';
  return `${$t(kindLabelKey(target.kind))} ${formatMoney(target.amount)}`;
});

const dictationReasonInfo = computed(() => {
  const action = dictation.action;
  const info = dictationInfo.value;
  if (action === 'reject') return $t('finance-pages.applications.rejectInfo', { info });
  if (action === 'withdraw') return $t('finance-pages.applications.withdrawInfo', { info });
  if (action === 'undo') return $t('finance-pages.applications.undoInfo', { info });
  return '';
});

const dictationReasonLabel = computed(() => {
  const action = dictation.action;
  if (action === 'withdraw') return $t('finance-pages.applications.withdrawReasonLabel');
  if (action === 'undo') return $t('finance-pages.applications.undoReasonLabel');
  return $t('finance-pages.applications.reasonLabel');
});

const dictationPlaceholder = computed(() =>
  dictation.action === 'reject'
    ? $t('finance-pages.applications.rejectPlaceholder')
    : $t('finance-pages.applications.reasonPlaceholder'),
);

const dictationSubmitLabel = computed(() => {
  const action = dictation.action;
  if (action === 'approve') return $t('finance-pages.applications.confirmApprove');
  if (action === 'reject') return $t('finance-pages.applications.confirmReject');
  return dictationTitle.value;
});

const dictationSubmitClass = computed(() => {
  const action = dictation.action;
  if (action === 'approve') return 'btn-success';
  if (action === 'reject') return 'btn-danger';
  return 'btn-warning';
});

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

/** 与目标站一致：「查看」跳到订单详情，锚在收款/付款记录那一行。 */
function orderHref(row: FinanceApplicationItem): string {
  return `/orders?keyword=${encodeURIComponent(row.orderNumber)}&open=${row.orderId}`;
}

function openOrder(row: FinanceApplicationItem): void {
  void router.push({
    path: '/orders',
    query: { keyword: row.orderNumber, open: row.orderId },
  });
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
              <span class="badge rv-tab-badge">{{ tabCounts[tab.key] }}</span>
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
              :options="methodOptions"
              :value="state.method"
              class="w-40"
              @change="onMethodChange"
            />
            <Select
              :options="kindOptions"
              :value="state.kind"
              class="w-32"
              @change="onKindChange"
            />
            <Select
              :options="submitterOptions"
              :value="state.createdBy"
              class="w-40"
              option-filter-prop="label"
              show-search
              @change="onSubmitterChange"
            />
            <Select
              v-if="state.tab === 'done'"
              :options="doneStatusOptions"
              :value="state.doneStatus"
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

      <div v-if="groups.length === 0" class="card mb-3 oms-card">
        <div class="p-4 text-center text-muted tx-s" data-testid="review-empty">
          <i class="bi bi-inbox me-2"></i>{{ emptyText }}
        </div>
      </div>

      <div v-else class="card mb-3 oms-card" data-testid="review-groups">
        <div class="rv-section-hdr" :class="sectionTone">
          <i class="bi tx-base c-blue" :class="sectionIcon"></i>
          <span class="fw-600">{{ sectionLabel }}</span>
          <span class="badge" :class="sectionBadgeClass">
            {{
              $t('finance-pages.applications.orderCount', { count: groupCount })
            }}
          </span>
          <span
            v-if="state.tab === 'todo'"
            class="ms-auto tx-xs c-muted"
            data-testid="review-occupancy"
          >
            {{
              $t('finance-pages.applications.occupancyShort', {
                amount: formatMoney(occupancyTotal),
              })
            }}
          </span>
        </div>
        <div class="p-2">
          <div
            v-for="group in groups"
            :key="group.orderId"
            class="rv-order-card"
            data-testid="review-order-card"
          >
            <div class="rv-order-hdr" @click="toggleGroup(group.orderId)">
              <i
                class="bi rv-toggle"
                :class="
                  collapsed.has(group.orderId)
                    ? 'bi-chevron-right'
                    : 'bi-chevron-down'
                "
              ></i>
              <span class="badge tx-s fw-400" :class="groupStatusClass(group)">{{
                $t(groupStatusLabelKey(group))
              }}</span>
              <span class="fw-semibold c-blue tx-s">{{ group.orderNumber }}</span>
              <span class="fw-semibold tx-s">{{
                formatMoney(group.netAmount)
              }}</span>
              <span class="tx-s c-text">{{ group.customerName }}</span>
              <span class="rv-order-summary">{{ groupSummary(group) }}</span>
            </div>
            <div
              v-show="!collapsed.has(group.orderId)"
              class="rv-order-body"
              :id="`review-body-${group.orderId}`"
            >
              <div class="rv-sub-section">
                <div class="table-responsive">
                  <table
                    class="table oms-striped table-sm table-hover table-borderless rv-sub-table ov-trunc-row"
                  >
                    <thead>
                      <tr>
                        <th style="width: 4%">
                          {{ $t('finance-pages.applications.colKind') }}
                        </th>
                        <th
                          style="width: 10%"
                          class="oms-sortable"
                          @click="onSortClick('amount')"
                        >
                          {{ $t('finance-pages.applications.colAmount') }}
                          <i
                            v-if="rowSortOrder('amount')"
                            class="bi"
                            :class="
                              rowSortOrder('amount') === 'ascend'
                                ? 'bi-arrow-up'
                                : 'bi-arrow-down'
                            "
                          ></i>
                        </th>
                        <th style="width: 11%">
                          {{ $t('finance-pages.applications.colMethod') }}
                        </th>
                        <th style="width: 14%">
                          {{
                            $t('finance-pages.applications.colCustomerSupplier')
                          }}
                        </th>
                        <th style="width: 12%">
                          {{ $t('finance-pages.applications.colAuditStatus') }}
                        </th>
                        <th style="width: 19%">
                          {{ $t('finance-pages.applications.colPurpose') }}
                        </th>
                        <th style="width: 6%">
                          {{ $t('finance-pages.applications.colSubmitter') }}
                        </th>
                        <th
                          style="width: 8%"
                          class="oms-sortable"
                          @click="onSortClick('occurredOn')"
                        >
                          {{ $t('finance-pages.applications.colTime') }}
                          <i
                            v-if="rowSortOrder('occurredOn')"
                            class="bi"
                            :class="
                              rowSortOrder('occurredOn') === 'ascend'
                                ? 'bi-arrow-up'
                                : 'bi-arrow-down'
                            "
                          ></i>
                        </th>
                        <th style="width: 16%">
                          {{ $t('finance-pages.applications.colAction') }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in group.items" :key="row.id">
                        <td>
                          <span class="badge" :class="typeBadgeClass(row.kind)">{{
                            $t(kindLabelKey(row.kind))
                          }}</span>
                        </td>
                        <td class="fw-semibold" :class="amountClassOf(row.kind)">
                          {{ signedMoney(row) }}
                        </td>
                        <td class="tx-s">
                          {{ $t(PAYMENT_METHOD_LABEL_KEYS[row.method]) }}
                        </td>
                        <td class="tx-s">{{ row.customerName }}</td>
                        <td class="rv-flow-col tx-xs">
                          <template
                            v-for="(step, index) in flowStepsOf(row)"
                            :key="step.step"
                          >
                            <span :class="FLOW_STATE_CLASS[step.state]">
                              <i
                                v-if="step.state === 'current'"
                                class="bi bi-hourglass-split"
                              ></i>
                              {{ $t(flowStepLabelKey(step.step)) }}
                            </span>
                            <span v-if="index === 0" class="c-muted">&rarr;</span>
                          </template>
                        </td>
                        <td class="tx-xs c-muted">{{ row.lineName }}</td>
                        <td class="tx-s">
                          {{ $t(applicantLabelKey(row, currentUserId)) }}
                        </td>
                        <td class="tx-xs c-muted">{{ shortTime(row) }}</td>
                        <td>
                          <div class="d-flex flex-nowrap gap-1">
                            <a
                              class="rv-btn rv-btn-view"
                              :href="orderHref(row)"
                              @click.prevent="openOrder(row)"
                            >
                              <i class="bi bi-eye"></i>
                              {{
                                $t('finance-pages.applications.viewApplication')
                              }}
                            </a>
                            <button
                              v-for="action in applicationActions(
                                row,
                                permissions,
                                currentUserId,
                                allowSelfApproval,
                              )"
                              :key="action"
                              type="button"
                              :class="ACTION_BUTTON_CLASS[action]"
                              @click="openDictation(action, row)"
                            >
                              <i class="bi" :class="ACTION_ICONS[action]"></i>
                              {{ $t(APPLICATION_ACTION_LABEL_KEYS[action]) }}
                            </button>
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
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
    </template>

    <div
      v-if="dictation.action !== null"
      class="rv-modal-mask"
      data-testid="review-action-mask"
      @click.self="closeDictation"
    >
      <div
        v-if="dictation.action === 'approve'"
        class="rv-modal-card rv-modal-approve"
        role="dialog"
        aria-modal="true"
        data-testid="review-approve-modal"
      >
        <div class="rv-modal-body text-center">
          <div class="mb-3">
            <span class="rv-approve-icon"><i class="bi bi-check-lg"></i></span>
          </div>
          <h6 class="fw-bold mb-1">{{ dictationDialogTitle }}</h6>
          <p class="text-muted mb-1 tx-m" data-testid="review-approve-info">
            {{ dictationInfo }}
          </p>
          <p class="text-muted tx-xxs mb-0">
            {{
              $t('finance-pages.applications.approveTip', {
                order: dictation.target?.orderNumber ?? '',
              })
            }}
          </p>
        </div>
        <div class="rv-modal-footer justify-content-center">
          <button type="button" class="btn btn-sm btn-muted" @click="closeDictation">
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-success px-4"
            data-testid="review-confirm-approve"
            :disabled="dictation.submitting"
            @click="submitDictation"
          >
            {{
              dictation.submitting
                ? $t('finance-pages.applications.submitting')
                : dictationSubmitLabel
            }}
          </button>
        </div>
      </div>

      <div
        v-else
        class="rv-modal-card rv-modal-reason"
        role="dialog"
        aria-modal="true"
        data-testid="review-reason-modal"
      >
        <div class="rv-modal-header">
          <h6 class="fw-bold mb-0">
            <i
              class="bi me-2"
              :class="
                dictation.action === 'reject'
                  ? 'bi-x-circle c-danger'
                  : 'bi-arrow-counterclockwise c-warning'
              "
            ></i>
            {{ dictationDialogTitle }}
          </h6>
          <button type="button" class="btn-close" @click="closeDictation"></button>
        </div>
        <div class="rv-modal-body">
          <p class="text-muted tx-s" data-testid="review-reason-info">
            {{ dictationReasonInfo }}
          </p>
          <label class="form-label tx-s fw-500">
            {{ dictationReasonLabel }} <span class="text-danger">*</span>
          </label>
          <Textarea
            v-model:value="dictation.text"
            :maxlength="500"
            :placeholder="dictationPlaceholder"
            :rows="3"
            show-count
          />
          <div
            v-if="dictation.error"
            class="alert alert-danger mt-2 mb-0"
            data-testid="review-action-error"
          >
            {{ dictation.error }}
          </div>
        </div>
        <div class="rv-modal-footer">
          <button type="button" class="btn btn-sm btn-muted" @click="closeDictation">
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm px-4"
            :class="dictationSubmitClass"
            data-testid="review-confirm-reason"
            :disabled="dictation.submitting"
            @click="submitDictation"
          >
            {{
              dictation.submitting
                ? $t('finance-pages.applications.submitting')
                : dictationSubmitLabel
            }}
          </button>
        </div>
      </div>
    </div>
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
.target-page .rv-tab .badge {
  margin-left: 0.4rem;
  padding: 0.12em 0.5em;
  border-radius: 10px;
  font-size: 0.65rem;
  font-weight: 600;
}
.target-page .rv-tab-todo .badge {
  background: #eff6ff;
  color: #1d4ed8;
}
.target-page .rv-tab-done .badge {
  background: #d1fae5;
  color: #047857;
}
.target-page .rv-tab-rejected .badge {
  background: #fee2e2;
  color: #b91c1c;
}
.target-page .rv-tab.active .badge {
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
}
.target-page .rv-section-hdr {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.6rem 1rem;
  border-bottom: 1px solid #f1f5f9;
}
.target-page .rv-sec-amber {
  background: linear-gradient(135deg, #eff6ff, #dbeafe);
  border-bottom: 1px solid #bfdbfe;
}
.target-page .rv-sec-green {
  background: linear-gradient(135deg, #f0fdf4, #ecfdf5);
  border-bottom: 1px solid #bbf7d0;
}
.target-page .rv-sec-red {
  background: linear-gradient(135deg, #fef2f2, #fff5f5);
  border-bottom: 1px solid #fecaca;
}
.target-page .rv-sec-badge-amber {
  background: #bfdbfe;
  color: #1e40af;
  font-size: 0.65rem;
  font-weight: 500;
}
.target-page .rv-sec-badge-green {
  background: #bbf7d0;
  color: #065f46;
  font-size: 0.65rem;
  font-weight: 500;
}
.target-page .rv-sec-badge-red {
  background: #fecaca;
  color: #991b1b;
  font-size: 0.65rem;
  font-weight: 500;
}
.target-page .rv-type-bdg-green {
  background: #dcfce7;
  color: #166534;
  font-size: 0.65rem;
}
.target-page .rv-type-bdg-red {
  background: #fee2e2;
  color: #991b1b;
  font-size: 0.65rem;
}
.target-page .rv-order-card {
  margin-bottom: 0.6rem;
  overflow: hidden;
  background: #f5f7fa;
  border: 1px solid #e5e7eb;
  border-radius: 0.6rem;
  box-shadow: 0 1px 3px rgb(0 0 0 / 4%);
}
.target-page .rv-order-hdr {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.55rem 0.75rem;
  background: #f8fafc;
  cursor: pointer;
  user-select: none;
  transition: background 0.12s;
}
.target-page .rv-order-hdr:hover {
  background: #f0f4f8;
}
.target-page .rv-order-hdr .rv-toggle {
  flex-shrink: 0;
  font-size: 0.65rem;
  color: #94a3b8;
}
.target-page .rv-order-body {
  background: #f5f7fa;
  border-top: 1px solid #e5e7eb;
}
.target-page .rv-order-summary {
  margin-left: auto;
  font-size: 0.7rem;
  color: #94a3b8;
  white-space: nowrap;
}
.target-page .rv-sub-section {
  margin: 0.5rem;
  padding: 0.35rem;
  background: #fff;
  border-radius: 0.5rem;
  box-shadow: 0 1px 3px rgb(0 0 0 / 3%);
}
.target-page .rv-sub-table {
  width: 100%;
  min-width: 1100px;
  margin-bottom: 0;
  overflow: hidden;
  font-size: 0.78rem;
  border: 1px solid #e8ecf0;
  border-radius: 0.4rem;
  table-layout: fixed;
}
.target-page .rv-sub-table thead th {
  padding: 0.45rem 0.55rem;
  font-size: 0.7rem;
  font-weight: 600;
  color: #94a3b8;
  white-space: nowrap;
  background: transparent;
  border-bottom: 1px solid #e8ecf0;
}
.target-page .rv-sub-table td {
  padding: 0.45rem 0.55rem;
  vertical-align: middle;
  border-bottom: 1px solid #f1f5f9;
}
.target-page .rv-sub-table tbody tr:last-child td {
  border-bottom: none;
}
.target-page .rv-flow-col {
  line-height: 1.5;
  /* 目标站这一列会被 ov-trunc-row 截成「待财务审核 → 管理…」，
     两级审批状态是这一屏最该看清的东西，这里允许折行。 */
  white-space: normal !important;
}
.target-page .rv-flow-done {
  font-size: 0.68rem;
  color: #10b981;
}
.target-page .rv-flow-current {
  font-size: 0.68rem;
  color: #3b82f6;
}
.target-page .rv-flow-pending {
  font-size: 0.68rem;
  color: #cbd5e1;
}
.target-page .rv-flow-stopped {
  font-size: 0.68rem;
  color: #ef4444;
}
.target-page .rv-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 0.5rem;
  font-size: 0.7rem;
  line-height: 1;
  white-space: nowrap;
  border: 1px solid transparent;
  border-radius: 0.3rem;
  transition: all 0.12s;
}
.target-page .rv-btn:hover {
  filter: brightness(0.92);
  transform: translateY(-1px);
}
.target-page .rv-btn-view {
  color: #2563eb;
  text-decoration: none;
  background: #eff6ff;
  border-color: #bfdbfe;
}
.target-page .rv-btn-approve {
  color: #065f46;
  background: #ecfdf5;
  border-color: #a7f3d0;
}
.target-page .rv-btn-reject {
  color: #991b1b;
  background: #fef2f2;
  border-color: #fecaca;
}
.target-page .rv-btn-confirm {
  color: #1d4ed8;
  background: #eff6ff;
  border-color: #bfdbfe;
}
.target-page :deep(.ant-modal-body) {
  max-height: 68vh;
  overflow: auto;
}
.target-page .rv-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(15 23 42 / 45%);
}
.target-page .rv-modal-card {
  width: 340px;
  max-width: calc(100vw - 2rem);
  overflow: hidden;
  background: #fff;
  border-radius: 1rem;
  box-shadow: 0 20px 45px rgb(15 23 42 / 18%);
}
.target-page .rv-modal-body {
  padding: 1.25rem 1.25rem 0.5rem;
}
.target-page .rv-modal-header {
  display: flex;
  padding: 0.9rem 1rem 0;
  align-items: center;
  justify-content: space-between;
}
.target-page .rv-modal-footer {
  display: flex;
  gap: 0.5rem;
  padding: 0.75rem 1rem 1rem;
  justify-content: flex-end;
}
.target-page .rv-approve-icon {
  display: inline-flex;
  width: 44px;
  height: 44px;
  font-size: 1.4rem;
  color: #059669;
  align-items: center;
  justify-content: center;
  background: #ecfdf5;
  border-radius: 50%;
}
.target-page .btn-muted {
  color: #475569;
  background: #f1f5f9;
  border-color: #e2e8f0;
}
</style>
