<script lang="ts" setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  type FinanceApplicationActionItem,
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
import { InputSearch, message, Select, Textarea } from 'ant-design-vue';

import { setPendingReviewCount } from '#/layouts/review-badge';
import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from '#/views/trade/order/lookup-options';

import AttachmentPanel from '../attachment-panel.vue';
import {
  amountClassOf,
  APPLICATION_ACTION_LABEL_KEYS,
  APPLICATION_STATUS_LABEL_KEYS,
  APPLICATION_TAB_EMPTY_KEYS,
  APPLICATION_TAB_LABEL_KEYS,
  type ApplicationAction,
  applicationActions,
  type ApplicationTab,
  FINANCE_APPLICATION_TABS,
  isApplicationKind,
  isApplicationTab,
  isArchivedStatus,
  isTrashable,
  type OrderGroup,
  orderGroupsOf,
  orderStatusOf,
  type OrderStatusTone,
  PAYMENT_METHOD_LABEL_KEYS,
  PAYMENT_METHODS_ORDER,
  selectableIdsOf,
  selfApprovalBlocked,
  signedAmountOf,
  submitterIdsOf,
  submitterName,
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
const isAdmin = computed(() => authStore.currentOrganization?.role === 'admin');
/** 组织审批流是否放开全员自审；读不到配置时按关闭处理（与库函数默认一致）。 */
const allowSelfApproval = ref(false);
/** 组织审批流是否允许管理员自审；读不到配置时按默认打开处理（与库函数默认一致）。 */
const allowAdminSelfApproval = ref(true);

async function loadApprovalFlow(): Promise<void> {
  try {
    const flow = await authStore.api.call('getApprovalFlow');
    allowSelfApproval.value = Boolean(flow.allowSelfApproval);
    allowAdminSelfApproval.value = flow.allowAdminSelfApproval ?? true;
  } catch {
    allowSelfApproval.value = false;
    allowAdminSelfApproval.value = true;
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
  supplierId: '',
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
  state.supplierId = (firstQuery(route.query.supplierId) ?? '').slice(0, 64);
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
  if (state.supplierId) query.supplierId = state.supplierId;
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
  void loadSuppliers();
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

const TAB_ICONS: Record<ApplicationTab, string> = {
  todo: 'bi-list-check',
  done: 'bi-check-lg',
  rejected: 'bi-x-lg',
};

const TAB_DESC_KEYS: Record<ApplicationTab, string> = {
  done: 'finance-pages.applications.kpiDescDone',
  rejected: 'finance-pages.applications.kpiDescRejected',
  todo: 'finance-pages.applications.kpiDescTodo',
};

const tabItems = computed(() =>
  FINANCE_APPLICATION_TABS.map((tab) => ({
    key: tab,
    icon: TAB_ICONS[tab],
    label: $t(APPLICATION_TAB_LABEL_KEYS[tab]),
    desc: $t(TAB_DESC_KEYS[tab]),
  })),
);

const emptyText = computed(() => $t(APPLICATION_TAB_EMPTY_KEYS[state.tab]));

const kindOptions = computed(() => [
  { label: $t('finance-pages.applications.kindAll'), value: 'all' },
  { label: $t('finance-pages.applications.kindReceipt'), value: 'receipt' },
  { label: $t('finance-pages.applications.kindPayment'), value: 'payment' },
]);

/* -------------------------------------------------------- 分组与展示 */

const groups = computed<OrderGroup[]>(() => orderGroupsOf(rows.value));

/** 折叠只是本屏「先收起来」，不进 URL：换页或刷新回到全展开。 */
const collapsed = ref<Set<string>>(new Set());
function toggleGroup(orderId: string): void {
  const next = new Set(collapsed.value);
  if (next.has(orderId)) next.delete(orderId);
  else next.add(orderId);
  collapsed.value = next;
}

const SECTION_LABEL_KEYS: Record<ApplicationTab, string> = {
  done: 'finance-pages.applications.sectionDone',
  rejected: 'finance-pages.applications.sectionRejected',
  todo: 'finance-pages.applications.sectionTodo',
};

const sectionLabel = computed(() => $t(SECTION_LABEL_KEYS[state.tab]));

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

/** 抽屉里的审核进度显示到日期，和订单详情的时间格式一致。 */
function fullTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 16).replace('T', ' ');
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const ACTION_ICONS: Record<ApplicationAction, string> = {
  approve: 'bi-check2',
  reject: 'bi-x-circle',
  undo: 'bi-arrow-counterclockwise',
  withdraw: 'bi-arrow-counterclockwise',
  resubmit: 'bi-arrow-repeat',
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

/* -------------------------------------------------- 供应商 / 复核 / 状态 */

/** 地接导游结算与退款审核区块：本仓后端尚无对应单据读口，只渲染空态，不造假数据。 */
const guideRows = ref<readonly unknown[]>([]);

const supplierOptions = ref<Array<{ label: string; value: string }>>([]);
const supplierLookupWarning = ref('');
/** 供应商下拉的请求序号：重复触发时，慢返回的旧响应不能覆盖新一轮的选项与提示。 */
let supplierLookupSeq = 0;

async function loadSuppliers(): Promise<void> {
  const seq = ++supplierLookupSeq;
  if (!canRead.value) return;
  const allOption = { label: $t('finance-pages.applications.supplierAll'), value: '' };
  supplierLookupWarning.value = '';
  try {
    // 供应商可能超过一页 100 家：逐页拉全，配合 Select 的 option-filter-prop="label"
    // 做本地中文名过滤，第 101 家及以后也能筛到。
    const result = await fetchAllPagesDetailed((page, pageSize) =>
      authStore.api.call('listSuppliers', {
        body: { order: 'asc' as SortOrder, page, pageSize, sort: 'name' },
      }),
    );
    if (seq !== supplierLookupSeq) return;
    supplierOptions.value = [
      allOption,
      ...result.items.map((item) => ({ label: item.name, value: item.id })),
    ];
    if (result.truncated) {
      supplierLookupWarning.value = $t(
        lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
        { count: result.items.length },
      );
    }
  } catch (error_) {
    if (seq !== supplierLookupSeq) return;
    const partial = partialItemsOf<{ id: string; name: string }>(error_);
    if (partial.length > 0) {
      supplierOptions.value = [
        allOption,
        ...partial.map((item) => ({ label: item.name, value: item.id })),
      ];
    } else if (supplierOptions.value.length === 0) {
      supplierOptions.value = [allOption];
    }
    supplierLookupWarning.value = $t('shell.common.lookupPartialFailed', {
      count: partial.length,
    });
  }
}

function onSupplierChange(value: unknown): void {
  void applyState({
    page: 1,
    supplierId: typeof value === 'string' ? value.slice(0, 64) : '',
  });
}

function resetFilters(): void {
  keywordInput.value = '';
  void applyState({
    createdBy: '',
    kind: 'all',
    keyword: '',
    method: 'all',
    page: 1,
    supplierId: '',
  });
}

/** 复核按钮只在「当前登录人此刻真的能批这一级」时出现，判定仍以服务端为准。 */
function canReview(row: FinanceApplicationItem): boolean {
  return applicationActions(
    row,
    permissions.value,
    currentUserId.value,
    allowSelfApproval.value,
    allowAdminSelfApproval.value,
    isAdmin.value,
  ).includes('approve');
}

/** 自己提交、有待审权限却被自审开关挡住：行内给提示与审批设置入口，而不是让按钮消失。 */
function isSelfApprovalBlocked(row: FinanceApplicationItem): boolean {
  return selfApprovalBlocked(
    row,
    permissions.value,
    currentUserId.value,
    allowSelfApproval.value,
    allowAdminSelfApproval.value,
    isAdmin.value,
  );
}

/** 目标站每行只露一个「审核」；驳回降级成同排图标按钮，撤回/撤销终审仍走文字按钮。 */
function visibleSecondaryActions(row: FinanceApplicationItem): ApplicationAction[] {
  const actions = secondaryActions(row);
  return canReview(row) ? actions.filter((action) => action === 'reject') : actions;
}

function secondaryActions(row: FinanceApplicationItem): ApplicationAction[] {
  return applicationActions(
    row,
    permissions.value,
    currentUserId.value,
    allowSelfApproval.value,
    allowAdminSelfApproval.value,
    isAdmin.value,
  ).filter(
    (action) => action !== 'approve',
  );
}

const STATUS_PILL_LABELS: Record<string, string> = {
  approved: 'rv-status-approved',
  pending: 'rv-status-pending',
  rejected: 'rv-status-rejected',
  withdrawn: 'rv-status-withdrawn',
};

const STATUS_PILL_ICONS: Record<string, string> = {
  approved: 'bi-check-circle',
  pending: 'bi-hourglass-split',
  rejected: 'bi-x-circle',
  withdrawn: 'bi-arrow-counterclockwise',
};

function statusPillLabelKey(row: FinanceApplicationItem): string {
  return row.status === 'pending'
    ? flowStepLabelKey(row.currentStep)
    : APPLICATION_STATUS_LABEL_KEYS[row.status];
}

function statusPillIcon(row: FinanceApplicationItem): string {
  return STATUS_PILL_ICONS[row.status] ?? 'bi-hourglass-split';
}

function statusPillClass(row: FinanceApplicationItem): string {
  return STATUS_PILL_LABELS[row.status] ?? 'rv-status-pending';
}

const ORDER_STATUS_TEXT_KEYS: Record<string, string> = {
  active: 'finance-pages.applications.orderStatusActive',
  booking: 'finance-pages.applications.orderStatusBooking',
  cancelled: 'finance-pages.applications.orderStatusCancelled',
  completed: 'finance-pages.applications.orderStatusCompleted',
};

function groupBadgeLabel(group: OrderGroup): string {
  const status = group.items[0]?.orderStatus;
  const key = status ? ORDER_STATUS_TEXT_KEYS[status] : undefined;
  return key ? $t(key) : $t(groupStatusLabelKey(group));
}

function groupBadgeClass(group: OrderGroup): string {
  const status = group.items[0]?.orderStatus;
  return status ? `rv-order-status-${status}` : groupStatusClass(group);
}

/** 收款看客户、付款看供应商；供应商名由后端经应付行带出。 */
function partyNameOf(row: FinanceApplicationItem): string {
  return row.kind === 'payment'
    ? (row.supplierName ?? row.customerName)
    : row.customerName;
}

function groupLineName(group: OrderGroup): string {
  return group.items[0]?.lineName ?? '';
}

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
  // 侧栏角标与「待我处理」页签同源：审核数据每次刷新（含审批/驳回后的重新加载）都同步角标。
  setPendingReviewCount(tabCounts.todo);}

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

const canWrite = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_WRITE));

