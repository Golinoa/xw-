<script lang="ts" setup>
import type {
  Lead,
  LeadFunnelResponse,
  LeadStage,
  OrganizationMember,
  Permission,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Input,
  InputNumber,
  message,
  Modal,
  Popconfirm,
  Select,
  SelectOption,
  Textarea,
  Tooltip,
} from 'ant-design-vue';

import { ApiClientError, ContractViolationError } from '#/lib/api-client';
import { displayText, formatDateTime, formatMoney, formatRatio } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  budgetFilled,
  canConvert,
  canTransition,
  funnelRows,
  isFollowUpDetailValid,
  LEAD_STAGES_ORDER,
  maskPhone,
  nextStages,
  shareOf,
  stageLabelKey,
  stageTagColor,
  toIsoDateTime,
  unknownFunnelStages,
} from '../lead-display';

/**
 * CRM 线索主列表（浅色 OMS 版）。
 *
 * 视觉层用 Bootstrap/OMS 卡片与表格对齐目标站；业务层一字不改：
 * - 列表 listLeads，只看公海是服务端 inPool；
 * - 跟进 followUpLead 仅负责人本人、阶段与正文同提；
 * - 认领/分配/转客户/转订单保留二次确认；
 * - 漏斗按本月新建线索 + 当前阶段统计。
 */
defineOptions({ name: 'CrmLeads' });

const authStore = useAuthStore();
const router = useRouter();

const loading = ref(true);
const errorText = ref('');
const items = ref<Lead[]>([]);
const total = ref(0);
const createOpen = ref(false);
const followUpOpen = ref(false);
const assignOpen = ref(false);
const saving = ref(false);
const busyId = ref<null | string>(null);
const current = ref<Lead | null>(null);
const members = ref<OrganizationMember[]>([]);
const membersLoading = ref(false);
const membersError = ref('');
const assignOwnerId = ref<string | undefined>(undefined);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));
const canManageMembers = computed(() => permissions.value.includes(PERMISSIONS.MEMBER_MANAGE));

const filters = reactive({
  inPool: false,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  stage: '' as '' | LeadStage,
});
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / filters.pageSize)));

const createForm = reactive({
  adultCount: 2,
  budgetMax: 0,
  budgetMin: 0,
  childCount: 0,
  departureCity: '',
  destination: '',
  email: '',
  expectedDate: '',
  intentLevel: '中',
  name: '',
  phone: '',
  remark: '',
  source: '',
  tripType: '跟团游',
  wechat: '',
});
const followUpForm = reactive({
  detail: '',
  nextFollowUpAt: '',
  stage: 'contacting' as LeadStage,
});

const stageFilterOptions = computed(() =>
  LEAD_STAGES_ORDER.map((stage) => ({ label: $t(stageLabelKey(stage)), value: stage })),
);

const followUpStageOptions = computed(() => {
  const lead = current.value;
  if (!lead) return [];
  const stages: LeadStage[] = [lead.stage, ...nextStages(lead.stage)];
  return [...new Set(stages)].map((stage) => ({
    label: $t(stageLabelKey(stage)),
    value: stage,
  }));
});

const memberOptions = computed(() =>
  members.value.map((member) => ({
    label: member.displayName ?? member.userId.slice(0, 8),
    value: member.userId,
  })),
);

const columns = computed(() => [
  { dataIndex: 'name', key: 'name', title: $t('leads.colLead') },
  { dataIndex: 'source', key: 'source', title: $t('leads.colSourceDestination') },
  { dataIndex: 'budgetMax', key: 'budget', title: $t('leads.colBudget'), width: 180 },
  { dataIndex: 'stage', key: 'stage', title: $t('leads.colStage'), width: 110 },
  { dataIndex: 'ownerName', key: 'ownerName', title: $t('leads.colOwner'), width: 120 },
  {
    dataIndex: 'nextFollowUpAt',
    key: 'nextFollowUpAt',
    title: $t('leads.colNextFollowUp'),
    width: 170,
  },
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('leads.colCreatedAt'), width: 170 },
  { key: 'action', title: $t('leads.colAction'), width: 300 },
]);

