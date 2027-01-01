<script lang="ts" setup>
import type {
  OrderDetail,
  OrderListItem,
  OrderType,
  Permission,
  Supplier,
  TourRoute,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  authorizationForRole,
  canViewOrderListFinancials,
  canViewOrderPaymentProgress,
  ORDER_SORT_FIELDS,
  PERMISSIONS,
} from '@erp/contracts';
import { message, Modal, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { flattenRegionRecords } from '../../regions/regions-display';
import { useCustomerOptions } from './customer-options';
import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  partialItemsOf,
} from './lookup-options';
import OrderDetailDrawer from './order-detail-drawer.vue';
import {
  csvDocument,
  exportFilename,
  ORDER_EXPORT_COLUMNS,
  ORDER_STATUS_LABEL_KEYS,
  orderExportCell,
} from './order-display';
import OrderFormModal from './order-form-modal.vue';
import {
  applyOrderFetchPlan,
  isOrderDateType,
  isOrderTabKey,
  ORDER_COUNT_PAGE_SIZE,
  ORDER_DATE_TYPE_LABEL_KEYS,
  ORDER_DATE_TYPE_OPTIONS,
  ORDER_PAGE_SIZES,
  ORDER_TAB_KEYS,
  ORDER_TAB_LABEL_KEYS,
  orderCalendarQuery,
  type OrderDateType,
  orderListColumnsForRole,
  orderListQuery,
  type OrderListState,
  orderPageRange,
  orderProgress,
  type OrderTabKey,
  planOrderFetch,
  WINDOW_PAGE_SIZE,
} from './order-list-view';

defineOptions({ name: 'TradeOrders' });

type OrderSortField = (typeof ORDER_SORT_FIELDS)[number];
type ListView = 'calendar' | 'list';

interface ListState extends OrderListState {
  month: string;
  view: ListView;
}

interface CalendarEntry {
  customerName: string;
  orderNumber: string;
  personCount: number;
  receivableTotal: number;
}

interface CalendarDay {
  date: string;
  departures: CalendarEntry[];
  returns: CalendarEntry[];
}

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));
/** 应付款 / 未付款 / 预估利润三列与付款进度只对计调、管理员、财务展示。 */
const role = computed(() => authStore.currentOrganization?.role);
const showFinancials = computed(() => canViewOrderListFinancials(role.value));
const showPaymentProgress = computed(() => canViewOrderPaymentProgress(role.value));
const visibleColumns = computed(() => orderListColumnsForRole(role.value));
const canApply = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_WRITE));
/** 封团后修改申请的审批权（老板）：settings.manage。 */
const canApproveModify = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));

const {
  ensure: ensureCustomer,
  load: loadCustomers,
  options: customerOptions,
  select: selectCustomer,
} = useCustomerOptions();

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}
function isSortField(value: string): value is OrderSortField {
  return (ORDER_SORT_FIELDS as readonly string[]).includes(value);
}
function isOrderType(value: string): value is OrderType {
  return value === 'booking' || value === 'active';
}
function toPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}
function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return (ORDER_PAGE_SIZES as readonly number[]).includes(parsed) ? parsed : 15;
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function toIsoDate(value: string | undefined): string | undefined {
  return value && ISO_DATE.test(value) ? value : undefined;
}
/** 待锁团页签要「出团日期不早于今天」，日期按本地日历取，避免 UTC 偏移把今天挪一天。 */
function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
function currentMonth(): string {
  return todayIso().slice(0, 7);
}

function readState(): ListState {
  const tabValue = firstQuery(route.query.tab);
  const dateTypeValue = firstQuery(route.query.dateType);
  const typeValue = firstQuery(route.query.orderType);
  const sortValue = firstQuery(route.query.sort);
  const reconciledValue = firstQuery(route.query.reconciled);
  const viewValue = firstQuery(route.query.view);
  const monthValue = firstQuery(route.query.month);
  return {
    creatorId: firstQuery(route.query.creatorId) || undefined,
    customerId: firstQuery(route.query.customerId) || undefined,
    customerSourceId: firstQuery(route.query.customerSourceId) || undefined,
    dateFrom: toIsoDate(firstQuery(route.query.dateFrom)),
    dateTo: toIsoDate(firstQuery(route.query.dateTo)),
    dateType: isOrderDateType(dateTypeValue) ? dateTypeValue : 'departure_date',
    keyword: (firstQuery(route.query.keyword) ?? '').slice(0, 100),
    month: monthValue && /^\d{4}-\d{2}$/.test(monthValue) ? monthValue : currentMonth(),
    order: firstQuery(route.query.order) === 'asc' ? 'asc' : 'desc',
    orderType: typeValue && isOrderType(typeValue) ? typeValue : undefined,
    page: toPage(firstQuery(route.query.page)),
    pageSize: toPageSize(firstQuery(route.query.pageSize)),
    reconciled: reconciledValue === 'true' || reconciledValue === 'false' ? reconciledValue : '',
    regionId: firstQuery(route.query.regionId) || undefined,
    routeTypeId: firstQuery(route.query.routeTypeId) || undefined,
    sort: sortValue && isSortField(sortValue) ? sortValue : 'createdAt',
    supplierId: firstQuery(route.query.supplierId) || undefined,
    tab: isOrderTabKey(tabValue) ? tabValue : 'all',
    view: viewValue === 'calendar' ? 'calendar' : 'list',
  };
}

function stateQuery(current: ListState): Record<string, string> {
  const query: Record<string, string> = {
    order: current.order,
    page: String(current.page),
    pageSize: String(current.pageSize),
    sort: current.sort,
    tab: current.tab,
    view: current.view,
  };
  if (current.keyword) query.keyword = current.keyword;
  if (current.dateType) query.dateType = current.dateType;
  if (current.dateFrom) query.dateFrom = current.dateFrom;
  if (current.dateTo) query.dateTo = current.dateTo;
  if (current.orderType) query.orderType = current.orderType;
  if (current.customerId) query.customerId = current.customerId;
  if (current.supplierId) query.supplierId = current.supplierId;
  if (current.creatorId) query.creatorId = current.creatorId;
  if (current.customerSourceId) query.customerSourceId = current.customerSourceId;
  if (current.regionId) query.regionId = current.regionId;
  if (current.routeTypeId) query.routeTypeId = current.routeTypeId;
  if (current.reconciled) query.reconciled = current.reconciled;
  if (current.view === 'calendar') query.month = current.month;
  return query;
}

function isSameState(a: ListState, b: ListState): boolean {
  return (
    a.page === b.page &&
    a.pageSize === b.pageSize &&
    a.sort === b.sort &&
    a.order === b.order &&
    a.keyword === b.keyword &&
    a.tab === b.tab &&
    a.view === b.view &&
    a.month === b.month &&
    a.dateType === b.dateType &&
    a.dateFrom === b.dateFrom &&
    a.dateTo === b.dateTo &&
    a.orderType === b.orderType &&
    a.customerId === b.customerId &&
    a.supplierId === b.supplierId &&
    a.creatorId === b.creatorId &&
    a.customerSourceId === b.customerSourceId &&
    a.regionId === b.regionId &&
    a.routeTypeId === b.routeTypeId &&
    a.reconciled === b.reconciled
  );
}

