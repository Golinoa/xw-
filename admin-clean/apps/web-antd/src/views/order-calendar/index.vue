<script setup lang="ts">
import type { OrderCalendarDay, OrderCalendarEntry, OrderType, Permission } from '@erp/contracts';

import type { CalendarState, QueryInput } from './calendar-display';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  authorizationForRole,
  CALENDAR_MAX_ROWS,
  MAX_CALENDAR_YEAR,
  MIN_CALENDAR_YEAR,
  ORDER_TYPES,
  PERMISSIONS,
} from '@erp/contracts';
import { Button, Calendar, Select, Tag } from 'ant-design-vue';
import dayjs, { type Dayjs } from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  busyLevel,
  calendarQuery,
  daySummary,
  entriesOn,
  monthKeyOf,
  monthRange,
  parseCalendarQuery,
  shiftMonth,
} from './calendar-display';

defineOptions({ name: 'OrderCalendar' });

/** 地址栏是月份状态的唯一来源；选中日只留在组件内，不塞进 URL。 */
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

function currentNow(): CalendarState {
  const today = dayjs();
  return { month: today.month() + 1, year: today.year() };
}

const state = reactive<CalendarState>(parseCalendarQuery(route.query as QueryInput, currentNow()));

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));

const days = ref<OrderCalendarDay[]>([]);
const orderCount = ref(0);
const truncated = ref(false);
const windowLabel = ref('');
const selectedDate = ref<string | undefined>(undefined);
const loading = ref(false);
const loadFailed = ref('');
const forbidden = ref(false);
let requestSeq = 0;

const summaries = computed(() => daySummary(days.value));

function countsOf(current: Dayjs): { dep: number; ret: number } {
  const summary = summaries.value.get(current.format('YYYY-MM-DD'));
  return { dep: summary?.departureCount ?? 0, ret: summary?.returnCount ?? 0 };
}

function isCrowded(current: Dayjs): boolean {
  const counts = countsOf(current);
  return busyLevel(counts.dep, counts.ret) === 'crowded';
}

function renderNoHeader(): null {
  return null;
}

const calendarValue = computed(() => dayjs(`${monthKeyOf(state.year, state.month)}-01`));

const yearOptions = Array.from(
  { length: MAX_CALENDAR_YEAR - MIN_CALENDAR_YEAR + 1 },
  (_unused, index) => MIN_CALENDAR_YEAR + index,
).map((year) => ({ label: String(year), value: year }));

const monthOptions = Array.from({ length: 12 }, (_unused, index) => index + 1).map((month) => ({
  label: String(month),
  value: month,
}));

/**
 * 订单类型筛选项。第一项是「全部」而不是默认某一种：
 * 月历默认应该回答「这个月有哪些团」，替用户筛掉一半比多显示更难被发现。
 */
const orderTypeOptions = computed(() => [
  { label: $t('calendar.orderTypeAll'), value: 'all' },
  ...ORDER_TYPES.map((type) => ({
    label: $t(`calendar.orderType.${type}`),
    value: type,
  })),
]);

const selectedOrderType = computed({
  get: () => state.orderType ?? 'all',
  set: (value: 'all' | OrderType) => {
    void applyState({ orderType: value === 'all' ? undefined : value });
  },
});

const selectedYear = computed({
  get: () => state.year,
  set: (value: number) => {
    void applyState({ year: value });
  },
});

const selectedMonth = computed({
  get: () => state.month,
  set: (value: number) => {
    void applyState({ month: value });
  },
});

const selectedEntries = computed(() =>
  selectedDate.value ? entriesOn(days.value, selectedDate.value) : { departures: [], returns: [] },
);

const selectedHasTrips = computed(
  () => selectedEntries.value.departures.length + selectedEntries.value.returns.length > 0,
);
const monthIsEmpty = computed(() => days.value.length === 0 && !loading.value);

function isSameState(a: CalendarState, b: CalendarState): boolean {
  return a.year === b.year && a.month === b.month && a.orderType === b.orderType;
}

