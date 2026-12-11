<script setup lang="ts">
import type { OrderListItem, Permission } from '@erp/contracts';

import type { ScheduleEntry, ScheduleQuery } from './schedule-grid';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, Calendar, Tag } from 'ant-design-vue';
import dayjs, { type Dayjs } from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { displayText } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  conflictGroups,
  entriesForDate,
  guideLoad,
  monthFirstDay,
  monthGrid,
  monthLastDay,
  readScheduleQuery,
  scheduleQueryToRoute,
  shiftMonth,
  toMonthKey,
} from './schedule-grid';

defineOptions({ name: 'GuideSchedule' });

/**
 * 导游排期月历。
 *
 * 契约缺口的处理方式（页面 Alert 里也写明）：
 * 契约里没有「导游」实体，也没有任何 guide / leader 字段（contracts 全目录 grep 命中 0 条）。
 * 可用的只有订单归属：departureOwnerId（计调负责人）优先、salesOwnerId（销售负责人）兜底，
 * 姓名由 listMembers 映射。所以「导游」在本页 = 订单负责人，这一语义必须显式说明，
 * 否则运营会以为系统里有导游主数据而在这里找不到维护入口。
 *
 * 取数：契约没有 calendar / schedule 端点，只有 orderListQuerySchema 的团期区间过滤，
 * 因此按「该月 1 号 ~ 该月最后一天」拉一次订单列表，网格与当日面板全部由这一批订单在本地算。
 */

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

/** 单次最多取多少单团期；超过就截断并在页面上说明，不静默缩小范围。 */
const MONTH_ORDER_LIMIT = 100;

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));

function currentMonthKey(): string {
  const now = dayjs();
  return toMonthKey(now.year(), now.month() + 1);
}

const state = reactive<ScheduleQuery>(readScheduleQuery(route.query, currentMonthKey()));

const orders = ref<OrderListItem[]>([]);
const memberNames = ref<Map<string, string>>(new Map());
const loading = ref(false);
const loadFailed = ref('');
const forbidden = ref(false);
const truncatedTotal = ref(0);
let requestSeq = 0;

const monthParts = computed(() => {
  const [yearText, monthText] = state.month.split('-');
  return { month: Number(monthText), year: Number(yearText) };
});

const monthLabel = computed(() =>
  $t('business-resources.guideSchedule.monthLabel', {
    month: monthParts.value.month,
    year: monthParts.value.year,
  }),
);

// 星期表头不再由本页渲染：antd Calendar 用 dayjs locale 的 firstDayOfWeek 自己排，
// 和 schedule-grid 的「周一 = 0」在 zh-CN 下一致，不必再手工喂一遍文案。
const grid = computed(() => monthGrid(monthParts.value.year, monthParts.value.month));

const nameOf = (userId: string): string | undefined => memberNames.value.get(userId);

/** 每天一行：出团条目 + 当天撞团分组。表格与右侧面板共用同一份计算结果。 */
interface DayCell {
  conflicts: ReturnType<typeof conflictGroups>;
  date: string;
  day: number;
  entries: ScheduleEntry[];
  inMonth: boolean;
}

const dayCells = computed<DayCell[]>(() =>
  grid.value.map((cell) => {
    const entries = entriesForDate(orders.value, cell.date, nameOf);
    return {
      conflicts: conflictGroups(entries),
      date: cell.date,
      day: cell.day,
      entries,
      inMonth: cell.inMonth,
    };
  }),
);

const monthOrderCount = computed(() => orders.value.length);
const monthConflictCount = computed(() => {
  const guides = new Set<string>();
  for (const cell of dayCells.value) {
    for (const conflict of cell.conflicts) guides.add(conflict.guideId);
  }
  return guides.size;
});

/**
 * Calendar 的受控值：有选中日就用它，没有就用当月 1 号。
 * 用「当月 1 号」兜底是为了让面板始终停在 state.month——值一旦是 undefined，
 * 组件会退回今天所在的月份，和地址栏里的月份对不上。
 */
const calendarValue = computed(() => (state.date ? dayjs(state.date) : dayjs(state.month)));

/** 日期字符串（YYYY-MM-DD）→ 当天格子，供 Calendar 的 dateCellRender 按日期取数据。 */
const dayCellByIsoDate = computed(() => {
  const map = new Map<string, DayCell>();
  for (const cell of dayCells.value) map.set(cell.date, cell);
  return map;
});

/** 月视图会渲染上/下月的补位日；取不到就给空格子，省得插槽里到处判空。 */
const EMPTY_DAY_CELL: DayCell = { conflicts: [], date: '', day: 0, entries: [], inMonth: true };
function cellOfDate(date: Dayjs): DayCell {
  return dayCellByIsoDate.value.get(date.format('YYYY-MM-DD')) ?? EMPTY_DAY_CELL;
}

