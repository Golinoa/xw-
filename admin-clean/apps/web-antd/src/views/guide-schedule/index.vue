<script setup lang="ts">
import type { OrderListItem, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Page } from '@vben/common-ui';
import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Alert, Button, Card, Tag } from 'ant-design-vue';
import dayjs from 'dayjs';
import { ApiClientError } from '#/lib/api-client';
import { displayText } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import type { ScheduleEntry, ScheduleQuery } from './schedule-grid';
import {
  WEEKDAY_LABEL_KEYS,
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

const weekdayLabels = computed(() => WEEKDAY_LABEL_KEYS.map((key) => $t(key)));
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
    if (error_ instanceof ApiClientError && ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)) {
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

function selectDay(cell: DayCell) {
  if (!cell.inMonth) return;
  void applyState({ date: cell.date === state.date ? undefined : cell.date });
}

function cellClass(cell: DayCell): string {
  const base = 'min-h-[92px] border p-2 text-left align-top transition';
  if (!cell.inMonth) return `${base} bg-gray-50 text-gray-400`;
  if (cell.conflicts.length > 0) return `${base} border-red-400 bg-red-50`;
  if (cell.date === state.date) return `${base} border-blue-400 bg-blue-50`;
  return `${base} bg-white`;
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
  <Page :description="$t('business-resources.guideSchedule.description')" :title="$t('business-resources.guideSchedule.title')">
    <Alert
      v-if="!canRead || forbidden"
      :message="$t('business-resources.guideSchedule.forbidden')"
      show-icon
      type="warning"
    />
    <template v-else>
      <Alert
        class="mb-4"
        :message="$t('business-resources.guideSchedule.sourceNotice')"
        show-icon
        type="info"
      />
      <Alert
        v-if="truncatedTotal > 0"
        class="mb-4"
        :message="$t('business-resources.guideSchedule.truncated', { limit: MONTH_ORDER_LIMIT })"
        show-icon
        type="warning"
      />
      <p v-if="loadFailed" class="mb-4 text-sm text-red-600" role="alert">{{ loadFailed }}</p>

      <div class="flex flex-col gap-4 lg:flex-row">
        <Card class="flex-1" :loading="loading">
          <div class="mb-3 flex flex-wrap items-center gap-3">
            <Button size="small" @click="changeMonth(-1)">{{ $t('business-resources.guideSchedule.prevMonth') }}</Button>
            <span class="text-base font-semibold">{{ monthLabel }}</span>
            <Button size="small" @click="changeMonth(1)">{{ $t('business-resources.guideSchedule.nextMonth') }}</Button>
            <Button size="small" @click="backToThisMonth">{{ $t('business-resources.guideSchedule.thisMonth') }}</Button>
            <span class="ml-auto text-sm text-muted-foreground">
              {{ $t('business-resources.guideSchedule.summaryOrders') }} {{ monthOrderCount }} ·
              {{ $t('business-resources.guideSchedule.summaryConflicts') }} {{ monthConflictCount }}
            </span>
          </div>

          <table class="w-full table-fixed border-collapse text-xs">
            <thead>
              <tr>
                <th
                  v-for="(label, index) in weekdayLabels"
                  :key="index"
                  class="border bg-gray-50 px-2 py-2 text-center font-medium"
                >
                  {{ label }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="rowIndex in Math.ceil(dayCells.length / 7)" :key="rowIndex">
                <td
                  v-for="cell in dayCells.slice((rowIndex - 1) * 7, rowIndex * 7)"
                  :key="cell.date"
                  :class="cellClass(cell)"
                  @click="selectDay(cell)"
                >
                  <div class="mb-1 flex items-center justify-between">
                    <span class="font-semibold">{{ cell.day }}</span>
                    <Tag v-if="cell.conflicts.length > 0" color="red">
                      {{ cell.conflicts.length }}
                    </Tag>
                  </div>
                  <div
                    v-for="entry in cell.entries"
                    :key="entry.orderId"
                    class="mb-1 truncate"
                    :class="cell.conflicts.some((conflict) => conflict.guideId === entry.guideId) ? 'text-red-600' : ''"
                  >
                    {{ entryLine(entry) }}
                    <span class="block text-[11px] text-muted-foreground">{{ guideLabel(entry) }}</span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </Card>

        <Card class="w-full lg:w-80" size="small">
          <p v-if="!state.date" class="text-sm text-muted-foreground">
            {{ $t('business-resources.guideSchedule.selectHint') }}
          </p>
          <template v-else>
            <h3 class="mb-2 text-sm font-semibold">
              {{ $t('business-resources.guideSchedule.selectedDayTitle', { date: state.date }) }}
            </h3>
            <p v-if="selectedEntries.length === 0" class="text-sm text-muted-foreground">
              {{ $t('business-resources.guideSchedule.dayEmpty') }}
            </p>
            <template v-else>
              <ul class="mb-4 list-disc pl-4 text-sm">
                <li v-for="entry in selectedEntries" :key="entry.orderId">
                  <span class="font-medium">{{ displayText(entry.orderNumber) }}</span>
                  · {{ entryLine(entry) }}
                  <span class="block text-xs text-muted-foreground">{{ guideLabel(entry) }}</span>
                </li>
              </ul>

              <h4 class="mb-1 text-xs font-semibold">{{ $t('business-resources.guideSchedule.loadTitle') }}</h4>
              <p v-if="selectedLoad.length === 0" class="mb-4 text-xs text-muted-foreground">
                {{ $t('business-resources.guideSchedule.loadEmpty') }}
              </p>
              <ul v-else class="mb-4 list-none text-xs">
                <li v-for="load in selectedLoad" :key="load.guideId">
                  {{ $t('business-resources.guideSchedule.loadItem', { count: load.count, guide: load.guideName }) }}
                </li>
              </ul>

              <p v-if="selectedConflicts.length === 0" class="text-xs text-green-600">
                {{ $t('business-resources.guideSchedule.noConflict') }}
              </p>
              <template v-else>
                <div v-for="conflict in selectedConflicts" :key="conflict.guideId" class="mb-2">
                  <p class="text-xs font-semibold text-red-600">
                    {{ $t('business-resources.guideSchedule.conflictTitle', { count: conflict.count, guide: conflict.guideName }) }}
                  </p>
                  <p class="text-xs text-red-600">{{ $t('business-resources.guideSchedule.conflictHint') }}</p>
                </div>
              </template>
            </template>
          </template>
        </Card>
      </div>
    </template>
  </Page>
</template>