async function load() {
  if (!canRead.value) {
    days.value = [];
    orderCount.value = 0;
    truncated.value = false;
    loading.value = false;
    forbidden.value = true;
    return;
  }
  const seq = ++requestSeq;
  forbidden.value = false;
  loading.value = true;
  loadFailed.value = '';
  const range = monthRange(state.year, state.month);
  windowLabel.value = `${range.from} ~ ${range.to}`;
  try {
    const result = await authStore.api.call('getOrderCalendar', {
      // orderType 缺省不传：契约里它是可选的，传 undefined 会被序列化成 "undefined" 字样，
      // 在 query string 里就是一个非法枚举值。
      body: {
        month: state.month,
        year: state.year,
        ...(state.orderType ? { orderType: state.orderType } : {}),
      },
    });
    if (seq !== requestSeq) return;
    days.value = result.days;
    orderCount.value = result.orderCount;
    truncated.value = result.truncated;
    windowLabel.value = `${result.from} ~ ${result.to}`;
  } catch (error_) {
    if (seq !== requestSeq) return;
    days.value = [];
    orderCount.value = 0;
    truncated.value = false;
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
      forbidden.value = true;
    }
    loadFailed.value =
      error_ instanceof ApiClientError ? error_.message : $t('calendar.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function applyState(patch: Partial<CalendarState>) {
  Object.assign(state, patch);
  selectedDate.value = undefined;
  await router.replace({ query: calendarQuery(state) });
  await load();
}

function changeMonth(delta: number) {
  const next = shiftMonth(state.year, state.month, delta);
  void applyState(next);
}

function backToThisMonth() {
  void applyState(currentNow());
}

/**
 * 「今天」：跳到本月并把今天选中。
 *
 * 与「回到本月」不是一回事：那个只换月份、不选日，点完之后右侧还是空的。
 * 目标站的「今天」按钮就是回到当天，两者都留着是因为回月不选日也是常见需求。
 */
function jumpToToday() {
  const today = dayjs();
  const next: CalendarState = {
    month: today.month() + 1,
    year: today.year(),
    ...(state.orderType ? { orderType: state.orderType } : {}),
  };
  void applyState(next).then(() => {
    selectedDate.value = today.format('YYYY-MM-DD');
  });
}

function onCalendarSelect(date: Dayjs) {
  const iso = date.format('YYYY-MM-DD');
  const year = date.year();
  const month = date.month() + 1;
  if (year < MIN_CALENDAR_YEAR || year > MAX_CALENDAR_YEAR) return;
  if (year !== state.year || month !== state.month) {
    void applyState({ month, year });
    return;
  }
  selectedDate.value = selectedDate.value === iso ? undefined : iso;
}

function openOrder(entry: OrderCalendarEntry) {
  void router.push(`/orders?keyword=${encodeURIComponent(entry.orderNumber)}`);
}

function entryLabel(entry: OrderCalendarEntry): string {
  return $t('calendar.entryMeta', {
    people: entry.personCount,
    status: entry.status,
    total: formatMoney(entry.receivableTotal),
    type: entry.orderType,
  });
}

watch(
  () => route.query,
  (query) => {
    const next = parseCalendarQuery(query as QueryInput, currentNow());
    if (isSameState(state, next)) return;
    Object.assign(state, next);
    selectedDate.value = undefined;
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
  <div class="target-page order-calendar-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('calendar.title') }}</h5>
      <p class="mb-0">{{ $t('calendar.description') }}</p>
    </div>

    <div v-if="!canRead || forbidden" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('calendar.forbidden') }}
    </div>

    <template v-else>
      <div v-if="truncated" class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>
        {{ $t('calendar.truncated', { limit: CALENDAR_MAX_ROWS }) }}
      </div>

      <div v-if="loadFailed" class="alert alert-danger" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">{{ loadFailed }}</span>
          <Button size="small" @click="load">{{ $t('calendar.retry') }}</Button>
        </div>
      </div>

      <div class="card oms-card oms-filter-card">
        <div class="card-body d-flex flex-wrap align-items-center gap-2">
          <span class="small text-muted">{{ $t('calendar.yearSelect') }}</span>
          <Select v-model:value="selectedYear" :options="yearOptions" style="width: 112px" />
          <span class="small text-muted">{{ $t('calendar.monthSelect') }}</span>
          <Select v-model:value="selectedMonth" :options="monthOptions" style="width: 96px" />
          <span class="small text-muted">{{ $t('calendar.orderTypeLabel') }}</span>
          <Select
            v-model:value="selectedOrderType"
            :options="orderTypeOptions"
            style="width: 128px"
            data-testid="calendar-order-type"
          />
          <Button size="small" @click="changeMonth(-1)">{{ $t('calendar.prevMonth') }}</Button>
          <span class="fw-semibold">{{
            $t('calendar.monthLabel', { month: state.month, year: state.year })
          }}</span>
          <Button size="small" @click="changeMonth(1)">{{ $t('calendar.nextMonth') }}</Button>
          <Button size="small" @click="backToThisMonth">
{{
            $t('calendar.backToThisMonth')
          }}
</Button>
          <Button size="small" data-testid="calendar-today" @click="jumpToToday">
            {{ $t('calendar.today') }}
          </Button>
          <span class="ms-auto text-muted small">
            {{ $t('calendar.orderCount', { count: orderCount }) }}
          </span>
        </div>
      </div>

      <div class="d-flex flex-wrap gap-3 small text-muted mb-2">
        <span>{{ windowLabel }}</span>
        <span data-testid="calendar-legend">{{ $t('calendar.legend') }}</span>
      </div>

      <div v-if="monthIsEmpty && !loadFailed" class="alert alert-info" role="alert">
        <i class="bi bi-info-circle me-2"></i>
        {{
          state.orderType
            ? $t('calendar.noTripsThisMonthFiltered', {
                type: $t(`calendar.orderType.${state.orderType}`),
              })
            : $t('calendar.noTripsThisMonth')
        }}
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
                  <!-- 日期数字由 antd Calendar 自己在格子右上角渲染，这里只放当天的出团/回团标记，避免同一个日期印两遍。 -->
                  <div class="small lh-sm">
                    <Tag v-if="countsOf(current).dep > 0" class="me-1 mt-1" color="blue">
                      {{ $t('calendar.departureTag', { count: countsOf(current).dep }) }}
                    </Tag>
                    <Tag v-if="countsOf(current).ret > 0" class="mt-1" color="green">
                      {{ $t('calendar.returnTag', { count: countsOf(current).ret }) }}
                    </Tag>
                    <div v-if="isCrowded(current)" class="mt-1 text-danger">
                      {{ $t('calendar.crowded', { count: countsOf(current).dep }) }}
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
              <p v-if="!selectedDate" class="text-muted small mb-0">
                {{ $t('calendar.noTripsSelected') }}
              </p>
              <template v-else>
                <h6 class="mb-2">{{ $t('calendar.selectedDay', { date: selectedDate }) }}</h6>
                <p v-if="!selectedHasTrips" class="text-muted small mb-0">
                  {{ $t('calendar.emptyTrips') }}
                </p>
                <template v-else>
                  <section v-if="selectedEntries.departures.length > 0" class="mb-3">
                    <h6 class="small text-muted mb-1">{{ $t('calendar.departures') }}</h6>
                    <ul class="list-unstyled mb-0">
                      <li
                        v-for="entry in selectedEntries.departures"
                        :key="entry.orderId"
                        class="mb-2 small"
                      >
                        <Button class="p-0" size="small" type="link" @click="openOrder(entry)">
                          {{ entry.orderNumber }}
                        </Button>
                        <div>
                          {{ displayText(entry.customerName) }} · {{ displayText(entry.routeName) }}
                        </div>
                        <div class="text-muted">{{ entryLabel(entry) }}</div>
                      </li>
                    </ul>
                  </section>
                  <section v-if="selectedEntries.returns.length > 0">
                    <h6 class="small text-muted mb-1">{{ $t('calendar.returns') }}</h6>
                    <ul class="list-unstyled mb-0">
                      <li
                        v-for="entry in selectedEntries.returns"
                        :key="entry.orderId"
                        class="mb-2 small"
                      >
                        <Button class="p-0" size="small" type="link" @click="openOrder(entry)">
                          {{ entry.orderNumber }}
                        </Button>
                        <div>
                          {{ displayText(entry.customerName) }} · {{ displayText(entry.routeName) }}
                        </div>
                        <div class="text-muted">{{ entryLabel(entry) }}</div>
                      </li>
                    </ul>
                  </section>
                </template>
              </template>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
