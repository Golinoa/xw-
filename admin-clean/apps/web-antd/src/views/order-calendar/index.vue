<script setup lang="ts">
import type { OrderCalendarDay, OrderCalendarEntry, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Page } from '@vben/common-ui';

import {
  authorizationForRole,
  CALENDAR_MAX_ROWS,
  MAX_CALENDAR_YEAR,
  MIN_CALENDAR_YEAR,
  PERMISSIONS,
} from '@erp/contracts';
import { Alert, Button, Calendar, Card, Select, Tag } from 'ant-design-vue';
import dayjs, { type Dayjs } from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import type { CalendarState, QueryInput } from './calendar-display';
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
  selectedDate.value
    ? entriesOn(days.value, selectedDate.value)
    : { departures: [], returns: [] },
);

const selectedHasTrips = computed(
  () => selectedEntries.value.departures.length + selectedEntries.value.returns.length > 0,
);
const monthIsEmpty = computed(() => days.value.length === 0 && !loading.value);

function isSameState(a: CalendarState, b: CalendarState): boolean {
  return a.year === b.year && a.month === b.month;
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
      body: { month: state.month, year: state.year },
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
    if (error_ instanceof ApiClientError && ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)) {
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
  <Page :description="$t('calendar.description')" :title="$t('calendar.title')">
    <Alert
      v-if="!canRead || forbidden"
      :message="$t('calendar.forbidden')"
      show-icon
      type="warning"
    />
    <template v-else>
      <Alert
        v-if="truncated"
        class="mb-4"
        :message="$t('calendar.truncated', { limit: CALENDAR_MAX_ROWS })"
        show-icon
        type="warning"
      />
      <div
        v-if="loadFailed"
        class="mb-4 flex items-center gap-2 text-sm text-red-600"
        role="alert"
      >
        <span>{{ loadFailed }}</span>
        <Button size="small" @click="load">{{ $t('calendar.retry') }}</Button>
      </div>

      <div class="mb-3 flex flex-wrap items-center gap-3">
        <span class="text-sm">{{ $t('calendar.yearSelect') }}</span>
        <Select v-model:value="selectedYear" :options="yearOptions" class="w-28" />
        <span class="text-sm">{{ $t('calendar.monthSelect') }}</span>
        <Select v-model:value="selectedMonth" :options="monthOptions" class="w-24" />
        <Button size="small" @click="changeMonth(-1)">{{ $t('calendar.prevMonth') }}</Button>
        <span class="text-base font-semibold">
          {{ $t('calendar.monthLabel', { month: state.month, year: state.year }) }}
        </span>
        <Button size="small" @click="changeMonth(1)">{{ $t('calendar.nextMonth') }}</Button>
        <Button size="small" @click="backToThisMonth">{{ $t('calendar.backToThisMonth') }}</Button>
        <span class="ml-auto text-sm text-muted-foreground">
          {{ $t('calendar.orderCount', { count: orderCount }) }}
        </span>
      </div>
      <p class="mb-3 text-xs text-muted-foreground">{{ windowLabel }}</p>

      <Alert
        v-if="monthIsEmpty && !loadFailed"
        class="mb-4"
        :message="$t('calendar.noTripsThisMonth')"
        show-icon
        type="info"
      />

      <div class="flex flex-col gap-4 lg:flex-row">
        <Card class="flex-1" :loading="loading">
          <Calendar
            :header-render="renderNoHeader"
            :value="calendarValue"
            fullscreen
            @select="onCalendarSelect"
          >
            <template #dateCellRender="{ current }">
              <div class="text-xs leading-tight">
                <div class="font-medium">{{ current.date() }}</div>
                <Tag v-if="countsOf(current).dep > 0" class="mr-1 mt-1" color="blue">
                  {{ $t('calendar.departureTag', { count: countsOf(current).dep }) }}
                </Tag>
                <Tag v-if="countsOf(current).ret > 0" class="mt-1" color="green">
                  {{ $t('calendar.returnTag', { count: countsOf(current).ret }) }}
                </Tag>
                <div v-if="isCrowded(current)" class="mt-1 text-red-600">
                  {{ $t('calendar.crowded', { count: countsOf(current).dep }) }}
                </div>
              </div>
            </template>
          </Calendar>
        </Card>

        <Card class="w-full lg:w-96" size="small">
          <p v-if="!selectedDate" class="text-sm text-muted-foreground">
            {{ $t('calendar.noTripsSelected') }}
          </p>
          <template v-else>
            <h3 class="mb-2 text-sm font-semibold">
              {{ $t('calendar.selectedDay', { date: selectedDate }) }}
            </h3>
            <p v-if="!selectedHasTrips" class="text-sm text-muted-foreground">
              {{ $t('calendar.emptyTrips') }}
            </p>
            <template v-else>
              <section v-if="selectedEntries.departures.length > 0" class="mb-4">
                <h4 class="mb-1 text-xs font-semibold">{{ $t('calendar.departures') }}</h4>
                <ul class="space-y-2">
                  <li
                    v-for="entry in selectedEntries.departures"
                    :key="entry.orderId"
                    class="text-sm"
                  >
                    <Button type="link" size="small" class="p-0" @click="openOrder(entry)">
                      {{ entry.orderNumber }}
                    </Button>
                    <div>{{ displayText(entry.customerName) }} · {{ displayText(entry.routeName) }}</div>
                    <div class="text-xs text-muted-foreground">{{ entryLabel(entry) }}</div>
                  </li>
                </ul>
              </section>
              <section v-if="selectedEntries.returns.length > 0">
                <h4 class="mb-1 text-xs font-semibold">{{ $t('calendar.returns') }}</h4>
                <ul class="space-y-2">
                  <li
                    v-for="entry in selectedEntries.returns"
                    :key="entry.orderId"
                    class="text-sm"
                  >
                    <Button type="link" size="small" class="p-0" @click="openOrder(entry)">
                      {{ entry.orderNumber }}
                    </Button>
                    <div>{{ displayText(entry.customerName) }} · {{ displayText(entry.routeName) }}</div>
                    <div class="text-xs text-muted-foreground">{{ entryLabel(entry) }}</div>
                  </li>
                </ul>
              </section>
            </template>
          </template>
        </Card>
      </div>
    </template>
  </Page>
</template>