/** 内置表头（年/月下拉 + 月/年切换）本页用不上：换月走上面的工具条，返回 null 把它关掉。 */
function renderNoHeader(): null {
  return null;
}

const selectedCell = computed(() => {
  if (!state.date) return null;
  return dayCells.value.find((cell) => cell.date === state.date) ?? null;
});

const selectedEntries = computed<ScheduleEntry[]>(() => selectedCell.value?.entries ?? []);
const selectedLoad = computed(() => guideLoad(selectedEntries.value));
const selectedConflicts = computed(() => conflictGroups(selectedEntries.value));

function entryLine(entry: ScheduleEntry): string {
  const people = $t('business-resources.guideSchedule.entryPeople', { count: entry.personCount });
  return `${displayText(entry.routeName)} · ${people}`;
}

function guideLabel(entry: ScheduleEntry): string {
  if (!entry.guideId) return $t('business-resources.guideSchedule.guideUnassigned');
  if (entry.guideSource === 'sales') {
    return `${entry.guideName}（${$t('business-resources.guideSchedule.guideSourceSales')}）`;
  }
  return entry.guideName;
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
    // 成员列表失败只影响人名显示，grid 里会退化成 id 前 8 位；不能因此把整个排期判成加载失败。
    memberNames.value = new Map();
  }
}