/**
 * 勾选删除（对齐目标站：列表页勾选 + 批量删除，删除进回收站）。
 *
 * 选择集按 id 存，不存行对象：删除之后行就没了，存对象会让「已选 3 条」在刷新后
 * 变成三条已经不存在的幽灵记录。刷新后按当前列表求交集，不存在的一律丢弃。
 */
const selectedIds = ref<string[]>([]);
const trashDialogOpen = ref(false);
const trashSubmitting = ref(false);
const trashError = ref('');

const selectedCount = computed(() => selectedIds.value.length);

function isSelected(row: FinanceApplicationItem): boolean {
  return selectedIds.value.includes(row.id);
}

function rowSelectable(row: FinanceApplicationItem): boolean {
  return canWrite.value && isTrashable(row);
}

function toggleRow(row: FinanceApplicationItem, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const next = selectedIds.value.filter((id) => id !== row.id);
  selectedIds.value = checked ? [...next, row.id] : next;
}

function groupSelected(group: OrderGroup): boolean {
  const selectable = selectableIdsOf(group.items);
  return selectable.length > 0 && selectable.every((id) => selectedIds.value.includes(id));
}

function toggleGroupSelection(group: OrderGroup, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const ids = selectableIdsOf(group.items);
  if (checked) {
    selectedIds.value = [...new Set([...selectedIds.value, ...ids])];
    return;
  }
  selectedIds.value = selectedIds.value.filter((id) => !ids.includes(id));
}

