<script lang="ts" setup>
import type {
  AuditEvent,
  DashboardOverviewResponse,
  DashboardRole,
  DashboardRoleMetrics,
  HomeRemindersResponse,
  ReportResponse,
} from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { Page } from '@vben/common-ui';

import { authorizationForRole, type Permission, PERMISSIONS } from '@erp/contracts';
import { Alert, Badge, Button, Card, Table, Tag } from 'ant-design-vue';

import NotificationDrawer from '#/components/notification-drawer.vue';
import { ApiClientError } from '#/lib/api-client';
import { formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import DashboardCharts from './dashboard-charts.vue';
import MemberManagementPanel from './member-management-panel.vue';
import {
  buildKpiCards,
  type KpiCard,
  monthRangeOf,
  recentActivities,
  type ReportKpi,
  sumTotals,
  todayIso,
  TODO_LEAD_STAGES,
  todoRows,
} from './workbench-display';

/**
 * 仪表盘。
 *
 * 五个 KPI 全部来自真实端点，没有一个是前端编的：
 * - 本月订单数 / 本月应收 / 本月已收 ← getTenantReport（按订单创建日期，已取消不计）；
 *   已收只算 finance.confirmedIn，审批中的 pendingIn 不进「已收」。
 * - 待审申请数 ← listFinanceApplications(status=pending) 的 total。
 * - 待办线索数 ← listLeads 按「我负责 + 未成交阶段」逐阶段取 total 相加
 *   （不加 ownerId 就会把全公司线索算成我的待办）。
 *
 * 待办三条各自跳真实路由：/review（收付款审核）、/orders?departureFrom=今天&departureTo=今天、
 * /leads。最近动态取 listAuditEvents 前 8 条；没有审计权限的角色看到的是说明而不是空表。
 */
defineOptions({ name: 'Workbench' });

const authStore = useAuthStore();
const router = useRouter();

const organization = computed(() => authStore.currentOrganization);
const isAdmin = computed(() => organization.value?.role === 'admin');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canReadOrders = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canReadAudit = computed(() => permissions.value.includes(PERMISSIONS.AUDIT_READ));

const loading = ref(true);
const errorText = ref('');
const report = ref<null | ReportResponse>(null);
const overview = ref<DashboardOverviewResponse | null>(null);
const pendingApplications = ref<null | number>(null);
const todoLeadTotal = ref<null | number>(null);
const departuresToday = ref<null | number>(null);
const activities = ref<AuditEvent[]>([]);
const activityError = ref('');
const activityLoading = ref(false);
const unreadCount = ref(0);
const drawerOpen = ref(false);

/**
 * 岗位视图（客户确认稿 §一 表 2）：销售 / 计调 / 财务各看各的指标。
 *
 * 数据由 `getDashboardRoles` 返回（服务端按 RLS 的数据范围收窄：销售只看
 * 自己负责的单，计调/财务看全部）。这里的 role 是服务端给的**当前岗位**，
 * 前端不自己算。
 */
const roleMetrics = ref<DashboardRoleMetrics | null>(null);
const roleName = ref<DashboardRole | null>(null);

/** 本周提醒（当周出团/下团、已付/未付）。与岗位指标并行加载。 */
const reminders = ref<HomeRemindersResponse | null>(null);

const kpiCards = computed<KpiCard[]>(() =>
  buildKpiCards({
    pendingApplications: pendingApplications.value,
    report: report.value,
    todoLeads: todoLeadTotal.value,
  })
);

const reportKpi = computed<ReportKpi>(() => ({
  orderCount: report.value?.overview.orderCount ?? null,
  receivableTotal: report.value?.overview.receivableTotal ?? null,
  receivedTotal: report.value?.finance.confirmedIn ?? null,
}));

const todos = computed(() =>
  todoRows({
    applications: pendingApplications.value,
    departures: departuresToday.value,
    leads: todoLeadTotal.value,
  })
);

const activityRows = computed(() => recentActivities(activities.value));

const activityColumns = computed(() => [
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('workbench.activityColTime'), width: 180 },
  { dataIndex: 'actor', key: 'actor', title: $t('workbench.activityColActor'), width: 120 },
  { dataIndex: 'object', key: 'object', title: $t('workbench.activityColObject'), width: 180 },
  { dataIndex: 'action', key: 'action', title: $t('workbench.activityColAction'), width: 180 },
  { dataIndex: 'summary', key: 'summary', title: $t('workbench.activityColSummary') },
]);