async function load() {
  if (!canRead.value) {
    orders.value = [];
    forbidden.value = true;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  forbidden.value = false;
  loading.value = true;
  loadFailed.value = '';
  truncatedTotal.value = 0;
  try {
    const page = await authStore.api.call('listOrders', {
      body: {
        departureFrom: monthFirstDay(monthParts.value.year, monthParts.value.month),
        departureTo: monthLastDay(monthParts.value.year, monthParts.value.month),
        order: 'asc',
        page: 1,
        pageSize: MONTH_ORDER_LIMIT,
        sort: 'departureDate',
      },
    });
    if (seq !== requestSeq) return;
    orders.value = page.items;
    truncatedTotal.value = page.total > MONTH_ORDER_LIMIT ? page.total : 0;
    await loadMembers();
  } catch (error_) {
    if (seq !== requestSeq) return;
    orders.value = [];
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
          : $t('business-resources.guideSchedule.loadFailed');
    }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function applyState(patch: Partial<ScheduleQuery>) {
  Object.assign(state, patch);
  await router.replace({ query: scheduleQueryToRoute(state) });
  await load();
}

function changeMonth(delta: number) {
  const next = shiftMonth(monthParts.value.year, monthParts.value.month, delta);
  // 换月后清掉选中日：上个月的日期留在地址栏会让右侧面板指向一个不存在的格子。
  void applyState({ date: undefined, month: toMonthKey(next.year, next.month) });
}

function backToThisMonth() {
  void applyState({ date: undefined, month: currentMonthKey() });
}

/**
 * 点日期：同一天再点一次取消选中。
 * Calendar 会渲染上/下月的补位日，点中它们时顺带把月份一起切过去——
 * 原来手写表格对这些格子是直接 return 的，但组件版里若只改选中日不改月份，
 * 面板会停在另一个月，和地址栏里的 month 对不上，所以这里选择跟过去。
 */
function onCalendarSelect(date: Dayjs) {
  const iso = date.format('YYYY-MM-DD');
  const targetMonth = toMonthKey(date.year(), date.month() + 1);
  if (targetMonth !== state.month) {
    void applyState({ date: iso, month: targetMonth });
    return;
  }
  void applyState({ date: iso === state.date ? undefined : iso });
}

watch(
  () => route.query,
  (query) => {
    const next = readScheduleQuery(query, currentMonthKey());
    if (next.month === state.month && next.date === state.date) return;
    const monthChanged = next.month !== state.month;
    Object.assign(state, next);
    if (monthChanged) {
      void load();
    }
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
  <div class="target-page guide-schedule-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('business-resources.guideSchedule.title') }}</h5>
      <p class="mb-0">{{ $t('business-resources.guideSchedule.description') }}</p>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i
      >{{ $t('business-resources.guideSchedule.forbidden') }}
    </div>

    <template v-else>
      <div class="alert alert-info" role="alert">
        <i class="bi bi-info-circle me-2"></i
        >{{ $t('business-resources.guideSchedule.sourceNotice') }}
      </div>
      <div v-if="truncatedTotal > 0" class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>
        {{ $t('business-resources.guideSchedule.truncated', { limit: MONTH_ORDER_LIMIT }) }}
      </div>
      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <i class="bi bi-x-circle me-2"></i>{{ loadFailed }}
      </div>

      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-center gap-2">
          <Button size="small" @click="changeMonth(-1)">
            {{ $t('business-resources.guideSchedule.prevMonth') }}
          </Button>
          <span class="fw-semibold">{{ monthLabel }}</span>
          <Button size="small" @click="changeMonth(1)">
            {{ $t('business-resources.guideSchedule.nextMonth') }}
          </Button>
          <Button size="small" @click="backToThisMonth">
            {{ $t('business-resources.guideSchedule.thisMonth') }}
          </Button>
          <span class="ms-auto text-muted small">
            {{ $t('business-resources.guideSchedule.summaryOrders') }} {{ monthOrderCount }} ·
            {{ $t('business-resources.guideSchedule.summaryConflicts') }} {{ monthConflictCount }}
          </span>
        </div>
      </div>

      <div class="row g-3">
        <div class="col-12 col-xl-8">
          <div class="card oms-card">
            <div class="card-body">
              <Calendar
                :header-render="renderNoHeader"
                :value="calendarValue"
                fullscreen
                @select="onCalendarSelect"
              >
                <template #dateCellRender="{ current }">
                  <div class="small lh-sm">
                    <Tag
                      v-if="cellOfDate(current).conflicts.length > 0"
                      class="me-1 mb-1"
                      color="red"
                    >
                      {{ cellOfDate(current).conflicts.length }}
                    </Tag>
                    <div
                      v-for="entry in cellOfDate(current).entries"
                      :key="entry.orderId"
                      class="mb-1"
                      style="overflow-wrap: anywhere"
                      :class="
                        cellOfDate(current).conflicts.some(
                          (conflict) => conflict.guideId === entry.guideId,
                        )
                          ? 'text-danger'
                          : ''
                      "
                    >
                      {{ entryLine(entry) }}
                      <span class="d-block text-muted" style="font-size: 11px">
                        {{ guideLabel(entry) }}
                      </span>
                    </div>
                  </div>
                </template>
              </Calendar>
            </div>
          </div>
        </div>

        <div class="col-12 col-xl-4">
          <div class="card oms-card h-100">
            <div class="card-body">
              <p v-if="!state.date" class="text-muted small mb-0">
                {{ $t('business-resources.guideSchedule.selectHint') }}
              </p>
              <template v-else>
                <h6 class="mb-2">
                  {{
                    $t('business-resources.guideSchedule.selectedDayTitle', { date: state.date })
                  }}
                </h6>
                <p v-if="selectedEntries.length === 0" class="text-muted small mb-0">
                  {{ $t('business-resources.guideSchedule.dayEmpty') }}
                </p>
                <template v-else>
                  <ul class="small mb-3 ps-3">
                    <li v-for="entry in selectedEntries" :key="entry.orderId" class="mb-1">
                      <span class="fw-semibold">{{ displayText(entry.orderNumber) }}</span>
                      · {{ entryLine(entry) }}
                      <span class="d-block text-muted" style="font-size: 11px">
                        {{ guideLabel(entry) }}
                      </span>
                    </li>
                  </ul>

                  <h6 class="small text-muted mb-1">
                    {{ $t('business-resources.guideSchedule.loadTitle') }}
                  </h6>
                  <p
                    v-if="selectedLoad.length === 0"
                    class="text-muted mb-3"
                    style="font-size: 11px"
                  >
                    {{ $t('business-resources.guideSchedule.loadEmpty') }}
                  </p>
                  <ul v-else class="list-unstyled mb-3" style="font-size: 11px">
                    <li v-for="item in selectedLoad" :key="item.guideId">
                      {{
                        $t('business-resources.guideSchedule.loadItem', {
                          count: item.count,
                          guide: item.guideName,
                        })
                      }}
                    </li>
                  </ul>

                  <p
                    v-if="selectedConflicts.length === 0"
                    class="text-success mb-0"
                    style="font-size: 11px"
                  >
                    {{ $t('business-resources.guideSchedule.noConflict') }}
                  </p>
                  <template v-else>
                    <div v-for="conflict in selectedConflicts" :key="conflict.guideId" class="mb-2">
                      <p class="text-danger fw-semibold mb-0" style="font-size: 11px">
                        {{
                          $t('business-resources.guideSchedule.conflictTitle', {
                            count: conflict.count,
                            guide: conflict.guideName,
                          })
                        }}
                      </p>
                      <p class="text-danger mb-0" style="font-size: 11px">
                        {{ $t('business-resources.guideSchedule.conflictHint') }}
                      </p>
                    </div>
                  </template>
                </template>
              </template>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