function clearSelection(): void {
  selectedIds.value = [];
}

function openTrashDialog(): void {
  if (selectedIds.value.length === 0) return;
  trashError.value = '';
  trashDialogOpen.value = true;
}

async function confirmTrash(): Promise<void> {
  if (trashSubmitting.value || selectedIds.value.length === 0) return;
  trashSubmitting.value = true;
  trashError.value = '';
  try {
    await authStore.api.call('batchFinanceApplications', {
      body: { action: 'delete', ids: [...selectedIds.value] },
    });
    trashDialogOpen.value = false;
    clearSelection();
    await load();
  } catch (error_) {
    trashError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.applications.deleteFailed');
  } finally {
    trashSubmitting.value = false;
  }
}

function openTrash(): void {
  void router.push('/review/trash');
}

function openOrder(row: FinanceApplicationItem): void {
  void router.push({
    path: '/orders',
    query: { keyword: row.orderNumber, open: row.orderId },
  });
}
/* ------------------------------------------------- 审核详情抽屉 */

/**
 * 抽屉的数据来自服务端 detail：审核进度要看真实轨迹，驳回原因要看审核人写下的原文，
 * 行上的列表项只是快照，不能拿它冒充详情。
 */
interface DetailState {
  open: boolean;
  loading: boolean;
  error: string;
  item: FinanceApplicationItem | null;
  actions: FinanceApplicationActionItem[];
  method: PaymentMethod;
  referenceNo: string;
  remark: string;
  voucherUrl: string;
  resubmitting: boolean;
  resubmitError: string;
}

const detail = reactive<DetailState>({
  open: false,
  loading: false,
  error: '',
  item: null,
  actions: [],
  method: 'bank',
  referenceNo: '',
  remark: '',
  voucherUrl: '',
  resubmitting: false,
  resubmitError: '',
});

const detailTitleKey = computed(() =>
  detail.item?.kind === 'payment'
    ? 'finance-pages.applications.detailTitlePayment'
    : 'finance-pages.applications.detailTitleReceipt',
);

/** 只有被驳回的申请能改资料重提；其余状态抽屉是只读核对视图。 */
const detailEditable = computed(() => detail.item?.status === 'rejected');

const rejectReason = computed(() => {
  for (let index = detail.actions.length - 1; index >= 0; index -= 1) {
    const action = detail.actions[index];
    if (action && action.action === 'reject') return action.opinion ?? '';
  }
  return '';
});

function detailErrorMessage(error_: unknown): string {
  return error_ instanceof ApiClientError
    ? error_.message
    : $t('finance-pages.applications.loadFailed');
}

async function openDetail(row: FinanceApplicationItem): Promise<void> {
  detail.open = true;
  detail.loading = true;
  detail.error = '';
  detail.resubmitError = '';
  detail.item = row;
  detail.actions = [];
  detail.method = row.method;
  detail.referenceNo = row.referenceNo ?? '';
  detail.remark = row.remark ?? '';
  detail.voucherUrl = row.voucherUrl ?? '';
  try {
    const response = await authStore.api.call('getFinanceApplication', {
      params: { applicationId: row.id },
    });
    detail.item = response.application;
    detail.actions = response.actions;
    detail.method = response.application.method;
    detail.referenceNo = response.application.referenceNo ?? '';
    detail.remark = response.application.remark ?? '';
    detail.voucherUrl = response.application.voucherUrl ?? '';
  } catch (error_) {
    detail.error = detailErrorMessage(error_);
  } finally {
    detail.loading = false;
  }
}