const state = reactive<ListState>(readState());
const keywordInput = ref(state.keyword);
const moreFiltersOpen = ref(false);

watch(
  () => state.keyword,
  (value) => (keywordInput.value = value)
);
watch(
  () => state.customerId,
  (id) => {
    if (id) void ensureCustomer(id);
    else selectCustomer(undefined);
  },
  { immediate: true }
);

const items = ref<OrderListItem[]>([]);
const total = ref(0);
const loading = ref(true);
const loadFailed = ref('');
const forbidden = ref(false);
let requestSeq = 0;

const selectedRowKeys = ref<string[]>([]);
const batchAction = ref<'' | 'delete' | 'export' | 'lock' | 'reconcile'>('');

const batchLockOpen = ref(false);
const batchLockReason = ref('');
const batchLockError = ref('');

/* --------------------------------------------------------- 页签计数 */

const tabCounts = ref<Partial<Record<OrderTabKey, number>>>({});

async function loadCounts() {
  if (!canRead.value) return;
  const today = todayIso();
  try {
    const results = await Promise.all(
      ORDER_TAB_KEYS.map((tab) =>
        authStore.api.call('listOrders', {
          body: orderListQuery({ ...state, page: 1, pageSize: ORDER_COUNT_PAGE_SIZE, tab }, today),
        })
      )
    );
    const next: Partial<Record<OrderTabKey, number>> = {};
    ORDER_TAB_KEYS.forEach((tab, index) => {
      next[tab] = results[index]?.total ?? 0;
    });
    tabCounts.value = next;
  } catch {
    // 计数是辅助信息：拿不到就不显示数字，不影响列表本身。
    tabCounts.value = {};
  }
}

/* ------------------------------------------------------------ 列表 */

function listBody(page: number, pageSize: number) {
  return orderListQuery({ ...state, page, pageSize }, todayIso());
}

function clearSelection() {
  selectedRowKeys.value = [];
}

async function load() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    forbidden.value = true;
    return;
  }
  const seq = ++requestSeq;
  forbidden.value = false;
  loading.value = true;
  loadFailed.value = '';
  try {
    const plan = planOrderFetch(state.pageSize, state.page);
    const responses = await Promise.all(
      plan.requests.map((request) =>
        authStore.api.call('listOrders', {
          body: listBody(request.page, request.pageSize),
        })
      )
    );
    if (seq !== requestSeq) return;
    items.value = applyOrderFetchPlan(
      responses.map((response) => response.items),
      plan
    );
    total.value = responses[0]?.total ?? 0;
    clearSelection();
    // 深链：审核工作台「查看」带 ?open=<orderId> 进来，列表命中后直接展开详情抽屉。
    const openId = firstQuery(route.query.open);
    if (openId && openId !== autoOpenedOrderId.value) {
      const hit = items.value.find((item) => item.id === openId);
      if (hit) {
        autoOpenedOrderId.value = openId;
        openDetail(hit);
      }
    }
  } catch (error_) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
      forbidden.value = true;
      loadFailed.value = error_.message;
    } else {
      loadFailed.value =
        error_ instanceof ApiClientError ? error_.message : $t('shell.orders.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function applyState(patch: Partial<ListState>) {
  Object.assign(state, patch);
  if (state.page < 1) state.page = 1;
  clearSelection();
  await router.replace({ query: stateQuery(state) });
  await load();
  if (state.view === 'calendar') await loadCalendar();
  await loadCounts();
}

watch(
  () => route.query,
  () => {
    const next = readState();
    if (isSameState(state, next)) return;
    Object.assign(state, next);
    void load();
  }
);

watch(
  () => authStore.currentOrganization?.organizationId,
  () => {
    void loadCustomers();
    void loadFilterOptions();
    void load();
    void loadCounts();
    // 深链直接落在 view=calendar 时，onMounted 那一刻权限还没加载完，canRead 为 false
    // 让 loadCalendar 直接 return；组织就绪后必须补一次，否则日历永远空着且没有任何提示。
    if (state.view === 'calendar') void loadCalendar();
  }
);

onMounted(() => {
  void loadCustomers();
  void loadFilterOptions();
  void load();
  void loadCounts();
  if (state.view === 'calendar') void loadCalendar();
});

/* ------------------------------------------------------------ 筛选 */

function submitKeyword() {
  void applyState({ keyword: keywordInput.value.trim().slice(0, 100), page: 1 });
}
function onTabClick(tab: OrderTabKey) {
  if (tab === state.tab) return;
  void applyState({ page: 1, tab });
}
function onDateTypeChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({
    dateType: isOrderDateType(value) ? value : 'departure_date',
    page: 1,
  });
}
function onDateFromChange(event: Event) {
  void applyState({ dateFrom: toIsoDate((event.target as HTMLInputElement).value), page: 1 });
}
function onDateToChange(event: Event) {
  void applyState({ dateTo: toIsoDate((event.target as HTMLInputElement).value), page: 1 });
}
function onTypeChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({ orderType: value && isOrderType(value) ? value : undefined, page: 1 });
}
function onSupplierChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({ page: 1, supplierId: value || undefined });
}
function onCreatorChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({ creatorId: value || undefined, page: 1 });
}
function onCustomerSourceChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({ customerSourceId: value || undefined, page: 1 });
}
function onRegionChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({ page: 1, regionId: value || undefined });
}
function onRouteTypeChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({ page: 1, routeTypeId: value || undefined });
}
function onReconciledChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  void applyState({
    page: 1,
    reconciled: value === 'true' || value === 'false' ? value : '',
  });
}
function onCustomerChange(value: unknown) {
  const customerId = typeof value === 'string' && value ? value : undefined;
  selectCustomer(customerId);
  void applyState({ customerId, page: 1 });
}
function onPageChange(page: number, pageSize: number) {
  void applyState({ page: pageSize === state.pageSize ? page : 1, pageSize });
}
function onPageSizeChange(event: Event) {
  const value = Number((event.target as HTMLSelectElement).value);
  if (!(ORDER_PAGE_SIZES as readonly number[]).includes(value)) return;
  void applyState({ page: 1, pageSize: value });
}
function onSort(field: OrderSortField) {
  if (state.sort === field) {
    void applyState({ order: state.order === 'asc' ? 'desc' : 'asc', page: 1 });
  } else {
    void applyState({ order: 'desc', page: 1, sort: field });
  }
}

/* ------------------------------------------------------ 筛选下拉数据 */

