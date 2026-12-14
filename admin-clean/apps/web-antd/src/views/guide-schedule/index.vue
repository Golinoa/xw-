<script setup lang="ts">
import type { GuideScheduleItem, Permission } from '@erp/contracts';

import type { DayEntries, ScheduleEntry, ScheduleQuery } from './schedule-grid';

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, Calendar, Tag } from 'ant-design-vue';
import dayjs, { type Dayjs } from 'dayjs';

import { ApiClientError } from '#/lib/api-client';
import { displayText } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import GuidesDrawer from '#/views/guides/guides-drawer.vue';

import {
  EMPTY_DAY,
  groupByDate,
  guideLoad,
  readScheduleQuery,
  scheduleQueryToRoute,
  scheduleRange,
  shiftMonth,
  summarizeMonth,
  toMonthKey,
} from './schedule-grid';

defineOptions({ name: 'GuideSchedule' });

/**
 * 导游排期月历。
 *
 * 数据源：GET /api/guides/schedule?from&to（契约 guideScheduleItem）。一趟请求拿整月，
 * 网格、当日面板、导游负载与撞团全部由这一批条目在本地算 —— 排期是「看」的页面，
 * 逐日再请求一遍只会让翻月变慢。
 *
 * 导游 = 订单上的 guide_id 指向的导游主数据。没有指派导游的团照样出现在格子里（标灰），
 * 但不计入负载和撞团：没派人不等于冲突，而是待办。导游主数据在本页的抽屉里维护
 * （不新增侧栏项），停用后离线即可，不必再回订单页找负责人。
 */

const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.GUIDE_READ));

function currentMonthKey(): string {
  const now = dayjs();
  return toMonthKey(now.year(), now.month() + 1);
}

const state = reactive<ScheduleQuery>(readScheduleQuery(route.query, currentMonthKey()));

const items = ref<GuideScheduleItem[]>([]);
const loading = ref(false);
const loadFailed = ref('');
const forbidden = ref(false);
const manageOpen = ref(false);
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

/** 整月的「某天有哪些团 + 当天撞团」，网格与右侧面板共用这一份结果。 */
const days = computed(() => groupByDate(items.value));
const summary = computed(() => summarizeMonth(days.value));
const monthOrderCount = computed(() => summary.value.orderCount);
const monthConflictCount = computed(() => summary.value.conflictDays);

const calendarValue = computed(() =>
  state.date ? dayjs(state.date) : dayjs(`${state.month}-01`),
);

function cellOfDate(current: Dayjs): DayEntries {
  return days.value.get(current.format('YYYY-MM-DD')) ?? EMPTY_DAY;
}

const selectedEntries = computed<ScheduleEntry[]>(() =>
  state.date ? (days.value.get(state.date)?.entries ?? []) : [],
);
const selectedLoad = computed(() => guideLoad(selectedEntries.value));
const selectedConflicts = computed(() =>
  state.date ? (days.value.get(state.date)?.conflicts ?? []) : [],
);

async function load() {
  if (!canRead.value) {
    forbidden.value = true;
    return;
  }
  forbidden.value = false;
  const range = scheduleRange(state.month);
  if (!range) return;
  const seq = (requestSeq += 1);
  loading.value = true;
  loadFailed.value = '';
  try {
    const result = await authStore.api.call('getGuideSchedule', {
      body: { from: range.from, to: range.to },
    });
    if (seq !== requestSeq) return;
    items.value = result.items;
  } catch (error_) {
    if (seq !== requestSeq) return;
    items.value = [];
    if (error_ instanceof ApiClientError && error_.status === 403) {
      forbidden.value = true;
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

/** 月份与选中日都进地址栏，刷新/分享后停在同一屏。 */
function applyState(patch: Partial<ScheduleQuery>) {
  const monthChanged = patch.month !== undefined && patch.month !== state.month;
  Object.assign(state, patch);
  void router.replace({ query: scheduleQueryToRoute(state) });
  if (monthChanged) void load();
}

function changeMonth(delta: number) {
  const next = shiftMonth(monthParts.value.year, monthParts.value.month, delta);
  applyState({ date: undefined, month: toMonthKey(next.year, next.month) });
}

function backToThisMonth() {
  const month = currentMonthKey();
  if (month === state.month) {
    applyState({ date: undefined });
    return;
  }
  applyState({ date: undefined, month });
}

/**
 * 点日期：同一天再点一次取消选中。
 * Calendar 会渲染上/下月的补位日，点中它们时顺带把月份一起切过去，
 * 否则面板会停在另一个月，和地址栏里的 month 对不上。
 */
function onCalendarSelect(date: Dayjs) {
  const iso = date.format('YYYY-MM-DD');
  const targetMonth = toMonthKey(date.year(), date.month() + 1);
  if (targetMonth !== state.month) {
    applyState({ date: iso, month: targetMonth });
    return;
  }
  applyState({ date: iso === state.date ? undefined : iso });
}

function renderNoHeader() {
  return null;
}

function entryLine(entry: ScheduleEntry): string {
  const parts = [
    displayText(entry.customerName),
    $t('business-resources.guideSchedule.entryPeople', { count: entry.personCount }),
  ];
  if (entry.routeName) parts.push(entry.routeName);
  return parts.join(' · ');
}

function guideLabel(entry: ScheduleEntry): string {
  return entry.guideId
    ? displayText(entry.guideName)
    : $t('business-resources.guideSchedule.guideUnassigned');
}

function openManage() {
  manageOpen.value = true;
}

/** 导游主数据变动后重排期：停用/新增会改变格子里的导游名。 */
function onGuidesChanged() {
  void load();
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
          <Button size="small" type="primary" ghost @click="openManage">
            {{ $t('business-resources.guideSchedule.manageGuides') }}
          </Button>
          <span class="ms-auto text-muted small">
            {{ $t('business-resources.guideSchedule.summaryOrders') }} {{ monthOrderCount }} ·
            {{ $t('business-resources.guideSchedule.summaryConflicts') }} {{ monthConflictCount }}
          </span>
        </div>
      </div>

      <p class="text-muted small mb-3">
        {{ $t('business-resources.guideSchedule.manageHint') }}
      </p>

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

    <GuidesDrawer v-model:open="manageOpen" @changed="onGuidesChanged" />
  </div>
</template>