const KPI_LABEL_KEYS: Record<KpiCard['key'], string> = {
  kpiMyLeads: 'workbench.kpiMyLeads',
  kpiOrders: 'workbench.kpiOrders',
  kpiPendingApplications: 'workbench.kpiPendingApplications',
  kpiReceivable: 'workbench.kpiReceivable',
  kpiReceived: 'workbench.kpiReceived',
};

const TODO_LABEL_KEYS: Record<'applications' | 'departures' | 'leads', [string, string]> = {
  applications: ['workbench.todoApplications', 'workbench.todoApplicationsHint'],
  departures: ['workbench.todoDepartures', 'workbench.todoDeparturesHint'],
  leads: ['workbench.todoLeads', 'workbench.todoLeadsHint'],
};

const TODO_GO_KEYS: Record<'applications' | 'departures' | 'leads', string> = {
  applications: 'workbench.todoGoApplications',
  departures: 'workbench.todoGoDepartures',
  leads: 'workbench.todoGoLeads',
};

function kpiText(card: KpiCard): string {
  if (card.value === null) return $t('workbench.metricUnavailable');
  return card.format === 'money' ? formatMoney(card.value) : String(card.value);
}

async function loadReport() {
  if (!canReadOrders.value) {
    report.value = null;
    return;
  }
  report.value = await authStore.api.call('getTenantReport', { body: monthRangeOf() });
}

async function loadOverview() {
  if (!canReadOrders.value) {
    overview.value = null;
    return;
  }
  const range = monthRangeOf();
  overview.value = await authStore.api.call('getDashboardOverview', { body: range });
}

async function loadPendingApplications() {
  if (!canReadOrders.value) {
    pendingApplications.value = null;
    return;
  }
  const result = await authStore.api.call('listFinanceApplications', {
    body: { page: 1, pageSize: 1, status: 'pending' },
  });
  pendingApplications.value = result.total;
}

async function loadTodoLeads() {
  const ownerId = authStore.session?.user.id;
  if (!canReadOrders.value || !ownerId) {
    todoLeadTotal.value = null;
    return;
  }
  const totals = await Promise.all(
    TODO_LEAD_STAGES.map(async (stage) => {
      const result = await authStore.api.call('listLeads', {
        body: { order: 'desc', ownerId, page: 1, pageSize: 1, sort: 'createdAt', stage },
      });
      return result.total;
    })
  );
  todoLeadTotal.value = sumTotals(totals);
}

async function loadDepartures() {
  if (!canReadOrders.value) {
    departuresToday.value = null;
    return;
  }
  const today = todayIso();
  const result = await authStore.api.call('listOrders', {
    body: { departureFrom: today, departureTo: today, page: 1, pageSize: 1 },
  });
  departuresToday.value = result.total;
}

async function loadActivities() {
  if (!canReadAudit.value) {
    activities.value = [];
    return;
  }
  activityLoading.value = true;
  activityError.value = '';
  try {
    const result = await authStore.api.call('listAuditEvents', {
      body: { order: 'desc', page: 1, pageSize: 8, sort: 'createdAt' },
    });
    activities.value = result.items;
  } catch (error) {
    activities.value = [];
    activityError.value =
      error instanceof ApiClientError ? error.message : $t('workbench.activityFailed');
  } finally {
    activityLoading.value = false;
  }
}