/** 抽屉里的重提按钮：状态必须是已驳回，且这一行本身就允许重提（本人或有财务写权限）。 */
const detailCanResubmit = computed(() => {
  const row = detail.item;
  if (!row) return false;
  return applicationActions(
    row,
    permissions.value,
    currentUserId.value,
    allowSelfApproval.value,
    allowAdminSelfApproval.value,
    isAdmin.value,
  ).includes('resubmit');
});
/** 只把改动过的字段发出去：服务端 coalesce 保留未传项，传空串才是清空。 */
async function submitResubmit(): Promise<void> {
  const row = detail.item;
  if (!row || detail.resubmitting) return;
  detail.resubmitting = true;
  detail.resubmitError = '';
  try {
    const body: Record<string, unknown> = { version: row.version };
    if (detail.method !== row.method) body.method = detail.method;
    if (detail.referenceNo.trim() !== (row.referenceNo ?? ''))
      body.referenceNo = detail.referenceNo.trim();
    if (detail.remark.trim() !== (row.remark ?? '')) body.remark = detail.remark.trim();
    if (detail.voucherUrl.trim() !== (row.voucherUrl ?? ''))
      body.voucherUrl = detail.voucherUrl.trim();
    await authStore.api.call('resubmitFinanceApplication', {
      params: { applicationId: row.id },
      body,
    });
    message.success($t('finance-pages.applications.resubmitted'));
    detail.open = false;
    await load();
    void loadCounts();
  } catch (error_) {
    detail.resubmitError =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.applications.resubmitFailed');
  } finally {
    detail.resubmitting = false;
  }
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
      <div v-if="canRead" class="d-flex gap-2">
        <button
          v-if="canWrite"
          type="button"
          class="rv-btn-outline"
          data-testid="review-trash-link"
          @click="openTrash"
        >
          <i class="bi bi-trash3 me-1"></i
          >{{ $t('finance-pages.applications.trashLink') }}
        </button>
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

      <div class="rv-kpi-row">
        <button
          v-for="card in tabItems"
          :key="card.key"
          type="button"
          class="rv-kpi"
          :class="[`rv-kpi-${card.key}`, state.tab === card.key ? 'active' : '']"
          role="tab"
          :aria-selected="state.tab === card.key"
          :data-testid="`review-kpi-${card.key}`"
          @click="onTabChange(card.key)"
        >
          <span class="rv-kpi-icon"><i class="bi" :class="card.icon"></i></span>
          <span class="rv-kpi-main">
            <span class="rv-kpi-title">{{ card.label }}</span>
            <span class="rv-kpi-value"
              >{{ tabCounts[card.key]
              }}<span class="rv-kpi-unit">{{ $t('finance-pages.applications.kpiUnit') }}</span></span
            >
            <span class="rv-kpi-desc">{{ card.desc }}</span>
          </span>
          <i
            class="bi rv-kpi-mark"
            :class="
              state.tab === card.key
                ? 'bi-check-circle-fill'
                : 'bi-chevron-right'
            "
          ></i>
        </button>
      </div>

      <form class="rv-filter-card" @submit.prevent="submitKeyword">
        <div class="rv-filter-bar">
          <InputSearch
            v-model:value="keywordInput"
            allow-clear
            class="rv-filter-keyword"
            :maxlength="100"
            :placeholder="$t('finance-pages.applications.keywordPlaceholder')"
            @search="submitKeyword"
          />
          <Select
            :options="methodOptions"
            :value="state.method"
            class="rv-filter-select"
            @change="onMethodChange"
          />
          <Select
            v-model:value="state.supplierId"
            :options="supplierOptions"
            class="rv-filter-select"
            option-filter-prop="label"
            show-search
            @change="onSupplierChange"
          />
          <Select
            :options="kindOptions"
            :value="state.kind"
            class="rv-filter-select"
            @change="onKindChange"
          />
          <Select
            :options="submitterOptions"
            :value="state.createdBy"
            class="rv-filter-select"
            option-filter-prop="label"
            show-search
            @change="onSubmitterChange"
          />
          <button class="btn rv-btn-query" type="submit">
            <i class="bi bi-search me-1"></i
            >{{ $t('finance-pages.applications.query') }}
          </button>
          <button class="btn rv-btn-reset" type="button" @click="resetFilters">
            <i class="bi bi-arrow-clockwise me-1"></i
            >{{ $t('finance-pages.applications.reset') }}
          </button>
        </div>
      </form>

      <div
        v-if="supplierLookupWarning"
        class="alert alert-warning py-2 d-flex align-items-center gap-2"
        role="alert"
      >
        <span>{{ supplierLookupWarning }}</span>
        <button class="btn btn-sm btn-link p-0" type="button" @click="loadSuppliers">
          {{ $t('shell.common.retry') }}
        </button>
      </div>

      <div v-if="selectedCount > 0" class="rv-batch-bar" data-testid="review-batch-bar">
        <span class="rv-batch-count">{{
          $t('finance-pages.applications.selectedCount', { count: selectedCount })
        }}</span>
        <button
          type="button"
          class="btn btn-sm rv-btn-danger"
          data-testid="review-batch-delete"
          @click="openTrashDialog"
        >
          <i class="bi bi-trash3 me-1"></i
          >{{ $t('finance-pages.applications.batchDelete') }}
        </button>
        <button
          type="button"
          class="btn btn-sm rv-btn-reset"
          data-testid="review-batch-cancel"
          @click="clearSelection"
        >
          {{ $t('finance-pages.applications.batchCancel') }}
        </button>
      </div>

      <div v-if="groups.length === 0" class="card mb-3 oms-card">
        <div class="p-4 text-center text-muted tx-s" data-testid="review-empty">
          <i class="bi bi-inbox me-2"></i>{{ emptyText }}
        </div>
      </div>

      <div v-else class="rv-section" data-testid="review-groups">
        <div class="rv-section-hdr">
          <span class="rv-section-title">{{ sectionLabel }}</span>
          <span class="rv-section-count" data-testid="review-section-count">{{
            $t('finance-pages.applications.itemCount', { count: total })
          }}</span>
        </div>
        <div class="rv-group-list">
          <div
            v-for="group in groups"
            :key="group.orderId"
            class="rv-order-card"
            data-testid="review-order-card"
          >
            <div class="rv-order-hdr" @click="toggleGroup(group.orderId)">
              <span class="rv-toggle" :class="{ collapsed: collapsed.has(group.orderId) }">
                <i
                  class="bi"
                  :class="
                    collapsed.has(group.orderId)
                      ? 'bi-chevron-right'
                      : 'bi-chevron-down'
                  "
                ></i>
              </span>
              <span class="rv-order-no-label">{{ $t('finance-pages.applications.orderNoLabel') }}</span>
              <button type="button" class="rv-order-no" @click.stop="openOrder(group.items[0]!)">
                {{ group.orderNumber }}
              </button>
              <span class="badge rv-order-status" :class="groupBadgeClass(group)">{{
                groupBadgeLabel(group)
              }}</span>
              <span class="rv-order-customer">
                <i class="bi bi-person"></i>
                {{ group.customerName }}<template v-if="groupLineName(group)"
                  ><span class="rv-dot">·</span>{{ groupLineName(group) }}</template
                >
              </span>
              <span class="rv-order-amount">
                <span class="rv-order-amount-label">{{ $t('finance-pages.applications.orderAmountLabel') }}</span>
                <span class="rv-order-amount-value">{{ formatMoney(group.netAmount) }}</span>
              </span>
              <span class="rv-chip rv-chip-in">{{ $t('finance-pages.applications.receiptChip', { count: group.receiptCount }) }}</span>
              <span class="rv-chip rv-chip-out">{{ $t('finance-pages.applications.paymentChip', { count: group.paymentCount }) }}</span>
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
                        <th style="width: 3%">
                          <input
                            v-if="canWrite"
                            type="checkbox"
                            class="rv-row-check"
                            :checked="groupSelected(group)"
                            :aria-label="$t('finance-pages.applications.selectGroup')"
                            @change="toggleGroupSelection(group, $event)"
                          />
                        </th>
                        <th style="width: 5%">
                          {{ $t('finance-pages.applications.colKind') }}
                        </th>
                        <th
                          style="width: 9%"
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
                        <th style="width: 9%">
                          {{ $t('finance-pages.applications.colMethod') }}
                        </th>
                        <th style="width: 12%">
                          {{
                            $t('finance-pages.applications.colCustomerSupplier')
                          }}
                        </th>
                        <th style="width: 12%">
                          {{ $t('finance-pages.applications.colAuditStatus') }}
                        </th>
                        <th style="width: 15%">
                          {{ $t('finance-pages.applications.colPurpose') }}
                        </th>
                        <th style="width: 7%">
                          {{ $t('finance-pages.applications.colSubmitter') }}
                        </th>
                        <th
                          style="width: 7%"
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
                        <th style="width: 21%">
                          {{ $t('finance-pages.applications.colAction') }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in group.items" :key="row.id">
                        <td>
                          <input
                            v-if="rowSelectable(row)"
                            type="checkbox"
                            class="rv-row-check"
                            :checked="isSelected(row)"
                            :aria-label="`${row.orderNumber} ${signedMoney(row)}`"
                            data-testid="review-row-check"
                            @change="toggleRow(row, $event)"
                          />
                        </td>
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
                        <td class="tx-s">{{ partyNameOf(row) }}</td>
                        <td>
                          <span class="rv-status-pill" :class="statusPillClass(row)">
                            <i class="bi" :class="statusPillIcon(row)"></i>
                            {{ $t(statusPillLabelKey(row)) }}
                          </span>
                        </td>
                        <td class="tx-xs c-muted">{{ row.lineName }}</td>
                        <td class="tx-s">{{ submitterName(row) }}</td>
                        <td class="tx-xs c-muted">{{ shortTime(row) }}</td>
                        <td class="rv-col-action">
                          <button
                            type="button"
                            class="rv-btn rv-btn-view"
                            data-testid="review-row-view"
                            @click="openDetail(row)"
                          >
                            <i class="bi bi-eye me-1"></i
                            >{{ $t('finance-pages.applications.viewAction') }}
                          </button>
                          <button
                            v-if="canReview(row)"
                            type="button"
                            class="rv-btn-review"
                            data-testid="review-row-review"
                            @click="openDictation('approve', row)"
                          >
                            <i class="bi bi-shield-check me-1"></i
                            >{{ $t('finance-pages.applications.reviewAction') }}
                          </button>
                          <span
                            v-else-if="isSelfApprovalBlocked(row)"
                            class="rv-self-approval-hint d-inline-flex flex-wrap align-items-center gap-1 tx-xs c-muted"
                            data-testid="review-self-approval-blocked"
                          >
                            {{ $t('finance-pages.applications.selfApprovalBlocked') }}
                            <router-link
                              class="rv-self-approval-link"
                              data-testid="review-self-approval-settings-link"
                              to="/settings/approval"
                            >
                              {{ $t('finance-pages.applications.selfApprovalSettingsLink') }}
                            </router-link>
                          </span>
                          <button
                            v-for="action in visibleSecondaryActions(row)"
                            :key="action"
                            type="button"
                            class="rv-btn-ghost"
                            :class="{ 'rv-btn-ghost-icon': canReview(row) }"
                            :aria-label="$t(APPLICATION_ACTION_LABEL_KEYS[action])"
                            :title="$t(APPLICATION_ACTION_LABEL_KEYS[action])"
                            @click="openDictation(action, row)"
                          >
                            <i class="bi" :class="ACTION_ICONS[action]"></i>
                            <span v-if="!canReview(row)">{{
                              $t(APPLICATION_ACTION_LABEL_KEYS[action])
                            }}</span>
                          </button>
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

      <div class="card rv-guide-card" data-testid="review-guide-section">
        <div class="rv-guide-hdr">
          <span class="rv-guide-title">{{
            $t('finance-pages.applications.guideSectionTitle')
          }}</span>
          <span class="rv-guide-count">{{ guideRows.length }}</span>
        </div>
        <div class="table-responsive">
          <table class="table table-sm table-borderless rv-guide-table">
            <thead>
              <tr>
                <th style="width: 9%">{{ $t('finance-pages.applications.guideColVoucher') }}</th>
                <th style="width: 10%">{{ $t('finance-pages.applications.guideColOrder') }}</th>
                <th style="width: 10%">{{ $t('finance-pages.applications.guideColGuide') }}</th>
                <th style="width: 8%">{{ $t('finance-pages.applications.guideColAmount') }}</th>
                <th style="width: 9%">{{ $t('finance-pages.applications.guideColDate') }}</th>
                <th style="width: 10%">{{ $t('finance-pages.applications.guideColAccount') }}</th>
                <th style="width: 18%">{{ $t('finance-pages.applications.guideColRemark') }}</th>
                <th style="width: 7%">{{ $t('finance-pages.applications.guideColAttachment') }}</th>
                <th style="width: 8%">{{ $t('finance-pages.applications.guideColStatus') }}</th>
                <th style="width: 11%">{{ $t('finance-pages.applications.guideColAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="guideRows.length === 0">
                <td colspan="10" class="rv-guide-empty">
                  {{ $t('finance-pages.applications.guideEmpty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <div
      v-if="detail.open"
      class="rv-modal-mask rv-drawer-mask"
      data-testid="review-detail-mask"
      @click.self="detail.open = false"
    >
      <div
        class="rv-drawer"
        role="dialog"
        aria-modal="true"
        data-testid="review-detail-drawer"
      >
        <div class="rv-drawer-hdr">
          <h6 class="fw-bold mb-0">
            <i class="bi bi-receipt me-2 c-blue"></i>{{ $t(detailTitleKey) }}
          </h6>
          <button type="button" class="btn-close" @click="detail.open = false"></button>
        </div>
        <div class="rv-drawer-body">
          <p v-if="detail.loading" class="text-muted tx-s">
            {{ $t('finance-pages.applications.detailLoading') }}
          </p>
          <div
            v-if="detail.error"
            class="alert alert-danger py-2 tx-s"
            data-testid="review-detail-error"
          >
            {{ detail.error }}
          </div>

          <section v-if="detail.item" class="rv-drawer-sec">
            <div class="rv-drawer-sec-title">
              {{ $t('finance-pages.applications.detailProgress') }}
            </div>
            <ul class="rv-timeline">
              <li class="rv-timeline-item">
                <span class="rv-timeline-dot rv-timeline-done"></span>
                <div>
                  <div class="fw-500 tx-s">
                    {{ $t('finance-pages.applications.detailSubmitStep') }}
                  </div>
                  <div class="tx-xxs c-muted">
                    {{ submitterName(detail.item) }} · {{ fullTime(detail.item.createdAt) }}
                  </div>
                </div>
              </li>
              <li
                v-for="action in detail.actions"
                :key="action.id"
                class="rv-timeline-item"
              >
                <span
                  class="rv-timeline-dot"
                  :class="action.action === 'reject' ? 'rv-timeline-reject' : 'rv-timeline-done'"
                ></span>
                <div>
                  <div class="fw-500 tx-s">
                    {{ $t(APPLICATION_ACTION_LABEL_KEYS[action.action]) }}
                  </div>
                  <div class="tx-xxs c-muted">{{ fullTime(action.createdAt) }}</div>
                  <div v-if="action.opinion" class="tx-xs c-muted">
                    {{ action.opinion }}
                  </div>
                </div>
              </li>
            </ul>
          </section>

          <section v-if="detail.item" class="rv-drawer-sec">
            <div class="rv-drawer-sec-title">
              {{ $t('finance-pages.applications.detailOrder') }}
            </div>
            <div class="rv-field">
              <span>{{ $t('finance-pages.applications.detailFieldOrderNo') }}</span>
              <span class="fw-500">{{ detail.item.orderNumber }}</span>
            </div>
            <div class="rv-field">
              <span>{{ $t('finance-pages.applications.detailFieldCustomer') }}</span>
              <span>{{ detail.item.customerName }}</span>
            </div>
            <div class="rv-field">
              <span>{{ $t('finance-pages.applications.detailFieldLine') }}</span>
              <span>{{ detail.item.lineName }}</span>
            </div>
            <div class="rv-field">
              <span>{{ $t('finance-pages.applications.detailFieldAmount') }}</span>
              <span class="fw-semibold">{{ formatMoney(detail.item.amount) }}</span>
            </div>
          </section>

          <section v-if="detail.item" class="rv-drawer-sec">
            <div class="rv-drawer-sec-title">
              {{ $t('finance-pages.applications.detailPayment') }}
            </div>
            <label class="rv-field-label">
              {{ $t('finance-pages.applications.detailMethod') }}
            </label>
            <Select
              v-model:value="detail.method"
              class="w-100"
              size="small"
              :disabled="!detailEditable"
              :options="
                PAYMENT_METHODS_ORDER.map((method) => ({
                  label: $t(PAYMENT_METHOD_LABEL_KEYS[method]),
                  value: method,
                }))
              "
            />
            <label class="rv-field-label mt-2">
              {{ $t('finance-pages.applications.detailReferenceNo') }}
            </label>
            <input
              v-model="detail.referenceNo"
              class="form-control form-control-sm"
              :disabled="!detailEditable"
              maxlength="64"
            />
            <label class="rv-field-label mt-2">
              {{ $t('finance-pages.applications.detailRemark') }}
            </label>
            <p class="form-control-plaintext tx-s mb-0">{{ detail.item.remark || '—' }}</p>
            <label class="rv-field-label mt-2">
              {{ $t('finance-pages.applications.detailReply') }}
            </label>
            <textarea
              v-model="detail.remark"
              class="form-control form-control-sm"
              data-testid="review-detail-reply"
              rows="2"
              maxlength="500"
              :disabled="!detailEditable"
              :placeholder="$t('finance-pages.applications.detailReplyPlaceholder')"
            ></textarea>
          </section>

          <section v-if="detail.item" class="rv-drawer-sec">
            <div class="rv-drawer-sec-title">
              {{ $t('finance-pages.applications.detailVoucher') }}
            </div>
            <a
              v-if="detail.voucherUrl"
              :href="detail.voucherUrl"
              target="_blank"
              rel="noreferrer"
              class="tx-s"
            >
              <i class="bi bi-paperclip me-1"></i
              >{{ $t('finance-pages.applications.detailVoucherExternal') }}
            </a>
            <!-- 附件面板按申请单 id 挂 finance_voucher：审核人在这里就能看回单，不用跳订单。 -->
            <div class="mt-2">
              <AttachmentPanel
                :can-write="canWrite"
                :entity-id="detail.item.id"
                entity-type="finance_voucher"
              />
            </div>
          </section>

          <div
            v-if="rejectReason"
            class="alert alert-danger py-2 tx-s"
            data-testid="review-detail-reject-reason"
          >
            {{ $t('finance-pages.applications.detailRejectReason', { reason: rejectReason }) }}
          </div>
          <div
            v-if="detail.resubmitError"
            class="alert alert-danger py-2 tx-s"
            data-testid="review-detail-resubmit-error"
          >
            {{ detail.resubmitError }}
          </div>
        </div>
        <div class="rv-drawer-footer">
          <button type="button" class="btn btn-sm btn-muted" @click="detail.open = false">
            {{ $t('finance-pages.applications.detailClose') }}
          </button>
          <button
            v-if="detailCanResubmit"
            type="button"
            class="btn btn-sm btn-danger px-4"
            data-testid="review-detail-resubmit"
            :disabled="detail.resubmitting"
            @click="submitResubmit"
          >
            {{
              detail.resubmitting
                ? $t('finance-pages.applications.submitting')
                : $t('finance-pages.applications.resubmitAction')
            }}
          </button>
        </div>
      </div>
    </div>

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

    <div
      v-if="trashDialogOpen"
      class="rv-modal-mask"
      data-testid="review-trash-mask"
      @click.self="trashDialogOpen = false"
    >
      <div
        class="rv-modal-card rv-modal-trash"
        role="dialog"
        aria-modal="true"
        data-testid="review-trash-modal"
      >
        <div class="rv-modal-header">
          <h6 class="mb-0 fw-bold">
            <i class="bi bi-trash3 me-2 c-danger"></i
            >{{ $t('finance-pages.applications.trashTitle') }}
          </h6>
          <button type="button" class="btn-close" aria-label="close" @click="trashDialogOpen = false"></button>
        </div>
        <div class="rv-modal-body">
          <p class="text-muted mb-2 tx-s" data-testid="review-trash-info">
            {{
              $t('finance-pages.applications.trashInfo', { count: selectedCount })
            }}
          </p>
          <p class="text-muted tx-xxs mb-0">
            {{ $t('finance-pages.applications.trashHint') }}
          </p>
          <div v-if="trashError" class="alert alert-danger py-1 px-2 mt-2 mb-0 tx-xs">
            {{ trashError }}
          </div>
        </div>
        <div class="rv-modal-footer">
          <button type="button" class="btn btn-sm btn-muted" @click="trashDialogOpen = false">
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-danger px-4"
            data-testid="review-confirm-trash"
            :disabled="trashSubmitting"
            @click="confirmTrash"
          >
            {{
              trashSubmitting
                ? $t('finance-pages.applications.submitting')
                : $t('finance-pages.applications.batchDelete')
            }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.target-page .rv-batch-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.75rem;
  margin-bottom: 0.75rem;
  border: 1px solid #fecaca;
  border-radius: 0.5rem;
  background: #fef2f2;
}

.target-page .rv-batch-count {
  font-size: 0.78rem;
  font-weight: 600;
  color: #b91c1c;
}

.target-page .rv-btn-danger {
  background: #dc2626;
  border: 1px solid #dc2626;
  color: #fff;
  font-size: 0.75rem;
  padding: 0.25rem 0.7rem;
  border-radius: 0.375rem;
}

.target-page .rv-btn-outline {
  display: inline-flex;
  align-items: center;
  background: #fff;
  border: 1px solid var(--crm-border, #e2e8f0);
  border-radius: 0.375rem;
  padding: 0.3rem 0.7rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: #475569;
}

.target-page .rv-btn-outline:hover {
  border-color: #dc2626;
  color: #dc2626;
}

.target-page .rv-row-check {
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.target-page .rv-modal-trash {
  max-width: 420px;
}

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
  min-width: 1180px;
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

/* ---------------------------------------------- 目标站 /review 1:1 样式 */

.target-page .rv-kpi-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.target-page .rv-kpi {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 18px 20px;
  background: #fff;
  border: 1px solid #e5e9f2;
  border-radius: 12px;
  text-align: left;
  transition: all 0.15s ease;
}

.target-page .rv-kpi:hover {
  border-color: #c7d7f5;
  box-shadow: 0 4px 14px rgb(37 99 235 / 8%);
}

.target-page .rv-kpi.active {
  background: #f8fbff;
  border-color: #3b82f6;
  box-shadow: 0 4px 14px rgb(37 99 235 / 12%);
}

.target-page .rv-kpi-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  font-size: 1.1rem;
  flex: none;
}

.target-page .rv-kpi-todo .rv-kpi-icon {
  background: #e8f0fe;
  color: #2563eb;
}

.target-page .rv-kpi-done .rv-kpi-icon {
  background: #dcfce7;
  color: #16a34a;
}

.target-page .rv-kpi-rejected .rv-kpi-icon {
  background: #fee2e2;
  color: #dc2626;
}

.target-page .rv-kpi-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.target-page .rv-kpi-title {
  font-size: 0.85rem;
  font-weight: 700;
  color: #0f172a;
}

.target-page .rv-kpi-value {
  font-size: 1.6rem;
  font-weight: 700;
  line-height: 1.2;
  color: #0f172a;
}

.target-page .rv-kpi-unit {
  margin-left: 4px;
  font-size: 0.75rem;
  font-weight: 500;
  color: #64748b;
}

.target-page .rv-kpi-desc {
  font-size: 0.75rem;
  color: #94a3b8;
}

.target-page .rv-kpi-mark {
  margin-left: auto;
  align-self: center;
  font-size: 1rem;
  color: #cbd5e1;
}

.target-page .rv-kpi.active .rv-kpi-mark {
  color: #2563eb;
}

.target-page .rv-filter-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 18px;
  background: #fff;
  border: 1px solid #e5e9f2;
  border-radius: 12px;
  margin-bottom: 16px;
}

.target-page .rv-filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  flex-wrap: wrap;
}

.target-page .rv-filter-keyword {
  width: 320px;
}

.target-page .rv-filter-select {
  width: 150px;
}

.target-page .rv-filter-bar .ant-select-selector {
  border-radius: 8px !important;
  min-height: 34px !important;
  font-size: 0.8rem;
}

.target-page .rv-btn-query {
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 16px;
  font-size: 0.8rem;
  color: #2563eb;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 8px;
}

.target-page .rv-btn-reset {
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 14px;
  font-size: 0.8rem;
  color: #475569;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.target-page .rv-section {
  margin-bottom: 16px;
}

.target-page .rv-section-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.target-page .rv-section-title {
  font-size: 0.9rem;
  font-weight: 700;
  color: #0f172a;
}

.target-page .rv-section-count {
  font-size: 0.75rem;
  color: #64748b;
}

.target-page .rv-group-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.target-page .rv-order-card {
  background: #fff;
  border: 1px solid #e8edf5;
  border-radius: 12px;
  box-shadow: 0 1px 3px rgb(15 23 42 / 4%);
  overflow: hidden;
}

.target-page .rv-order-hdr {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 18px;
  cursor: pointer;
}

.target-page .rv-order-hdr:hover {
  background: #fbfdff;
}

.target-page .rv-order-hdr .rv-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #f8fafc;
  color: #64748b;
  font-size: 0.7rem;
  flex: none;
}

.target-page .rv-order-no-label {
  font-size: 0.72rem;
  color: #94a3b8;
}

.target-page .rv-order-no {
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 0.88rem;
  font-weight: 700;
  color: #2563eb;
}

.target-page .rv-order-status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.7rem;
  font-weight: 500;
}

.target-page .rv-order-status-active,
.target-page .rv-order-status-booking {
  background: #dbeafe;
  color: #2563eb;
}

.target-page .rv-order-status-completed {
  background: #dcfce7;
  color: #16a34a;
}

.target-page .rv-order-status-cancelled {
  background: #f1f5f9;
  color: #64748b;
}

.target-page .rv-order-customer {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.78rem;
  color: #475569;
  min-width: 0;
}

.target-page .rv-dot {
  margin: 0 4px;
  color: #cbd5e1;
}

.target-page .rv-order-amount {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  margin-left: auto;
}

.target-page .rv-order-amount-label {
  font-size: 0.72rem;
  color: #94a3b8;
}

.target-page .rv-order-amount-value {
  font-size: 0.88rem;
  font-weight: 700;
  color: #0f172a;
}

.target-page .rv-chip {
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 0.72rem;
  font-weight: 500;
  white-space: nowrap;
}

.target-page .rv-chip-in {
  background: #dcfce7;
  color: #16a34a;
}

.target-page .rv-chip-out {
  background: #fee2e2;
  color: #dc2626;
}

.target-page .rv-order-body {
  padding: 0 18px 16px;
}

.target-page .rv-sub-table {
  width: 100%;
  table-layout: fixed;
  margin-bottom: 0;
}

.target-page .rv-sub-table thead th {
  padding: 10px 12px;
  font-size: 0.78rem;
  font-weight: 700;
  color: #0f172a;
  background: #e8f0fb;
  border: 0;
  text-align: left;
}

.target-page .rv-sub-table thead th:first-child {
  border-radius: 8px 0 0 8px;
}

.target-page .rv-sub-table thead th:last-child {
  border-radius: 0 8px 8px 0;
}

.target-page .rv-sub-table tbody td {
  padding: 12px;
  font-size: 0.8rem;
  color: #334155;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: middle;
}

.target-page .rv-sub-table tbody tr:last-child td {
  border-bottom: 0;
}

.target-page .rv-sub-table tbody tr:hover td {
  background: #fafcff;
}

.target-page .rv-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 0.75rem;
  white-space: nowrap;
}

.target-page .rv-status-pending {
  background: #fef3c7;
  color: #b45309;
}

.target-page .rv-status-approved {
  background: #dcfce7;
  color: #16a34a;
}

.target-page .rv-status-rejected {
  background: #fee2e2;
  color: #b91c1c;
}

.target-page .rv-status-withdrawn {
  background: #f1f5f9;
  color: #64748b;
}

.target-page .rv-col-action {
  white-space: nowrap;
}

.target-page .rv-btn-review {
  display: inline-flex;
  align-items: center;
  padding: 4px 14px;
  font-size: 0.78rem;
  font-weight: 500;
  color: #15803d;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  border-radius: 8px;
}

.target-page .rv-btn-review:hover {
  background: #dcfce7;
}

.target-page .rv-btn-ghost-icon {
  width: 26px;
  padding: 0;
  justify-content: center;
}
.target-page .rv-btn-ghost {
  margin-left: 6px;
  padding: 4px 10px;
  font-size: 0.75rem;
  color: #64748b;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.target-page .rv-guide-card {
  border: 1px solid #e5e9f2;
  border-radius: 12px;
  overflow: hidden;
}

.target-page .rv-guide-hdr {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 18px;
}

.target-page .rv-guide-title {
  font-size: 0.85rem;
  font-weight: 700;
  color: #0f172a;
}

.target-page .rv-guide-count {
  color: #2563eb;
  background: #eff6ff;
  min-width: 18px;
  padding: 0 7px;
  font-size: 0.72rem;
  line-height: 18px;
  text-align: center;
  color: #2563eb;
  background: #eff6ff;
  border-radius: 999px;
}

.target-page .rv-guide-table {
  margin-bottom: 0;
}

.target-page .rv-guide-table thead th {
  padding: 10px 12px;
  font-size: 0.78rem;
  font-weight: 700;
  color: #0f172a;
  background: #e8f0fb;
  border: 0;
  text-align: left;
}

.target-page .rv-guide-table thead th:first-child {
  border-radius: 8px 0 0 8px;
}

.target-page .rv-guide-table thead th:last-child {
  border-radius: 0 8px 8px 0;
}

.target-page .rv-guide-empty {
  padding: 44px 12px !important;
  text-align: center;
  font-size: 0.8rem;
  color: #94a3b8;
}

/* 审核详情抽屉：右侧滑出，只用于核对与「重新提交」，不复用中间弹窗的定位。 */
.target-page .rv-drawer-mask {
  align-items: stretch;
  justify-content: flex-end;
  padding: 0;
}

.target-page .rv-drawer {
  display: flex;
  flex-direction: column;
  width: min(560px, 96vw);
  height: 100%;
  background: #fff;
  box-shadow: -8px 0 24px rgb(15 23 42 / 12%);
}

.target-page .rv-drawer-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid #e5e9f2;
}

.target-page .rv-drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 14px 18px;
}

.target-page .rv-drawer-sec {
  margin-bottom: 18px;
}

.target-page .rv-drawer-sec-title {
  padding-left: 8px;
  margin-bottom: 8px;
  font-size: 0.78rem;
  font-weight: 700;
  color: #0f172a;
  border-left: 3px solid #3b82f6;
}

.target-page .rv-field {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0;
  font-size: 0.78rem;
  color: #475569;
}

.target-page .rv-field-label {
  display: block;
  margin-bottom: 4px;
  font-size: 0.72rem;
  color: #64748b;
}

.target-page .rv-timeline {
  padding: 0;
  margin: 0;
  list-style: none;
}

.target-page .rv-timeline-item {
  display: flex;
  gap: 10px;
  padding: 6px 0;
}

.target-page .rv-timeline-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  margin-top: 6px;
  background: #cbd5e1;
  border-radius: 50%;
}

.target-page .rv-timeline-done {
  background: #10b981;
}

.target-page .rv-timeline-reject {
  background: #ef4444;
}

.target-page .rv-drawer-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid #e5e9f2;
}
</style>