function stageBadgeClass(stage: LeadStage): string {
  const color = stageTagColor(stage);
  const map: Record<string, string> = {
    blue: 'bg-primary',
    cyan: 'bg-info text-dark',
    geekblue: 'bg-primary',
    purple: 'bg-primary',
    gold: 'bg-warning text-dark',
    orange: 'bg-warning text-dark',
    green: 'bg-success',
    red: 'bg-danger',
    default: 'bg-secondary',
  };
  return map[color] ?? 'bg-secondary';
}

const funnel = ref<LeadFunnelResponse | null>(null);
const funnelError = ref('');
const funnelRowsView = computed(() => funnelRows(funnel.value));
const funnelUnknown = computed(() => unknownFunnelStages(funnel.value));
const funnelOrderRatio = computed(() =>
  funnel.value ? shareOf(funnel.value.convertedOrders, funnel.value.total) : null,
);

function monthRange() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    from: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-01',
    to: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
  };
}

async function loadFunnel() {
  if (!canRead.value) {
    funnel.value = null;
    return;
  }
  try {
    funnel.value = await authStore.api.call('getLeadFunnel', { body: monthRange() });
    funnelError.value = '';
  } catch (error) {
    funnel.value = null;
    funnelError.value = error instanceof ApiClientError ? error.message : $t('leads.funnelFailed');
  }
}

let requestSeq = 0;

async function load() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('listLeads', {
      body: {
        inPool: filters.inPool,
        order: 'desc',
        page: filters.page,
        pageSize: filters.pageSize,
        sort: 'createdAt',
        ...(filters.stage ? { stage: filters.stage } : {}),
      },
    });
    if (seq !== requestSeq) return;
    items.value = result.items;
    total.value = result.total;
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    errorText.value = error instanceof ApiClientError ? error.message : $t('leads.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function loadMembers() {
  if (!canManageMembers.value) return;
  const organizationId = authStore.currentOrganization?.organizationId;
  if (!organizationId) {
    members.value = [];
    return;
  }
  membersLoading.value = true;
  membersError.value = '';
  try {
    const result = await authStore.api.call('listMembers', { params: { id: organizationId } });
    members.value = result.members.filter((member) => member.status === 'active');
  } catch (error) {
    members.value = [];
    membersError.value = error instanceof ApiClientError ? error.message : $t('leads.assignFailed');
  } finally {
    membersLoading.value = false;
  }
}

function isOwnLead(lead: Lead): boolean {
  const userId = authStore.session?.user.id;
  return Boolean(userId) && lead.ownerId === userId;
}

function refresh() {
  void load();
  void loadFunnel();
}

async function claim(lead: Lead) {
  if (!canWrite.value) {
    message.warning($t('leads.claimFailed'));
    return;
  }
  busyId.value = lead.id;
  try {
    await authStore.api.call('claimLead', { body: { leadId: lead.id, version: lead.version } });
    message.success($t('leads.claimed'));
    refresh();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leads.claimFailed'));
  } finally {
    busyId.value = null;
  }
}

async function convertCustomer(lead: Lead) {
  busyId.value = lead.id;
  try {
    await authStore.api.call('convertLead', { body: { leadId: lead.id } });
    message.success($t('leads.convertCustomerDone'));
    refresh();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leads.convertFailed'));
  } finally {
    busyId.value = null;
  }
}

async function convertToOrder(lead: Lead) {
  busyId.value = lead.id;
  try {
    await authStore.api.call('convertLeadToOrder', {
      body: { leadId: lead.id, version: lead.version },
    });
    message.success($t('leads.convertOrderDone'));
    refresh();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leads.convertFailed'));
  } finally {
    busyId.value = null;
  }
}

const REQUIRED_CREATE_FIELDS = [
  ['name', 'leads.formName'],
  ['phone', 'leads.formPhone'],
  ['source', 'leads.formSource'],
  ['destination', 'leads.formDestination'],
  ['departureCity', 'leads.formDepartureCity'],
  ['expectedDate', 'leads.formExpectedDate'],
] as const;

function missingCreateLabels(): string[] {
  return REQUIRED_CREATE_FIELDS.filter(([key]) => String(createForm[key] ?? '').trim() === '').map(
    ([, labelKey]) => $t(labelKey),
  );
}