async function loadUnread() {
  try {
    const result = await authStore.api.call('notificationUnreadCount');
    unreadCount.value = result.count;
  } catch {
    // 角标失败不影响主流程，静默归零。
    unreadCount.value = 0;
  }
}

/**
 * 岗位视图指标（客户确认稿 §一 表 2）。
 *
 * 区间与既有 KPI 一致（本月）。失败不挡整页：置空即可——
 * 岗位卡片只是补充信息，没有它 KPI 与待办仍然可看。
 */
async function loadRoleMetrics() {
  if (!canReadOrders.value) {
    roleMetrics.value = null;
    roleName.value = null;
    return;
  }
  try {
    const result = await authStore.api.call('getDashboardRoles', {
      body: monthRangeOf(),
    });
    roleMetrics.value = result.metrics;
    roleName.value = result.role;
  } catch {
    roleMetrics.value = null;
    roleName.value = null;
  }
}

/** 本周提醒（当周出团/下团、已付/未付）。失败静默置空。 */
async function loadReminders() {
  if (!canReadOrders.value) {
    reminders.value = null;
    return;
  }
  try {
    reminders.value = await authStore.api.call('getHomeReminders', { body: {} });
  } catch {
    reminders.value = null;
  }
}

/**
 * 四个指标并发取。任一失败时把失败原因整块提示，但仍把已拿到的填上：
 * 单项失败不该让整页空白，也不该显示 0 冒充「没有」。
 */
async function load() {
  loading.value = true;
  errorText.value = '';
  const results = await Promise.allSettled([
    loadReport(),
    loadOverview(),
    loadPendingApplications(),
    loadTodoLeads(),
    loadDepartures(),
    // 岗位视图与提醒：失败静默（内部 catch），不进 failures 提示。
    loadRoleMetrics(),
    loadReminders(),
  ]);
  const failures = results.filter((result) => result.status === 'rejected');
  if (failures.length > 0) {
    const first = failures[0] as PromiseRejectedResult;
    errorText.value =
      first.reason instanceof ApiClientError ? first.reason.message : $t('workbench.loadFailed');
  }
  loading.value = false;
}

function refresh() {
  void load();
  void loadActivities();
  void loadUnread();
}

function onRead(count: number) {
  unreadCount.value = Math.max(0, unreadCount.value - count);
}

async function goOrderByDeparture() {
  await router.push({
    path: '/orders',
    query: { departureFrom: todayIso(), departureTo: todayIso() },
  });
}

onMounted(() => {
  void load();
  void loadActivities();
  void loadUnread();
});
</script>