interface LookupOption {
  label: string;
  value: string;
}

const supplierOptions = ref<LookupOption[]>([]);
const creatorOptions = ref<LookupOption[]>([]);
const sourceOptions = ref<LookupOption[]>([]);
const regionOptions = ref<LookupOption[]>([]);
const routeTypeOptions = ref<string[]>([]);
/**
 * 各数据源的下拉提示分开记：供应商与线路是两次独立请求，谁后回来谁覆盖，
 * 共用一个字符串会让先失败的那个提示被后成功的一个洗掉（用户只看到最后一条）。
 */
const filterLookupNotices = reactive({ routes: '', suppliers: '' });
/** 筛选下拉的请求序号：组织切换/重复触发时旧响应晚到不能回写提示与选项。 */
let filterLookupSeq = 0;
const filterLookupWarning = computed(() =>
  [filterLookupNotices.suppliers, filterLookupNotices.routes].filter(Boolean).join('；'),
);

/**
 * 供应商 / 创建人 / 客户来源 / 地区走各自的真接口：
 * - 地区来自 /api/regions（树序，值取 region id；服务端按「含子地区」反查线路名再筛订单）；
 * - 线路类型没有字典端点，选项仍从线路主数据的现有取值去重生成；
 * - 历史订单的 route_name 可能挂着还没建进地区树的自由文本名，这些名字也保留在下拉里
 *   （值为名字本身，服务端会把它当名字兜底），否则老链接打开就选不中。
 */
async function loadFilterOptions() {
  const organizationId = authStore.currentOrganization?.organizationId;
  const seq = ++filterLookupSeq;
  filterLookupNotices.suppliers = '';
  filterLookupNotices.routes = '';
  await Promise.all([
    (async () => {
      try {
        // 供应商可能超过一页 100 家：原生 <select> 只能全量上，逐页拉全后第 101 家才在选项里。
        const result = await fetchAllPagesDetailed((page, pageSize) =>
          authStore.api.call('listSuppliers', {
            body: { order: 'asc', page, pageSize, sort: 'name' },
          }),
        );
        if (seq !== filterLookupSeq) return;
        supplierOptions.value = result.items.map((item) => ({ label: item.name, value: item.id }));
        if (result.truncated) {
          filterLookupNotices.suppliers = $t(
            lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
            { count: result.items.length },
          );
        }
      } catch (error_) {
        if (seq !== filterLookupSeq) return;
        const partial = partialItemsOf<Supplier>(error_);
        if (partial.length > 0) {
          supplierOptions.value = partial.map((item) => ({ label: item.name, value: item.id }));
        }
        filterLookupNotices.suppliers = $t('shell.common.lookupPartialFailed', {
          count: partial.length,
        });
      }
    })(),
    (async () => {
      if (!organizationId) return;
      try {
        const result = await authStore.api.call('listMembers', {
          params: { id: organizationId },
        });
        if (seq !== filterLookupSeq) return;
        creatorOptions.value = result.members
          .filter((member) => member.status === 'active')
          .map((member) => ({
            label: member.displayName ?? member.userId,
            value: member.userId,
          }));
      } catch {
        if (seq !== filterLookupSeq) return;
        creatorOptions.value = [];
      }
    })(),
    (async () => {
      try {
        const result = await authStore.api.call('listCustomerSources', { body: {} });
        if (seq !== filterLookupSeq) return;
        sourceOptions.value = result.sources
          .filter((source) => source.isActive)
          .map((source) => ({ label: source.name, value: source.id }));
      } catch {
        if (seq !== filterLookupSeq) return;
        sourceOptions.value = [];
      }
    })(),
    (async () => {
      try {
        const result = await authStore.api.call('listRegions', { body: {} });
        if (seq !== filterLookupSeq) return;
        regionOptions.value = flattenRegionRecords(result.items).map((row) => ({
          label: `${'\u3000'.repeat(row.level)}${row.name}`,
          value: row.key,
        }));
      } catch {
        if (seq !== filterLookupSeq) return;
        regionOptions.value = [];
      }
    })(),
    (async () => {
      const applyRoutes = (items: ReadonlyArray<{ region?: null | string; routeType?: null | string }>) => {
        const types = new Set<string>();
        const legacyRegions = new Set<string>();
        for (const item of items) {
          if (item.routeType) types.add(item.routeType);
          if (item.region) legacyRegions.add(item.region);
        }
        routeTypeOptions.value = [...types].toSorted((a, b) => a.localeCompare(b));
        const known = new Set(regionOptions.value.map((option) => option.label.trim()));
        const extra = [...legacyRegions]
          .filter((name) => !known.has(name))
          .toSorted((a, b) => a.localeCompare(b))
          .map((name) => ({ label: name, value: name }));
        regionOptions.value = [...regionOptions.value, ...extra];
      };
      try {
        // 线路类型/历史地区选项从线路主数据去重生成：超过一页 100 条时要拉全，否则后面线路漏项。
        const result = await fetchAllPagesDetailed((page, pageSize) =>
          authStore.api.call('listRoutes', {
            body: { order: 'asc', page, pageSize, sort: 'name' },
          }),
        );
        if (seq !== filterLookupSeq) return;
        applyRoutes(result.items);
        if (result.truncated) {
          filterLookupNotices.routes = $t(
            lookupTruncatedMessageKey(result) ?? 'shell.common.lookupTruncated',
            { count: result.items.length },
          );
        }
      } catch (error_) {
        if (seq !== filterLookupSeq) return;
        const partial = partialItemsOf<TourRoute>(error_);
        if (partial.length > 0) applyRoutes(partial);
        filterLookupNotices.routes = $t('shell.common.lookupPartialFailed', {
          count: partial.length,
        });
      }
    })(),
  ]);
}

/* -------------------------------------------------------------- 日历 */

const calendarDays = ref<CalendarDay[]>([]);
const calendarLoading = ref(false);
const calendarTruncated = ref(false);

async function loadCalendar() {
  if (!canRead.value) return;
  calendarLoading.value = true;
  try {
    const result = await authStore.api.call('getOrderCalendar', {
      // 契约要 year + month 两个整数，month 传 '2026-12' 会被 z.coerce.number 转成 NaN 直接 400。
      body: orderCalendarQuery(state.month),
    });
    calendarDays.value = result.days;
    calendarTruncated.value = result.truncated;
  } catch (error_) {
    calendarDays.value = [];
    calendarTruncated.value = false;
    message.error(
      error_ instanceof ApiClientError ? error_.message : $t('business-orders.list.calendarFailed')
    );
  } finally {
    calendarLoading.value = false;
  }
}

const calendarByDate = computed(() => {
  const map = new Map<string, CalendarDay>();
  for (const day of calendarDays.value) map.set(day.date, day);
  return map;
});