async function createLead() {
  const missing = missingCreateLabels();
  if (missing.length > 0) {
    errorText.value = $t('leads.createRequired', { fields: missing.join('、') });
    return;
  }
  saving.value = true;
  try {
    await authStore.api.call('createLead', {
      body: {
        adultCount: createForm.adultCount,
        budgetMax: createForm.budgetMax,
        budgetMin: createForm.budgetMin,
        childCount: createForm.childCount,
        departureCity: createForm.departureCity.trim(),
        destination: createForm.destination.trim(),
        expectedDate: createForm.expectedDate,
        intentLevel: createForm.intentLevel.trim(),
        name: createForm.name.trim(),
        phone: createForm.phone.trim(),
        source: createForm.source.trim(),
        tripType: createForm.tripType.trim(),
        ...(createForm.email.trim() ? { email: createForm.email.trim() } : {}),
        ...(createForm.remark.trim() ? { remark: createForm.remark.trim() } : {}),
        ...(createForm.wechat.trim() ? { wechat: createForm.wechat.trim() } : {}),
      },
    });
    createOpen.value = false;
    errorText.value = '';
    message.success($t('leads.created'));
    refresh();
  } catch (error) {
    if (error instanceof ApiClientError) {
      errorText.value = error.message;
    } else if (error instanceof ContractViolationError) {
      errorText.value =
        $t('leads.createFailed') +
        '（' +
        error.issues.map((issue) => issue.path + ':' + issue.code).join('、') +
        '）';
    } else {
      errorText.value = $t('leads.createFailed');
    }
  } finally {
    saving.value = false;
  }
}

function openFollowUp(lead: Lead) {
  current.value = lead;
  followUpForm.stage = lead.stage;
  followUpForm.detail = '';
  followUpForm.nextFollowUpAt = '';
  followUpOpen.value = true;
}

async function submitFollowUp() {
  const lead = current.value;
  if (!lead) return;
  if (!isOwnLead(lead)) {
    message.warning($t('leads.followUpNotOwner'));
    return;
  }
  if (!isFollowUpDetailValid(followUpForm.detail)) {
    message.error($t('leads.followUpDetailRequired'));
    return;
  }
  if (followUpForm.stage !== lead.stage && !canTransition(lead.stage, followUpForm.stage)) {
    message.error(
      $t('leads.invalidTransition', {
        from: $t(stageLabelKey(lead.stage)),
        to: $t(stageLabelKey(followUpForm.stage)),
      }),
    );
    return;
  }
  const nextFollowUpAt = toIsoDateTime(followUpForm.nextFollowUpAt);
  if (followUpForm.nextFollowUpAt.trim() !== '' && nextFollowUpAt === null) {
    message.error($t('leads.nextFollowUpInvalid'));
    return;
  }
  saving.value = true;
  try {
    await authStore.api.call('followUpLead', {
      body: {
        detail: followUpForm.detail.trim(),
        leadId: lead.id,
        stage: followUpForm.stage,
        ...(nextFollowUpAt ? { nextFollowUpAt } : {}),
      },
    });
    followUpOpen.value = false;
    message.success($t('leads.followUpSaved'));
    refresh();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leads.followUpFailed'));
  } finally {
    saving.value = false;
  }
}

function openAssign(lead: Lead) {
  if (!canManageMembers.value) {
    message.warning($t('leads.assignNeedMemberManage'));
    return;
  }
  current.value = lead;
  assignOwnerId.value = lead.ownerId ?? undefined;
  assignOpen.value = true;
  if (members.value.length === 0) void loadMembers();
}

async function submitAssign() {
  const lead = current.value;
  if (!lead) return;
  if (!assignOwnerId.value) {
    message.warning($t('leads.assignPick'));
    return;
  }
  saving.value = true;
  try {
    await authStore.api.call('assignLead', {
      body: { leadId: lead.id, ownerId: assignOwnerId.value, version: lead.version },
    });
    assignOpen.value = false;
    message.success($t('leads.assigned'));
    refresh();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leads.assignFailed'));
  } finally {
    saving.value = false;
  }
}