<template>
  <Page :description="$t('shell.workbench.description')" :title="$t('shell.workbench.title')">
    <Card>
      <p v-if="!authStore.initialized" class="text-muted-foreground" role="status">
        {{ $t('shell.workbench.loading') }}
      </p>
      <p v-else-if="!organization" data-testid="no-membership">
        {{ $t('shell.workbench.noMembership') }}
      </p>
      <template v-else>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-lg font-semibold">{{ organization.organizationName }}</h3>
            <dl class="mt-2 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt class="text-muted-foreground">{{ $t('shell.workbench.role') }}</dt>
                <dd data-testid="workbench-role">
                  {{ $t(`shell.role.${organization.role}`) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted-foreground">{{ $t('shell.workbench.account') }}</dt>
                <dd data-testid="workbench-account">{{ authStore.session?.user.email }}</dd>
              </div>
            </dl>
          </div>
          <div class="flex items-center gap-2">
            <Badge :count="unreadCount" :overflow-count="99">
              <Button data-testid="workbench-notification-entry" @click="drawerOpen = true">
                {{ $t('workbench.notificationEntry') }}
              </Button>
            </Badge>
            <Button :loading="loading" data-testid="workbench-reload" @click="refresh">
              {{ $t('common.reload') }}
            </Button>
          </div>
        </div>
      </template>
    </Card>

    <Alert
      v-if="errorText"
      class="mt-4"
      data-testid="workbench-error"
      show-icon
      type="warning"
      :message="errorText"
    />

    <Alert
      v-if="!canReadOrders"
      class="mt-4"
      data-testid="workbench-no-order-permission"
      show-icon
      type="info"
      :message="$t('workbench.todoUnavailable')"
    />

    <Card class="mt-4" :title="$t('workbench.kpiKicker')">
      <p class="mb-4 text-sm text-muted-foreground">{{ $t('workbench.kpiNote') }}</p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card
          v-for="card in kpiCards"
          :key="card.key"
          :data-testid="`workbench-${card.key}`"
          size="small"
          type="inner"
        >
          <div class="text-sm text-muted-foreground">{{ $t(KPI_LABEL_KEYS[card.key]) }}</div>
          <div class="mt-1 text-xl font-semibold">{{ kpiText(card) }}</div>
        </Card>
      </div>
      <p class="mt-4 text-sm text-muted-foreground">
        {{ $t('workbench.kpiNoteScope', { from: monthRangeOf().from, to: monthRangeOf().to }) }} ·
        {{ $t('workbench.kpiOrders') }}
        {{ reportKpi.orderCount ?? $t('workbench.metricUnavailable') }}
      </p>
    </Card>

    <!-- 岗位视图（客户确认稿 §一 表 2）：销售 / 计调 / 财务各看各的指标。 -->
    <Card v-if="roleMetrics" class="mt-4" :title="$t('workbench.roleMetricsTitle')">
      <p class="mb-4 text-sm text-muted-foreground">
        {{ $t(`workbench.roleView.${roleName ?? 'operator'}`) }}
      </p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card size="small" type="inner" data-testid="workbench-role-order-count">
          <div class="text-sm text-muted-foreground">
            {{ $t('workbench.roleMetrics.orderCount') }}
          </div>
          <div class="mt-1 text-xl font-semibold">{{ roleMetrics.orderCount }}</div>
        </Card>
        <Card size="small" type="inner" data-testid="workbench-role-received">
          <div class="text-sm text-muted-foreground">
            {{ $t('workbench.roleMetrics.receivedAmount') }}
          </div>
          <div class="mt-1 text-xl font-semibold">
            {{ formatMoney(roleMetrics.receivedAmount) }}
          </div>
        </Card>
        <Card size="small" type="inner" data-testid="workbench-role-uncollected">
          <div class="text-sm text-muted-foreground">
            {{ $t('workbench.roleMetrics.uncollectedAmount') }}
          </div>
          <div class="mt-1 text-xl font-semibold">
            {{ formatMoney(roleMetrics.uncollectedAmount) }}
          </div>
        </Card>
        <Card size="small" type="inner" data-testid="workbench-role-sealed">
          <div class="text-sm text-muted-foreground">
            {{ $t('workbench.roleMetrics.sealedCount') }}
          </div>
          <div class="mt-1 text-xl font-semibold">{{ roleMetrics.sealedCount }}</div>
        </Card>
      </div>
    </Card>

    <!-- 本周提醒（客户确认稿 §一 表 2「建议提醒」列）。 -->
    <Card v-if="reminders" class="mt-4" :title="$t('workbench.remindersTitle')">
      <p class="mb-4 text-sm text-muted-foreground">
        {{ $t('workbench.remindersRange', { from: reminders.weekStart, to: reminders.weekEnd }) }}
      </p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card size="small" type="inner" data-testid="workbench-reminders-departing">
          <div class="text-sm text-muted-foreground">{{ $t('workbench.remindersDeparting') }}</div>
          <div class="mt-1 text-xl font-semibold">{{ reminders.departingCount }}</div>
        </Card>
        <Card size="small" type="inner" data-testid="workbench-reminders-returning">
          <div class="text-sm text-muted-foreground">{{ $t('workbench.remindersReturning') }}</div>
          <div class="mt-1 text-xl font-semibold">{{ reminders.returningCount }}</div>
        </Card>
        <Card size="small" type="inner" data-testid="workbench-reminders-paid">
          <div class="text-sm text-muted-foreground">{{ $t('workbench.remindersPaid') }}</div>
          <div class="mt-1 text-xl font-semibold">{{ formatMoney(reminders.paidAmount) }}</div>
          <div class="mt-1 text-xs text-muted-foreground">{{ reminders.paidPercent }}%</div>
        </Card>
        <Card size="small" type="inner" data-testid="workbench-reminders-unpaid">
          <div class="text-sm text-muted-foreground">{{ $t('workbench.remindersUnpaid') }}</div>
          <div class="mt-1 text-xl font-semibold">{{ formatMoney(reminders.unpaidAmount) }}</div>
          <div class="mt-1 text-xs text-muted-foreground">{{ reminders.unpaidPercent }}%</div>
        </Card>
      </div>
    </Card>

    <Card class="mt-4" :title="$t('workbench.chartsTitle')">
      <DashboardCharts :overview="overview" />
    </Card>

    <Card class="mt-4" :title="$t('workbench.todoTitle')">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card v-for="row in todos" :key="row.key" size="small" type="inner">
          <div class="text-sm font-medium">{{ $t(TODO_LABEL_KEYS[row.key][0]) }}</div>
          <div class="mt-1 text-2xl font-semibold">
            {{ row.count ?? $t('workbench.metricUnavailable') }}
          </div>
          <p class="mt-1 text-xs text-muted-foreground">{{ $t(TODO_LABEL_KEYS[row.key][1]) }}</p>
          <Button
            v-if="row.key === 'departures'"
            class="mt-2 px-0"
            size="small"
            type="link"
            data-testid="workbench-go-departures"
            @click="goOrderByDeparture"
          >
            {{ $t(TODO_GO_KEYS[row.key]) }}
          </Button>
          <Button
            v-else
            class="mt-2 px-0"
            size="small"
            type="link"
            :data-testid="`workbench-go-${row.key}`"
            @click="router.push(row.to)"
          >
            {{ $t(TODO_GO_KEYS[row.key]) }}
          </Button>
        </Card>
      </div>
    </Card>

    <Card class="mt-4" :title="$t('workbench.activityTitle')">
      <template #extra>
        <Button
          size="small"
          type="link"
          data-testid="workbench-activity-view-all"
          @click="router.push('/audit-logs')"
        >
          {{ $t('workbench.activityViewAll') }}
        </Button>
      </template>
      <Alert
        v-if="!canReadAudit"
        data-testid="workbench-activity-no-permission"
        show-icon
        type="info"
        :message="$t('workbench.activityNoPermission')"
      />
      <template v-else>
        <Alert
          v-if="activityError"
          class="mb-3"
          data-testid="workbench-activity-error"
          show-icon
          type="warning"
          :message="activityError"
        />
        <Table
          :columns="activityColumns"
          :data-source="activityRows"
          :loading="activityLoading"
          :locale="{ emptyText: $t('workbench.activityEmpty') }"
          :pagination="false"
          row-key="id"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'createdAt'">
              {{ formatDateTime(record.createdAt) }}
            </template>
            <template v-else-if="column.key === 'actor'">
              <span v-if="record.actor">{{ record.actor }}</span>
              <span v-else class="text-muted-foreground">{{ $t('common.notAvailable') }}</span>
            </template>
            <template v-else-if="column.key === 'object'">
              <span v-if="record.object">{{ record.object }}</span>
              <span v-else class="text-muted-foreground">{{ $t('common.notAvailable') }}</span>
            </template>
            <template v-else-if="column.key === 'action'">
              <Tag>{{ record.action }}</Tag>
            </template>
            <template v-else-if="column.key === 'summary'">
              {{ record.summary }}
            </template>
          </template>
        </Table>
      </template>
    </Card>

    <MemberManagementPanel v-if="isAdmin" class="mt-4" />

    <NotificationDrawer v-model:open="drawerOpen" @read="onRead" />
  </Page>
</template>