const calendarCells = computed(() => {
  const [yearText, monthText] = state.month.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: { date: string; day: number }[] = [];
  for (let index = 0; index < lead; index += 1) cells.push({ date: '', day: 0 });
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({
      date: `${state.month}-${String(day).padStart(2, '0')}`,
      day,
    });
  }
  return cells;
});

function shiftMonth(step: number) {
  const [yearText, monthText] = state.month.split('-');
  const base = new Date(Date.UTC(Number(yearText), Number(monthText) - 1 + step, 1));
  const month = String(base.getUTCMonth() + 1).padStart(2, '0');
  void applyState({ month: `${base.getUTCFullYear()}-${month}` });
}
function onCalendarDayClick(date: string) {
  if (!date) return;
  void applyState({
    dateFrom: date,
    dateTo: date,
    dateType: 'departure_date',
    page: 1,
    view: 'list',
  });
}

/* -------------------------------------------------------------- 汇总 */

const summaryOpen = ref(false);
const summaryLoading = ref(false);
const summaryRows = ref<OrderListItem[]>([]);
const summaryCapped = ref(false);

async function openSummary() {
  summaryOpen.value = true;
  summaryLoading.value = true;
  summaryRows.value = [];
  summaryCapped.value = false;
  try {
    const pages = Math.min(5, Math.max(1, Math.ceil(total.value / WINDOW_PAGE_SIZE)));
    summaryCapped.value = total.value > pages * WINDOW_PAGE_SIZE;
    const responses = await Promise.all(
      Array.from({ length: pages }, (_unused, index) =>
        authStore.api.call('listOrders', {
          body: listBody(index + 1, WINDOW_PAGE_SIZE),
        })
      )
    );
    summaryRows.value = responses.flatMap((response) => response.items);
  } catch (error_) {
    message.error(
      error_ instanceof ApiClientError ? error_.message : $t('business-orders.list.summaryFailed')
    );
  } finally {
    summaryLoading.value = false;
  }
}

const summaryTotals = computed(() => {
  const totals = {
    payable: 0,
    profit: 0,
    receivable: 0,
    uncollected: 0,
    unpaid: 0,
  };
  for (const row of summaryRows.value) {
    totals.receivable += row.receivableTotal;
    totals.payable += row.payableTotal ?? 0;
    totals.profit += row.profit ?? 0;
    totals.uncollected += row.uncollectedAmount;
    totals.unpaid += row.unpaidAmount ?? 0;
  }
  return totals;
});

/* -------------------------------------------------------------- 导出 */