function displayPhone(lead: Lead): string {
  const phone = (lead.phone ?? '').trim();
  if (phone !== '') return maskPhone(phone);
  return maskPhone((lead.wechat ?? '').trim());
}

function onPoolChange(value: unknown) {
  filters.inPool = value === true;
  filters.page = 1;
  void load();
}
function onStageSelect(event: Event) {
  filters.stage = (event.target as HTMLSelectElement).value as '' | LeadStage;
  onStageChange();
}
function onStageChange() {
  filters.page = 1;
  void load();
}
function onPageChange(page: number, pageSize: number) {
  filters.page = pageSize === filters.pageSize ? page : 1;
  filters.pageSize = pageSize;
  void load();
}
function onPageSizeChange(event: Event) {
  onPageChange(1, Number((event.target as HTMLSelectElement).value));
}

onMounted(() => {
  void load();
  void loadFunnel();
});
</script>

<template>
  <div class="target-page">
    <div class="d-flex justify-content-between align-items-start mb-3 ov-page-heading">
      <div class="ov-page-title">
        <span class="ov-page-title-icon"><i class="bi bi-people"></i></span>
        <div>
          <h5 class="mb-0">{{ $t('shell.menu.crmLeads') }}</h5>
          <p>{{ $t('leads.description') }}</p>
        </div>
      </div>
      <button
        v-if="canWrite"
        class="btn btn-primary btn-sm oms-action"
        type="button"
        data-testid="leads-create"
        @click="createOpen = true"
      >
        <i class="bi bi-plus-lg me-1"></i>{{ $t('leads.create') }}
      </button>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="leads-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('leads.noPermission') }}
    </div>

    <template v-else>
      <div class="card oms-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap gap-3 small text-muted mb-2">
            <span><i class="bi bi-info-circle me-1"></i>{{ $t('leads.note') }}</span>
            <span><i class="bi bi-arrow-repeat me-1"></i>{{ $t('leads.stageNote') }}</span>
          </div>
          <div class="oms-funnel-summary">
            <div class="d-flex flex-wrap align-items-center gap-2">
              <span class="tx-md fw-600 c-text"
                ><i class="bi bi-funnel me-1 c-blue"></i>{{ $t('leads.funnelTitle') }}</span
              >
              <template v-if="funnel">
                <span class="badge bg-light text-dark border">{{
                  $t('leads.funnelTotal', { total: funnel.total })
                }}</span>
                <span class="badge bg-light text-dark border">{{
                  $t('leads.funnelCustomers', { count: funnel.convertedCustomers })
                }}</span>
                <span class="badge bg-light text-dark border">{{
                  $t('leads.funnelOrders', { count: funnel.convertedOrders })
                }}</span>
                <span class="text-muted tx-sm">{{
                  $t('leads.funnelOrderRatio', { ratio: formatRatio(funnelOrderRatio) })
                }}</span>
              </template>
            </div>
            <div
              v-if="funnelError"
              class="alert alert-warning py-1 px-2 mt-2 mb-0 small"
              data-testid="leads-funnel-error"
            >
              {{ funnelError }}
            </div>
            <div v-if="funnel && funnel.total > 0" class="d-flex flex-wrap gap-2 mt-2">
              <span
                v-for="row in funnelRowsView"
                :key="row.stage"
                class="badge"
                :class="stageBadgeClass(row.stage)"
              >
                {{ $t(stageLabelKey(row.stage)) }} · {{ row.count }} ·
                {{ $t('leads.funnelRatio', { ratio: formatRatio(row.ratio) }) }}
              </span>
            </div>
            <p v-else-if="funnel" class="text-muted small mb-0 mt-2">
              {{ $t('leads.funnelEmpty') }}
            </p>
            <p v-if="funnelUnknown.length > 0" class="text-warning small mb-0 mt-2">
              {{ $t('leads.funnelUnknown', { stages: funnelUnknown.join('、') }) }}
            </p>
          </div>
        </div>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <div class="btn-group btn-group-sm" role="group" aria-label="lead scope">
              <button
                type="button"
                class="btn"
                :class="filters.inPool ? 'btn-primary' : 'btn-light'"
                @click="onPoolChange(false)"
              >
                {{ $t('leads.myLeads') }}
              </button>
              <button
                type="button"
                class="btn"
                :class="filters.inPool ? 'btn-light' : 'btn-primary'"
                @click="onPoolChange(true)"
              >
                {{ $t('leads.pool') }}
              </button>
            </div>
            <select
              class="form-select form-select-sm oms-filter-select flex-grow-0"
              style="width: 168px; min-width: 168px"
              aria-label="lead-stage-filter"
              :value="filters.stage"
              @change="onStageSelect"
            >
              <option value="">{{ $t('leads.stageAll') }}</option>
              <option
                v-for="option in stageFilterOptions"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
            </select>
            <button
              class="btn btn-sm btn-link text-decoration-none"
              type="button"
              @click="router.push('/leads/pool')"
            >
              {{ $t('leads.goPool') }}
            </button>
            <span class="text-muted tx-sm">{{ $t('leads.total', { total }) }}</span>
            <span v-if="errorText" class="text-danger tx-sm" data-testid="leads-list-error">{{
              errorText
            }}</span>
          </div>
        </div>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th
                  v-for="col in columns"
                  :key="col.key"
                  :style="col.width ? { width: `${col.width }px` } : undefined"
                >
                  {{ col.title }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in items" :key="row.id">
                <td>
                  <div class="fw-600">{{ displayText(row.name) }}</div>
                  <div class="text-muted tx-xs">{{ displayText(displayPhone(row)) }}</div>
                </td>
                <td>{{ displayText(row.source) }} → {{ displayText(row.destination) }}</td>
                <td>
                  <template v-if="budgetFilled(row.budgetMin, row.budgetMax)">
                    {{ formatMoney(row.budgetMin) }} ~ {{ formatMoney(row.budgetMax) }}
                  </template>
                  <span v-else class="text-muted">{{ $t('leads.budgetUnset') }}</span>
                </td>
                <td>
                  <span class="badge" :class="stageBadgeClass(row.stage)">{{
                    $t(stageLabelKey(row.stage))
                  }}</span>
                </td>
                <td>{{ displayText(row.ownerName) }}</td>
                <td>
                  <span v-if="row.nextFollowUpAt">{{ formatDateTime(row.nextFollowUpAt) }}</span>
                  <span v-else class="text-muted">{{ $t('leads.nextFollowUpNever') }}</span>
                </td>
                <td>{{ formatDateTime(row.createdAt) }}</td>
                <td>
                  <div v-if="canWrite" class="d-flex flex-wrap gap-1">
                    <Popconfirm
                      v-if="!row.ownerId"
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('leads.claim')"
                      :title="$t('leads.claimConfirm')"
                      @confirm="claim(row)"
                    >
                      <button
                        class="btn btn-sm btn-outline-primary oms-action"
                        type="button"
                        :disabled="busyId === row.id"
                      >
                        {{ $t('leads.claim') }}
                      </button>
                    </Popconfirm>
                    <button
                      v-else-if="isOwnLead(row)"
                      class="btn btn-sm btn-outline-primary oms-action"
                      type="button"
                      :disabled="row.stage === 'lost'"
                      @click="openFollowUp(row)"
                    >
                      {{ $t('leads.followUp') }}
                    </button>
                    <Tooltip v-else :title="$t('leads.followUpNotOwner')">
                      <button
                        class="btn btn-sm btn-outline-secondary oms-action"
                        type="button"
                        disabled
                      >
                        {{ $t('leads.followUp') }}
                      </button>
                    </Tooltip>
                    <button
                      v-if="canManageMembers"
                      class="btn btn-sm btn-outline-secondary oms-action"
                      type="button"
                      @click="openAssign(row)"
                    >
                      {{ $t('leads.assign') }}
                    </button>
                    <Popconfirm
                      v-if="canConvert(row.stage) && !row.convertedCustomerId"
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('leads.convertCustomer')"
                      :title="$t('leads.convertCustomerConfirm')"
                      @confirm="convertCustomer(row)"
                    >
                      <button
                        class="btn btn-sm btn-outline-success oms-action"
                        type="button"
                        :disabled="busyId === row.id"
                      >
                        {{ $t('leads.convertCustomer') }}
                      </button>
                    </Popconfirm>
                    <Popconfirm
                      v-if="canConvert(row.stage) && !row.convertedOrderId"
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('leads.convertOrder')"
                      :title="$t('leads.convertOrderConfirm')"
                      @confirm="convertToOrder(row)"
                    >
                      <button
                        class="btn btn-sm btn-outline-warning oms-action"
                        type="button"
                        :disabled="busyId === row.id"
                      >
                        {{ $t('leads.convertOrder') }}
                      </button>
                    </Popconfirm>
                    <span v-if="row.convertedCustomerId" class="badge bg-success">{{
                      $t('leads.convertedCustomer')
                    }}</span>
                    <span v-if="row.convertedOrderId" class="badge bg-success">{{
                      $t('leads.convertedOrder')
                    }}</span>
                  </div>
                  <span v-else class="text-muted">{{ $t('common.notAvailable') }}</span>
                </td>
              </tr>
              <tr v-if="items.length === 0 && !loading">
                <td :colspan="columns.length" class="text-center text-muted py-4">
                  <i class="bi bi-inbox me-2"></i>{{ $t('leads.empty') }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <nav
        v-if="total > 0"
        class="d-flex justify-content-end align-items-center gap-2 mt-3"
        aria-label="leads pagination"
      >
        <span class="text-muted tx-sm">{{ $t('leads.total', { total }) }}</span>
        <select
          class="form-select form-select-sm oms-filter-select flex-grow-0"
          style="width: 96px; min-width: 96px"
          :value="filters.pageSize"
          @change="onPageSizeChange"
        >
          <option v-for="size in pageSizeOptions" :key="size" :value="Number(size)">
            {{ size }}
          </option>
        </select>
        <div class="btn-group btn-group-sm">
          <button
            class="btn btn-light"
            type="button"
            :disabled="filters.page <= 1"
            @click="onPageChange(filters.page - 1, filters.pageSize)"
          >
            <i class="bi bi-chevron-left"></i>
          </button>
          <button
            v-for="n in pageCount"
            :key="n"
            class="btn"
            :class="n === filters.page ? 'btn-primary' : 'btn-light'"
            type="button"
            @click="onPageChange(n, filters.pageSize)"
          >
            {{ n }}
          </button>
          <button
            class="btn btn-light"
            type="button"
            :disabled="filters.page >= pageCount"
            @click="onPageChange(filters.page + 1, filters.pageSize)"
          >
            <i class="bi bi-chevron-right"></i>
          </button>
        </div>
      </nav>
    </template>

    <Modal
      :cancel-text="$t('common.cancel')"
      :confirm-loading="saving"
      :ok-text="$t('leads.create')"
      :open="createOpen"
      :title="$t('leads.createTitle')"
      :width="720"
      @cancel="createOpen = false"
      @ok="createLead"
    >
      <div class="row g-3">
        <div class="col-md-6">
          <label class="form-label" for="lead-name">{{ $t('leads.formName') }}</label>
          <Input id="lead-name" v-model:value="createForm.name" class="oms-input-rounded" />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-phone">{{ $t('leads.formPhone') }}</label>
          <Input id="lead-phone" v-model:value="createForm.phone" class="oms-input-rounded" />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-wechat">{{ $t('leads.formWechat') }}</label>
          <Input id="lead-wechat" v-model:value="createForm.wechat" class="oms-input-rounded" />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-email">{{ $t('leads.formEmail') }}</label>
          <Input
            id="lead-email"
            v-model:value="createForm.email"
            type="email"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-source">{{ $t('leads.formSource') }}</label>
          <Input id="lead-source" v-model:value="createForm.source" class="oms-input-rounded" />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-dest">{{ $t('leads.formDestination') }}</label>
          <Input id="lead-dest" v-model:value="createForm.destination" class="oms-input-rounded" />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-city">{{ $t('leads.formDepartureCity') }}</label>
          <Input
            id="lead-city"
            v-model:value="createForm.departureCity"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-trip">{{ $t('leads.formTripType') }}</label>
          <Input id="lead-trip" v-model:value="createForm.tripType" class="oms-input-rounded" />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-intent">{{ $t('leads.formIntentLevel') }}</label>
          <Input
            id="lead-intent"
            v-model:value="createForm.intentLevel"
            class="oms-input-rounded"
          />
        </div>
        <div class="col-md-6">
          <label class="form-label" for="lead-date">{{ $t('leads.formExpectedDate') }}</label>
          <Input
            id="lead-date"
            v-model:value="createForm.expectedDate"
            type="date"
            class="oms-input-rounded"
          />
        </div>
        <div
          v-for="field in [
            { id: 'lead-bmin', key: 'budgetMin', label: 'leads.formBudgetMin' },
            { id: 'lead-bmax', key: 'budgetMax', label: 'leads.formBudgetMax' },
            { id: 'lead-adult', key: 'adultCount', label: 'leads.formAdultCount' },
            { id: 'lead-child', key: 'childCount', label: 'leads.formChildCount' },
          ]"
          :key="field.id"
          class="col-md-6"
        >
          <label class="form-label" :for="field.id">{{ $t(field.label) }}</label>
          <InputNumber
            :id="field.id"
            v-model:value="
              createForm[field.key as 'budgetMin' | 'budgetMax' | 'adultCount' | 'childCount']
            "
            :min="0"
            class="w-100"
          />
        </div>
        <div class="col-12">
          <label class="form-label" for="lead-remark">{{ $t('leads.formRemark') }}</label>
          <Textarea
            id="lead-remark"
            v-model:value="createForm.remark"
            :maxlength="500"
            :rows="2"
            show-count
          />
        </div>
      </div>
    </Modal>

    <Modal
      :cancel-text="$t('common.cancel')"
      :confirm-loading="saving"
      :ok-text="$t('common.confirm')"
      :open="followUpOpen"
      :title="$t('leads.followUpTitle')"
      @cancel="followUpOpen = false"
      @ok="submitFollowUp"
    >
      <div class="mb-3">
        <label class="form-label" for="fu-stage">{{ $t('leads.formStage') }}</label>
        <Select id="fu-stage" v-model:value="followUpForm.stage" class="w-100">
          <SelectOption
            v-for="option in followUpStageOptions"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </SelectOption>
        </Select>
      </div>
      <div class="mb-3">
        <label class="form-label" for="fu-detail">{{ $t('leads.formFollowUpDetail') }}</label>
        <Textarea
          id="fu-detail"
          v-model:value="followUpForm.detail"
          :maxlength="500"
          :rows="3"
          show-count
        />
      </div>
      <div>
        <label class="form-label" for="fu-next">{{ $t('leads.formNextFollowUp') }}</label>
        <Input id="fu-next" v-model:value="followUpForm.nextFollowUpAt" type="datetime-local" />
      </div>
    </Modal>

    <Modal
      :cancel-text="$t('common.cancel')"
      :confirm-loading="saving"
      :ok-text="$t('leads.assign')"
      :open="assignOpen"
      :title="$t('leads.assignTitle')"
      @cancel="assignOpen = false"
      @ok="submitAssign"
    >
      <div v-if="membersError" class="alert alert-warning" data-testid="leads-members-error">
        {{ membersError }}
      </div>
      <div
        v-else-if="!membersLoading && members.length === 0"
        class="alert alert-info"
        data-testid="leads-no-members"
      >
        {{ $t('leads.assignNoMembers') }}
      </div>
      <label class="form-label" for="assign-owner">{{ $t('leads.assignOwner') }}</label>
      <Select
        id="assign-owner"
        v-model:value="assignOwnerId"
        :loading="membersLoading"
        :options="memberOptions"
        :placeholder="$t('leads.assignPick')"
        class="w-100"
      />
    </Modal>
  </div>
</template>
<style scoped>
.target-page .oms-funnel-summary {
  margin-top: 0.45rem;
  padding-top: 0.55rem;
  border-top: 1px solid #eef2f7;
}
.target-page .oms-action {
  font-size: 0.73rem;
  padding: 0.3rem 0.7rem;
  border-radius: 0.35rem;
  white-space: nowrap;
}
.target-page .oms-filter-select {
  min-width: 130px;
}
.target-page :deep(.ant-modal-body) {
  max-height: 68vh;
  overflow: auto;
}
</style>