function downloadCsv(csv: string, filename: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function exportOrders() {
  if (batchAction.value) return;
  batchAction.value = 'export';
  try {
    const result = await authStore.api.call('exportOrders', {
      body: listBody(1, WINDOW_PAGE_SIZE),
    });
    const header = ORDER_EXPORT_COLUMNS.map((column) => $t(column.labelKey));
    const rows = result.items.map((row) =>
      ORDER_EXPORT_COLUMNS.map((column) => orderExportCell(row, column, (key) => $t(key)))
    );
    downloadCsv(csvDocument([header, ...rows]), exportFilename(new Date()));
    if (result.truncated) {
      message.warning(
        $t('shell.orders.exportTruncated', {
          exported: result.items.length,
          total: result.total,
        }),
        8
      );
    } else {
      message.success($t('shell.orders.exportDone', { count: result.items.length }));
    }
  } catch (error_) {
    message.error(
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.exportFailed')
    );
  } finally {
    batchAction.value = '';
  }
}

/* ---------------------------------------------------------- 批量动作 */

async function reconcileSelected(reconciled: boolean) {
  const orderIds = [...selectedRowKeys.value];
  if (orderIds.length === 0 || batchAction.value) return;
  Modal.confirm({
    cancelText: $t('shell.common.cancel'),
    content: $t(
      reconciled
        ? 'shell.orders.reconcileConfirmContent'
        : 'shell.orders.unreconcileConfirmContent',
      { count: orderIds.length }
    ),
    okText: $t(reconciled ? 'shell.orders.reconcile' : 'shell.orders.unreconcile'),
    title: $t(
      reconciled ? 'shell.orders.reconcileConfirmTitle' : 'shell.orders.unreconcileConfirmTitle'
    ),
    onOk: async () => {
      batchAction.value = 'reconcile';
      try {
        const result = await authStore.api.call('reconcileOrders', {
          body: { orderIds, reconciled },
        });
        const updated = result.updatedOrderIds.length;
        if (updated === orderIds.length) {
          message.success(
            $t(reconciled ? 'shell.orders.reconcileDone' : 'shell.orders.unreconcileDone', {
              count: updated,
            })
          );
        } else {
          message.warning(
            $t('shell.orders.reconcilePartial', {
              selected: orderIds.length,
              updated,
            }),
            8
          );
        }
        clearSelection();
        await load();
        await loadCounts();
      } catch (error_) {
        message.error(
          error_ instanceof ApiClientError ? error_.message : $t('shell.orders.reconcileFailed')
        );
      } finally {
        batchAction.value = '';
      }
    },
  });
}

async function deleteSelected() {
  const orderIds = [...selectedRowKeys.value];
  if (orderIds.length === 0 || batchAction.value) return;
  Modal.confirm({
    cancelText: $t('shell.common.cancel'),
    content: $t('shell.orders.deleteConfirmContent', { count: orderIds.length }),
    okText: $t('shell.orders.delete'),
    title: $t('shell.orders.deleteConfirmTitle'),
    onOk: async () => {
      batchAction.value = 'delete';
      try {
        const result = await authStore.api.call('deleteOrders', { body: { orderIds } });
        const deleted = result.deletedOrderIds.length;
        if (deleted === orderIds.length) {
          message.success($t('shell.orders.deleteDone', { count: deleted }));
        } else {
          message.warning(
            $t('shell.orders.deletePartial', { deleted, selected: orderIds.length }),
            8
          );
        }
        clearSelection();
        await load();
        await loadCounts();
      } catch (error_) {
        message.error(
          error_ instanceof ApiClientError ? error_.message : $t('shell.orders.deleteFailed')
        );
      } finally {
        batchAction.value = '';
      }
    },
  });
}

function openBatchLock() {
  if (selectedRowKeys.value.length === 0 || batchAction.value) return;
  batchLockReason.value = '';
  batchLockError.value = '';
  batchLockOpen.value = true;
}

async function submitBatchLock() {
  const orderIds = [...selectedRowKeys.value];
  if (orderIds.length === 0 || batchAction.value) return;
  const trimmed = batchLockReason.value.trim();
  if (!trimmed) {
    batchLockError.value = $t('shell.orders.reasonRequired');
    return;
  }
  batchAction.value = 'lock';
  try {
    const result = await authStore.api.call('batchLockOrders', {
      body: { orderIds, reason: trimmed },
    });
    const locked = result.lockedOrderIds.length;
    if (locked === orderIds.length) {
      message.success($t('shell.orders.batchLockDone', { count: locked }));
    } else {
      message.warning(
        $t('shell.orders.batchLockPartial', {
          locked,
          selected: orderIds.length,
        }),
        8
      );
    }
    batchLockOpen.value = false;
    clearSelection();
    await load();
    await loadCounts();
  } catch (error_) {
    batchLockError.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.batchLockFailed');
  } finally {
    batchAction.value = '';
  }
}

/* ------------------------------------------------------------ 勾选 */

const isSelected = (id: string) => selectedRowKeys.value.includes(id);
function toggleSelected(id: string, checked: boolean) {
  selectedRowKeys.value = checked
    ? [...selectedRowKeys.value, id]
    : selectedRowKeys.value.filter((key) => key !== id);
}
const allSelected = computed(
  () => items.value.length > 0 && items.value.every((item) => isSelected(item.id))
);
function toggleAll(checked: boolean) {
  selectedRowKeys.value = checked ? items.value.map((item) => item.id) : [];
}

/* -------------------------------------------------------- 详情/表单 */

const detailOpen = ref(false);
const autoOpenedOrderId = ref<null | string>(null);
const detailOrderId = ref<null | string>(null);
const detailSeed = ref<null | OrderDetail>(null);
const formOpen = ref(false);
const editingOrder = ref<null | OrderDetail>(null);

function openDetail(record: OrderListItem) {
  detailSeed.value = null;
  detailOrderId.value = record.id;
  detailOpen.value = true;
}
function onDetailOpenChange(open: boolean) {
  detailOpen.value = open;
  if (!open) detailSeed.value = null;
}
function openEdit(order: OrderDetail) {
  editingOrder.value = order;
  detailOpen.value = false;
  detailSeed.value = null;
  formOpen.value = true;
}
async function onSaved(order: OrderDetail) {
  detailSeed.value = order;
  detailOrderId.value = order.id;
  detailOpen.value = true;
  formOpen.value = false;
  await load();
  await loadCounts();
}
async function onChanged() {
  await load();
  await loadCounts();
}

/* -------------------------------------------------------------- 视图 */

const pageInfo = computed(() => orderPageRange(state.page, state.pageSize, total.value));
const pageCount = computed(() =>
  state.pageSize > 0 ? Math.max(1, Math.ceil(total.value / state.pageSize)) : 1
);
const visiblePages = computed(() => {
  const last = pageCount.value;
  const start = Math.max(1, Math.min(state.page - 4, last - 9));
  const end = Math.min(last, start + 9);
  const pages: number[] = [];
  for (let page = start; page <= end; page += 1) pages.push(page);
  return pages;
});
const dateTypeOptions = computed(() =>
  ORDER_DATE_TYPE_OPTIONS.map((value) => ({
    label: $t(ORDER_DATE_TYPE_LABEL_KEYS[value as OrderDateType]),
    value,
  }))
);
const columnLabel = (key: string) => (key ? $t(key) : '');
function rowProgress(row: OrderListItem) {
  return orderProgress(row);
}
</script>

<template>
  <div class="target-page orders-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-card-list"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.orders') }}</h5>
        <p class="mb-0 text-muted tx-sm">{{ $t('shell.orders.description') }}</p>
      </div>
    </div>

    <div v-if="forbidden" class="alert alert-warning" data-testid="orders-no-permission">
      {{ $t('shell.orders.forbidden') }}
    </div>

    <template v-if="!forbidden">
      <div
        class="ov-toolbar d-flex align-items-center flex-wrap gap-2 mb-2"
        data-testid="orders-toolbar"
      >
        <div class="ov-btn-toggle btn-group" role="group" data-testid="orders-view-toggle">
          <button
            class="btn btn-sm view-toggle-btn"
            :class="state.view === 'list' ? 'btn-dark active' : 'btn-outline-secondary'"
            type="button"
            data-testid="orders-view-list"
            @click="applyState({ view: 'list' })"
          >
            <i class="bi bi-list-ul me-1"></i>{{ $t('business-orders.list.viewList') }}
          </button>
          <button
            class="btn btn-sm view-toggle-btn"
            :class="state.view === 'calendar' ? 'btn-dark active' : 'btn-outline-secondary'"
            type="button"
            data-testid="orders-view-calendar"
            @click="applyState({ view: 'calendar' })"
          >
            <i class="bi bi-calendar3 me-1"></i>{{ $t('business-orders.list.viewCalendar') }}
          </button>
        </div>
        <div class="ms-auto d-flex align-items-center gap-2">
          <RouterLink
            class="btn btn-sm btn-outline-secondary tx-sm"
            data-testid="orders-recycle-bin"
            to="/orders/recycle"
          >
            <i class="bi bi-trash3 me-1"></i>{{ $t('business-orders.list.recycleBin') }}
          </RouterLink>
          <button
            class="btn btn-sm btn-ogreen tx-sm"
            type="button"
            data-testid="orders-export"
            :disabled="Boolean(batchAction)"
            @click="exportOrders"
          >
            <i class="bi bi-box-arrow-down me-1"></i>{{ $t('business-orders.list.export') }}
          </button>
          <button
            class="btn btn-sm btn-outline-info tx-sm"
            type="button"
            data-testid="orders-summary"
            @click="openSummary"
          >
            <i class="bi bi-pie-chart me-1"></i>{{ $t('business-orders.list.summary') }}
          </button>
          <RouterLink
            v-if="canWrite"
            class="btn btn-sm btn-primary"
            data-testid="orders-create"
            to="/orders/create"
          >
            {{ $t('shell.orders.create') }}
          </RouterLink>
        </div>
      </div>

      <div class="ov-tabs d-flex flex-wrap gap-2 mb-2" data-testid="orders-tabs">
        <button
          v-for="tab in ORDER_TAB_KEYS"
          :key="tab"
          class="btn btn-sm tab-btn-sm"
          :class="state.tab === tab ? 'btn-primary' : 'btn-light'"
          :data-testid="`orders-tab-${tab}`"
          type="button"
          @click="onTabClick(tab)"
        >
          {{ $t(ORDER_TAB_LABEL_KEYS[tab]) }}
          <span v-if="tabCounts[tab] !== undefined" class="ms-1">{{ tabCounts[tab] }}</span>
        </button>
      </div>

      <div class="card oms-card filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <input
              v-model="keywordInput"
              class="form-control form-control-sm ov-search-input"
              data-testid="orders-keyword"
              :placeholder="$t('business-orders.list.keywordPlaceholder')"
              type="text"
              @keyup.enter="submitKeyword"
            />
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.dateType"
              data-testid="orders-date-type"
              @change="onDateTypeChange"
            >
              <option v-for="option in dateTypeOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
            <input
              class="form-control form-control-sm ov-filter-field"
              data-testid="orders-date-from"
              :value="state.dateFrom ?? ''"
              :placeholder="$t('business-orders.list.dateFrom')"
              type="date"
              @change="onDateFromChange"
            />
            <input
              class="form-control form-control-sm ov-filter-field"
              data-testid="orders-date-to"
              :value="state.dateTo ?? ''"
              :placeholder="$t('business-orders.list.dateTo')"
              type="date"
              @change="onDateToChange"
            />
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.orderType ?? ''"
              data-testid="orders-order-type"
              @change="onTypeChange"
            >
              <option value="">{{ $t('business-orders.list.typeAll') }}</option>
              <option value="active">
                {{ $t('business-orders.createOrder.orderTypeActive') }}
              </option>
              <option value="booking">
                {{ $t('business-orders.createOrder.orderTypeBooking') }}
              </option>
            </select>
            <button
              class="btn btn-sm btn-light ov-filter-more"
              type="button"
              data-testid="orders-more-filters"
              @click="moreFiltersOpen = !moreFiltersOpen"
            >
              {{ $t('business-orders.list.moreFilters') }}
              <i class="bi" :class="moreFiltersOpen ? 'bi-chevron-up' : 'bi-chevron-down'"></i>
            </button>
            <button
              class="btn btn-sm btn-primary ov-search-btn"
              type="button"
              @click="submitKeyword"
            >
              {{ $t('business-orders.list.search') }}
            </button>
            <RouterLink class="btn btn-sm btn-outline-secondary ov-search-btn" to="/orders">
              {{ $t('shell.orders.resetFilters') }}
            </RouterLink>
            <span class="ms-auto text-muted tx-sm" data-testid="orders-total">
              {{ $t('shell.orders.total', { total }) }}
            </span>
          </div>

          <div
            v-if="moreFiltersOpen"
            class="d-flex flex-wrap align-items-center gap-2 mt-2 pt-2 border-top"
            data-testid="orders-more-filter-panel"
          >
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.supplierId ?? ''"
              data-testid="orders-supplier-filter"
              @change="onSupplierChange"
            >
              <option value="">{{ $t('business-orders.list.supplierAll') }}</option>
              <option v-for="option in supplierOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.creatorId ?? ''"
              data-testid="orders-creator-filter"
              @change="onCreatorChange"
            >
              <option value="">{{ $t('business-orders.list.creatorAll') }}</option>
              <option v-for="option in creatorOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.customerSourceId ?? ''"
              data-testid="orders-source-filter"
              @change="onCustomerSourceChange"
            >
              <option value="">{{ $t('business-orders.list.customerSourceAll') }}</option>
              <option v-for="option in sourceOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.regionId ?? ''"
              data-testid="orders-region-filter"
              @change="onRegionChange"
            >
              <option value="">{{ $t('business-orders.list.regionAll') }}</option>
              <option v-for="region in regionOptions" :key="region.value" :value="region.value">
                {{ region.label }}
              </option>
            </select>
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.routeTypeId ?? ''"
              data-testid="orders-route-type-filter"
              @change="onRouteTypeChange"
            >
              <option value="">{{ $t('business-orders.list.routeTypeAll') }}</option>
              <option v-for="type in routeTypeOptions" :key="type" :value="type">{{ type }}</option>
            </select>
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.reconciled"
              data-testid="orders-reconciled-filter"
              @change="onReconciledChange"
            >
              <option value="">{{ $t('business-orders.list.reconciledAll') }}</option>
              <option value="true">{{ $t('business-orders.list.reconciledYes') }}</option>
              <option value="false">{{ $t('business-orders.list.reconciledNo') }}</option>
            </select>
            <select
              class="form-select form-select-sm ov-filter-field"
              :value="state.customerId ?? ''"
              data-testid="orders-customer-filter"
              @change="(event) => onCustomerChange((event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ $t('business-orders.list.customerAll') }}</option>
              <option v-for="option in customerOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </div>
        </div>
      </div>

      <div v-if="loadFailed" class="alert alert-danger" data-testid="orders-load-failed">
        {{ loadFailed }}
      </div>
      <div
        v-if="filterLookupWarning"
        class="alert alert-warning py-2 d-flex align-items-center gap-2"
        data-testid="orders-filter-lookup-warning"
        role="alert"
      >
        <span>{{ filterLookupWarning }}</span>
        <button class="btn btn-sm btn-link p-0" type="button" @click="loadFilterOptions">
          {{ $t('shell.common.retry') }}
        </button>
      </div>

      <template v-if="state.view === 'list'">
        <div
          v-if="selectedRowKeys.length > 0"
          class="d-flex flex-wrap align-items-center gap-2 mb-2"
          data-testid="orders-batch-bar"
        >
          <span class="tx-sm">{{
            $t('shell.orders.selectedCount', { count: selectedRowKeys.length })
          }}</span>
          <button
            class="btn btn-sm btn-outline-success"
            type="button"
            :disabled="Boolean(batchAction)"
            @click="reconcileSelected(true)"
          >
            {{ $t('business-orders.list.batchReconcile') }}
          </button>
          <button
            class="btn btn-sm btn-outline-secondary"
            type="button"
            :disabled="Boolean(batchAction)"
            @click="reconcileSelected(false)"
          >
            {{ $t('business-orders.list.batchUnreconcile') }}
          </button>
          <button
            class="btn btn-sm btn-outline-success"
            type="button"
            :disabled="Boolean(batchAction)"
            @click="openBatchLock"
          >
            {{ $t('business-orders.list.batchLock') }}
          </button>
          <button
            class="btn btn-sm btn-outline-danger"
            type="button"
            :disabled="Boolean(batchAction)"
            @click="deleteSelected"
          >
            {{ $t('business-orders.list.batchDelete') }}
          </button>
          <button
            class="btn btn-sm btn-outline-secondary ms-auto"
            type="button"
            @click="clearSelection"
          >
            {{ $t('business-orders.list.batchClear') }}
          </button>
        </div>

        <div class="card oms-card">
          <div class="table-responsive">
            <table
              class="table oms-data-table table-hover align-middle mb-0"
              data-testid="orders-table"
            >
              <thead>
                <tr>
                  <th
                    v-for="column in visibleColumns"
                    :key="column.key"
                    :style="column.width ? { width: `${column.width}px` } : undefined"
                    :class="column.key === 'select' ? 'oms-select-col' : undefined"
                  >
                    <input
                      v-if="column.key === 'select'"
                      :checked="allSelected"
                      type="checkbox"
                      @change="(event) => toggleAll((event.target as HTMLInputElement).checked)"
                    />
                    <button
                      v-else-if="column.sort"
                      class="btn btn-link btn-sm p-0 text-decoration-none"
                      type="button"
                      @click="
                        onSort(
                          column.key === 'times' ? 'createdAt' : (column.key as OrderSortField)
                        )
                      "
                    >
                      {{ columnLabel(column.labelKey) }}
                      <i
                        class="bi"
                        :class="
                          state.sort === (column.key === 'times' ? 'createdAt' : column.key)
                            ? state.order === 'asc'
                              ? 'bi-sort-up'
                              : 'bi-sort-down'
                            : 'bi-arrow-down-up'
                        "
                      ></i>
                    </button>
                    <span v-else>{{ columnLabel(column.labelKey) }}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in items" :key="row.id">
                  <td class="oms-select-col">
                    <input
                      :checked="isSelected(row.id)"
                      type="checkbox"
                      @change="(event) => toggleSelected(row.id, (event.target as HTMLInputElement).checked)"
                    />
                  </td>
                  <td>
                    <button
                      class="btn btn-link btn-sm p-0 text-decoration-none"
                      type="button"
                      @click="openDetail(row)"
                    >
                      {{ row.orderNumber }}
                    </button>
                  </td>
                  <td>{{ row.customerName }}</td>
                  <td>{{ row.customerSource ?? '—' }}</td>
                  <td class="text-truncate" style="max-width: 160px">{{ row.routeName ?? '—' }}</td>
                  <td>
                    <div>{{ row.departureDate ?? '—' }}</div>
                    <div v-if="row.returnDate" class="text-muted tx-xs">{{ row.returnDate }}</div>
                  </td>
                  <td class="text-truncate" style="max-width: 140px">
                    {{ row.supplierName ?? '—' }}
                  </td>
                  <td class="text-end">{{ formatMoney(row.receivableTotal) }}</td>
                  <td class="text-end">{{ formatMoney(row.uncollectedAmount) }}</td>
                  <td v-if="showFinancials" class="text-end">
                    {{ formatMoney(row.payableTotal) }}
                  </td>
                  <td v-if="showFinancials" class="text-end">
                    {{ formatMoney(row.unpaidAmount) }}
                  </td>
                  <td v-if="showFinancials" class="text-end">
                    {{ formatMoney(row.profit) }}
                  </td>
                  <td>
                    <div
                      class="oms-progress"
                      :title="
                        $t(
                          showPaymentProgress
                            ? 'business-orders.list.colProgress'
                            : 'business-orders.list.colCollectionProgress'
                        )
                      "
                    >
                      <div class="oms-progress-line">
                        <span class="tx-xs text-muted">{{
                          $t('business-orders.list.progressReceive')
                        }}</span>
                        <span class="tx-xs">{{ formatMoney(rowProgress(row).collected) }}</span>
                      </div>
                      <div class="progress oms-progress-bar">
                        <div
                          class="progress-bar bg-success"
                          :style="{ width: `${rowProgress(row).receivePercent}%` }"
                        ></div>
                      </div>
                      <template v-if="showPaymentProgress">
                        <div class="oms-progress-line">
                          <span class="tx-xs text-muted">{{
                            $t('business-orders.list.progressPay')
                          }}</span>
                          <span class="tx-xs">{{ formatMoney(rowProgress(row).paid) }}</span>
                        </div>
                        <div class="progress oms-progress-bar">
                          <div
                            class="progress-bar bg-info"
                            :style="{ width: `${rowProgress(row).payPercent}%` }"
                          ></div>
                        </div>
                      </template>
                    </div>
                  </td>
                  <td>
                    <span class="oms-status-badge" :class="`oms-status-${row.status}`">
                      {{ $t(ORDER_STATUS_LABEL_KEYS[row.status]) }}
                    </span>
                    <i
                      v-if="row.reconciledAt"
                      class="bi bi-check2-circle ms-1 text-success"
                      :title="$t('business-orders.list.reconciledYes')"
                    ></i>
                  </td>
                  <td>{{ row.creatorName ?? '—' }}</td>
                  <td>
                    <div class="tx-xs">{{ formatDateTime(row.createdAt) }}</div>
                    <div class="tx-xs text-muted">{{ formatDateTime(row.updatedAt) }}</div>
                  </td>
                  <td>
                    <div class="d-flex gap-1">
                      <button class="btn btn-sm btn-light" type="button" @click="openDetail(row)">
                        {{ $t('business-orders.list.detail') }}
                      </button>
                      <button
                        v-if="canWrite"
                        class="btn btn-sm btn-light"
                        type="button"
                        @click="openDetail(row)"
                      >
                        {{ $t('shell.orders.edit') }}
                      </button>
                    </div>
                  </td>
                </tr>
                <tr v-if="items.length === 0 && !loading">
                  <td
                    :colspan="visibleColumns.length"
                    class="text-center py-5"
                    data-testid="orders-empty"
                  >
                    <div class="text-muted">
                      {{
                        canWrite
                          ? $t('business-orders.list.emptyWritable')
                          : $t('business-orders.list.empty')
                      }}
                    </div>
                    <RouterLink
                      v-if="canWrite"
                      class="btn btn-primary btn-sm mt-2"
                      to="/orders/create"
                    >
                      {{ $t('business-orders.list.createFirst') }}
                    </RouterLink>
                  </td>
                </tr>
                <tr v-if="loading && items.length === 0">
                  <td
                    :colspan="visibleColumns.length"
                    class="text-center py-4 text-muted"
                    data-testid="orders-loading"
                  >
                    {{ $t('business-orders.common.loading') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div
            v-if="total > 0"
            class="d-flex flex-wrap align-items-center justify-content-between gap-2 px-3 py-2"
            data-testid="orders-pagination"
          >
            <span class="text-muted tx-sm" data-testid="orders-pagination-text">
              {{
                $t('business-orders.list.paginationText', {
                  from: pageInfo.from,
                  to: pageInfo.to,
                  total,
                })
              }}
            </span>
            <div class="d-flex align-items-center gap-2">
              <select
                class="form-select form-select-sm"
                :value="String(state.pageSize)"
                style="width: auto"
                @change="onPageSizeChange"
              >
                <option v-for="size in ORDER_PAGE_SIZES" :key="size" :value="String(size)">
                  {{ $t('business-orders.list.pageSizeOption', { size }) }}
                </option>
              </select>
              <button
                class="btn btn-sm btn-light"
                type="button"
                :disabled="state.page <= 1"
                @click="onPageChange(state.page - 1, state.pageSize)"
              >
                ‹
              </button>
              <button
                v-for="page in visiblePages"
                :key="page"
                class="btn btn-sm"
                :class="page === state.page ? 'btn-primary' : 'btn-light'"
                type="button"
                @click="onPageChange(page, state.pageSize)"
              >
                {{ page }}
              </button>
              <button
                class="btn btn-sm btn-light"
                type="button"
                :disabled="state.page >= pageCount"
                @click="onPageChange(state.page + 1, state.pageSize)"
              >
                ›
              </button>
            </div>
          </div>
        </div>
      </template>

      <div v-else class="card oms-card" data-testid="orders-calendar">
        <div class="card-body">
          <div class="d-flex align-items-center gap-2 mb-2">
            <button class="btn btn-sm btn-light" type="button" @click="shiftMonth(-1)">‹</button>
            <strong>{{ state.month }}</strong>
            <button class="btn btn-sm btn-light" type="button" @click="shiftMonth(1)">›</button>
            <span v-if="calendarLoading" class="text-muted tx-sm">{{
              $t('business-orders.common.loading')
            }}</span>
            <span v-if="calendarTruncated" class="text-warning tx-sm ms-auto">{{
              $t('business-orders.list.calendarTruncated')
            }}</span>
          </div>
          <div class="oms-calendar">
            <div
              v-for="weekday in ['一', '二', '三', '四', '五', '六', '日']"
              :key="weekday"
              class="oms-calendar-head"
            >
              {{ weekday }}
            </div>
            <button
              v-for="(cell, index) in calendarCells"
              :key="cell.date || `blank-${index}`"
              class="oms-calendar-cell"
              :class="{ 'is-empty': !cell.date }"
              type="button"
              :disabled="!cell.date"
              @click="onCalendarDayClick(cell.date)"
            >
              <span class="oms-calendar-day">{{ cell.day || '' }}</span>
              <span
                v-if="calendarByDate.get(cell.date)?.departures.length"
                class="oms-calendar-tag is-out"
              >
                {{
                  $t('business-orders.list.calendarDepartures', {
                    count: calendarByDate.get(cell.date)?.departures.length,
                  })
                }}
              </span>
              <span
                v-if="calendarByDate.get(cell.date)?.returns.length"
                class="oms-calendar-tag is-in"
              >
                {{
                  $t('business-orders.list.calendarReturns', {
                    count: calendarByDate.get(cell.date)?.returns.length,
                  })
                }}
              </span>
            </button>
          </div>
        </div>
      </div>
    </template>

    <Modal
      v-model:open="summaryOpen"
      :footer="null"
      :title="$t('business-orders.list.summaryTitle')"
      width="520px"
    >
      <div v-if="summaryLoading" class="text-muted">{{ $t('business-orders.common.loading') }}</div>
      <template v-else>
        <table class="table table-sm mb-2">
          <tbody>
            <tr>
              <td>{{ $t('business-orders.list.summaryOrders') }}</td>
              <td class="text-end">{{ summaryRows.length }}</td>
            </tr>
            <tr>
              <td>{{ $t('business-orders.list.summaryReceivable') }}</td>
              <td class="text-end">{{ formatMoney(summaryTotals.receivable) }}</td>
            </tr>
            <tr>
              <td>{{ $t('business-orders.list.summaryUncollected') }}</td>
              <td class="text-end">{{ formatMoney(summaryTotals.uncollected) }}</td>
            </tr>
            <tr v-if="showFinancials">
              <td>{{ $t('business-orders.list.summaryPayable') }}</td>
              <td class="text-end">{{ formatMoney(summaryTotals.payable) }}</td>
            </tr>
            <tr v-if="showFinancials">
              <td>{{ $t('business-orders.list.summaryUnpaid') }}</td>
              <td class="text-end">{{ formatMoney(summaryTotals.unpaid) }}</td>
            </tr>
            <tr v-if="showFinancials">
              <td>{{ $t('business-orders.list.summaryProfit') }}</td>
              <td class="text-end">{{ formatMoney(summaryTotals.profit) }}</td>
            </tr>
          </tbody>
        </table>
        <p class="text-muted tx-sm mb-0">
          {{
            summaryCapped
              ? $t('business-orders.list.summaryCapped', { count: summaryRows.length })
              : $t('business-orders.list.summaryScope', { count: summaryRows.length })
          }}
        </p>
      </template>
    </Modal>

    <Modal
      v-model:open="batchLockOpen"
      :confirm-loading="batchAction === 'lock'"
      :ok-text="$t('business-orders.list.batchLock')"
      :title="$t('shell.orders.batchLockTitle')"
      @ok="submitBatchLock"
    >
      <p class="text-muted tx-sm">
        {{ $t('business-orders.list.batchLockHint', { count: selectedRowKeys.length }) }}
      </p>
      <Textarea
        v-model:value="batchLockReason"
        :rows="3"
        :placeholder="$t('shell.orders.reasonPlaceholder')"
      />
      <p v-if="batchLockError" class="text-danger tx-sm mb-0 mt-1">{{ batchLockError }}</p>
    </Modal>

    <OrderDetailDrawer
      :can-apply="canApply"
      :can-approve-modify="canApproveModify"
      :can-write="canWrite"
      :open="detailOpen"
      :order-id="detailOrderId"
      :seed="detailSeed"
      @changed="onChanged"
      @edit="openEdit"
      @update:open="onDetailOpenChange"
    />
    <OrderFormModal v-model:open="formOpen" :order="editingOrder" @saved="onSaved" />
  </div>
</template>

<style scoped>
.orders-page .oms-select-col {
  text-align: center;
  width: 40px;
}
.orders-page .ov-search-input {
  min-width: 200px;
  width: 220px;
}
.orders-page .ov-filter-field {
  min-width: 140px;
  width: auto;
}
.oms-data-table th {
  white-space: nowrap;
}
.oms-data-table th button {
  color: inherit;
  font-weight: 600;
}
.oms-data-table tbody td {
  white-space: nowrap;
}
.oms-status-badge {
  border-radius: 10px;
  display: inline-block;
  font-size: 12px;
  padding: 1px 8px;
}
.oms-status-booking {
  background: #fff7e6;
  color: #ad6800;
}
.oms-status-active {
  background: #e6f4ff;
  color: #0958d9;
}
.oms-status-completed {
  background: #f6ffed;
  color: #237804;
}
.oms-status-cancelled {
  background: #f5f5f5;
  color: #595959;
}
.oms-progress {
  min-width: 120px;
}
.oms-progress-line {
  display: flex;
  justify-content: space-between;
  line-height: 1.4;
}
.oms-progress-bar {
  height: 4px;
  margin-bottom: 2px;
}
.oms-calendar {
  display: grid;
  gap: 2px;
  grid-template-columns: repeat(7, minmax(0, 1fr));
}
.oms-calendar-head {
  color: #8c8c8c;
  font-size: 12px;
  padding: 4px;
  text-align: center;
}
.oms-calendar-cell {
  background: #fff;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 84px;
  padding: 4px;
  text-align: left;
}
.oms-calendar-cell.is-empty {
  background: transparent;
  border-color: transparent;
}
.oms-calendar-day {
  font-size: 12px;
  font-weight: 600;
}
.oms-calendar-tag {
  border-radius: 4px;
  font-size: 11px;
  padding: 0 4px;
}
.oms-calendar-tag.is-out {
  background: #e6f4ff;
  color: #0958d9;
}
.oms-calendar-tag.is-in {
  background: #f6ffed;
  color: #237804;
}
</style>
