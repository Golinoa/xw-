<script lang="ts" setup>
import type { Lead, LeadFunnelResponse, LeadStage, OrganizationMember, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  Form,
  FormItem,
  Input,
  InputNumber,
  message,
  Modal,
  Pagination,
  Popconfirm,
  RadioGroup,
  Select,
  SelectOption,
  Table,
  Tag,
  Textarea,
  Tooltip,
} from 'ant-design-vue';

import { useRouter } from 'vue-router';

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
} from './lead-display';

/**
 * CRM 线索主列表。
 *
 * 口径（均来自服务端，不在前端重算）：
 * - 列表走 listLeads；「只看公海」是 inPool 查询参数，服务端把它翻成 owner_id is null。
 * - 跟进走 followUpLead：服务端只接受负责人本人提交，且阶段与正文一起提交。
 * - 认领 claimLead、分配 assignLead（需 member.manage）、转客户 convertLead、
 *   转订单 convertLeadToOrder（只有 won 阶段能转）都是不可逆动作，一律二次确认。
 * - 漏斗按「区间内新建的线索 + 当前阶段」统计，只统计本月。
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
const assignOwnerId = ref<undefined | string>(undefined);

/** 契约的权限码是真源；不要在模板里直接读 role 字符串。 */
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

/** 跟进弹窗只列「当前阶段 + 状态机允许的下一阶段」，不让用户去撞 409。 */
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
  { dataIndex: 'nextFollowUpAt', key: 'nextFollowUpAt', title: $t('leads.colNextFollowUp'), width: 170 },
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('leads.colCreatedAt'), width: 170 },
  { key: 'action', title: $t('leads.colAction'), width: 300 },
]);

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
    from: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`,
    to: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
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
    // 统计失败不该挡住线索列表：卡片留空并说明，列表照常用。
    funnel.value = null;
    funnelError.value = error instanceof ApiClientError ? error.message : $t('leads.funnelFailed');
  }
}

/** 请求序号：翻页快于响应时丢掉后到的旧响应，避免页码与内容错位。 */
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
    membersError.value =
      error instanceof ApiClientError ? error.message : $t('leads.assignFailed');
  } finally {
    membersLoading.value = false;
  }
}

/** 服务端 record_lead_follow_up / claim_lead 都以 auth.uid() 判定归属。 */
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

/**
 * 契约里这些字段是必填的。不先自己拦，空值会在发请求之前被 zod 拒掉，
 * 抛出的 ContractViolationError 不是 ApiClientError ⇒ 页面只剩一句「创建失败」，
 * 用户不知道是哪一格没填。
 */
const REQUIRED_CREATE_FIELDS = [
  ['name', 'leads.formName'],
  ['phone', 'leads.formPhone'],
  ['source', 'leads.formSource'],
  ['destination', 'leads.formDestination'],
  ['departureCity', 'leads.formDepartureCity'],
  ['expectedDate', 'leads.formExpectedDate'],
] as const;

function missingCreateLabels(): string[] {
  return REQUIRED_CREATE_FIELDS.filter(
    ([key]) => String(createForm[key] ?? '').trim() === '',
  ).map(([, labelKey]) => $t(labelKey));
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
      // 契约漂移时把字段名露出来，别让下一个人再靠猜。
      errorText.value = `${$t('leads.createFailed')}（${error.issues
        .map((issue) => `${issue.path}:${issue.code}`)
        .join('、')}）`;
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
function onStageChange() {
  filters.page = 1;
  void load();
}
function onPageChange(page: number, pageSize: number) {
  filters.page = pageSize === filters.pageSize ? page : 1;
  filters.pageSize = pageSize;
  void load();
}

onMounted(() => {
  void load();
  void loadFunnel();
});
</script>

<template>
  <Page :description="$t('leads.description')" :title="$t('shell.menu.crmLeads')">
    <Card>
      <Alert
        v-if="!canRead"
        class="mb-4"
        data-testid="leads-no-permission"
        show-icon
        type="warning"
        :message="$t('leads.noPermission')"
      />
      <template v-else>
        <p class="mb-2 text-sm text-muted-foreground">{{ $t('leads.note') }}</p>
        <p class="mb-4 text-sm text-muted-foreground">{{ $t('leads.stageNote') }}</p>

        <div class="mb-4 rounded bg-muted p-3 text-sm">
          <div class="mb-2 flex flex-wrap items-center gap-3">
            <span class="text-muted-foreground">{{ $t('leads.funnelTitle') }}</span>
            <template v-if="funnel">
              <span>{{ $t('leads.funnelTotal', { total: funnel.total }) }}</span>
              <span>{{ $t('leads.funnelCustomers', { count: funnel.convertedCustomers }) }}</span>
              <span>{{ $t('leads.funnelOrders', { count: funnel.convertedOrders }) }}</span>
              <span class="text-muted-foreground">
                {{ $t('leads.funnelOrderRatio', { ratio: formatRatio(funnelOrderRatio) }) }}
              </span>
            </template>
          </div>
          <Alert
            v-if="funnelError"
            class="mb-2"
            data-testid="leads-funnel-error"
            show-icon
            type="warning"
            :message="funnelError"
          />
          <div v-if="funnel && funnel.total > 0" class="flex flex-wrap items-center gap-2">
            <Tag v-for="row in funnelRowsView" :key="row.stage" :color="stageTagColor(row.stage)">
              {{ $t(stageLabelKey(row.stage)) }} · {{ row.count }} ·
              {{ $t('leads.funnelRatio', { ratio: formatRatio(row.ratio) }) }}
            </Tag>
          </div>
          <p v-else-if="funnel" class="text-muted-foreground">{{ $t('leads.funnelEmpty') }}</p>
          <p v-if="funnelUnknown.length > 0" class="mt-2 text-amber-600">
            {{ $t('leads.funnelUnknown', { stages: funnelUnknown.join('、') }) }}
          </p>
        </div>

        <div class="mb-4 flex flex-wrap items-center gap-3">
          <RadioGroup
            :value="filters.inPool"
            :options="[
              { label: $t('leads.myLeads'), value: false },
              { label: $t('leads.pool'), value: true },
            ]"
            option-type="button"
            @change="onPoolChange"
          />
          <Select
            v-model:value="filters.stage"
            allow-clear
            aria-label="lead-stage-filter"
            class="w-[160px]"
            :placeholder="$t('leads.stageAll')"
            @change="onStageChange"
          >
            <SelectOption
              v-for="option in stageFilterOptions"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </SelectOption>
          </Select>
          <Button type="link" @click="router.push('/leads/pool')">{{ $t('leads.goPool') }}</Button>
          <span class="text-sm text-muted-foreground">{{ $t('leads.total', { total }) }}</span>
          <Button v-if="canWrite" class="ml-auto" type="primary" @click="createOpen = true">
            {{ $t('leads.create') }}
          </Button>
        </div>

        <Table
          :columns="columns"
          :data-source="items"
          :loading="loading"
          :locale="{ emptyText: $t('leads.empty') }"
          :pagination="false"
          row-key="id"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'name'">
              <div class="font-semibold">{{ (record as Lead).name }}</div>
              <div class="text-sm text-muted-foreground">
                {{ displayText(displayPhone(record as Lead)) }}
              </div>
            </template>
            <template v-else-if="column.key === 'source'">
              {{ displayText((record as Lead).source) }} →
              {{ displayText((record as Lead).destination) }}
            </template>
            <template v-else-if="column.key === 'budget'">
              <template v-if="budgetFilled((record as Lead).budgetMin, (record as Lead).budgetMax)">
                {{ formatMoney((record as Lead).budgetMin) }} ~
                {{ formatMoney((record as Lead).budgetMax) }}
              </template>
              <span v-else class="text-muted-foreground">{{ $t('leads.budgetUnset') }}</span>
            </template>
            <template v-else-if="column.key === 'stage'">
              <Tag :color="stageTagColor((record as Lead).stage)">
                {{ $t(stageLabelKey((record as Lead).stage)) }}
              </Tag>
            </template>
            <template v-else-if="column.key === 'ownerName'">
              {{ displayText((record as Lead).ownerName) }}
            </template>
            <template v-else-if="column.key === 'nextFollowUpAt'">
              <span v-if="(record as Lead).nextFollowUpAt">
                {{ formatDateTime((record as Lead).nextFollowUpAt as string) }}
              </span>
              <span v-else class="text-muted-foreground">{{ $t('leads.nextFollowUpNever') }}</span>
            </template>
            <template v-else-if="column.key === 'createdAt'">
              {{ formatDateTime((record as Lead).createdAt) }}
            </template>
            <template v-else-if="column.key === 'action'">
              <div v-if="canWrite" class="flex flex-wrap items-center gap-1">
                <Popconfirm
                  v-if="!(record as Lead).ownerId"
                  :cancel-text="$t('common.cancel')"
                  :ok-text="$t('leads.claim')"
                  :title="$t('leads.claimConfirm')"
                  @confirm="claim(record as Lead)"
                >
                  <Button :loading="busyId === (record as Lead).id" size="small" type="link">
                    {{ $t('leads.claim') }}
                  </Button>
                </Popconfirm>
                <Button
                  v-else-if="isOwnLead(record as Lead)"
                  :disabled="(record as Lead).stage === 'lost'"
                  size="small"
                  type="link"
                  @click="openFollowUp(record as Lead)"
                >
                  {{ $t('leads.followUp') }}
                </Button>
                <Tooltip v-else :title="$t('leads.followUpNotOwner')">
                  <Button disabled size="small" type="link">{{ $t('leads.followUp') }}</Button>
                </Tooltip>
                <Button
                  v-if="canManageMembers"
                  size="small"
                  type="link"
                  @click="openAssign(record as Lead)"
                >
                  {{ $t('leads.assign') }}
                </Button>
                <Popconfirm
                  v-if="canConvert((record as Lead).stage) && !(record as Lead).convertedCustomerId"
                  :cancel-text="$t('common.cancel')"
                  :ok-text="$t('leads.convertCustomer')"
                  :title="$t('leads.convertCustomerConfirm')"
                  @confirm="convertCustomer(record as Lead)"
                >
                  <Button :loading="busyId === (record as Lead).id" size="small" type="link">
                    {{ $t('leads.convertCustomer') }}
                  </Button>
                </Popconfirm>
                <Popconfirm
                  v-if="canConvert((record as Lead).stage) && !(record as Lead).convertedOrderId"
                  :cancel-text="$t('common.cancel')"
                  :ok-text="$t('leads.convertOrder')"
                  :title="$t('leads.convertOrderConfirm')"
                  @confirm="convertToOrder(record as Lead)"
                >
                  <Button :loading="busyId === (record as Lead).id" size="small" type="link">
                    {{ $t('leads.convertOrder') }}
                  </Button>
                </Popconfirm>
                <Tag v-if="(record as Lead).convertedCustomerId" color="green">
                  {{ $t('leads.convertedCustomer') }}
                </Tag>
                <Tag v-if="(record as Lead).convertedOrderId" color="green">
                  {{ $t('leads.convertedOrder') }}
                </Tag>
              </div>
              <span v-else class="text-muted-foreground">{{ $t('common.notAvailable') }}</span>
            </template>
          </template>
        </Table>

        <div v-if="total > 0" class="mt-4 flex justify-end">
          <Pagination
            :current="filters.page"
            :page-size="filters.pageSize"
            :page-size-options="pageSizeOptions"
            :total="total"
            show-size-changer
            @change="onPageChange"
          />
        </div>
      </template>
    </Card>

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
      <Form layout="vertical">
        <div class="grid grid-cols-2 gap-x-4">
          <FormItem html-for="lead-name" :label="$t('leads.formName')">
            <Input id="lead-name" v-model:value="createForm.name" :maxlength="60" />
          </FormItem>
          <FormItem html-for="lead-phone" :label="$t('leads.formPhone')">
            <Input id="lead-phone" v-model:value="createForm.phone" :maxlength="40" />
          </FormItem>
          <FormItem html-for="lead-wechat" :label="$t('leads.formWechat')">
            <Input id="lead-wechat" v-model:value="createForm.wechat" :maxlength="60" />
          </FormItem>
          <FormItem html-for="lead-email" :label="$t('leads.formEmail')">
            <Input id="lead-email" v-model:value="createForm.email" type="email" />
          </FormItem>
          <FormItem html-for="lead-source" :label="$t('leads.formSource')">
            <Input id="lead-source" v-model:value="createForm.source" :maxlength="60" />
          </FormItem>
          <FormItem html-for="lead-dest" :label="$t('leads.formDestination')">
            <Input id="lead-dest" v-model:value="createForm.destination" :maxlength="80" />
          </FormItem>
          <FormItem html-for="lead-city" :label="$t('leads.formDepartureCity')">
            <Input id="lead-city" v-model:value="createForm.departureCity" :maxlength="80" />
          </FormItem>
          <FormItem html-for="lead-trip" :label="$t('leads.formTripType')">
            <Input id="lead-trip" v-model:value="createForm.tripType" :maxlength="40" />
          </FormItem>
          <FormItem html-for="lead-intent" :label="$t('leads.formIntentLevel')">
            <Input id="lead-intent" v-model:value="createForm.intentLevel" :maxlength="40" />
          </FormItem>
          <FormItem html-for="lead-date" :label="$t('leads.formExpectedDate')">
            <Input id="lead-date" v-model:value="createForm.expectedDate" type="date" />
          </FormItem>
          <FormItem html-for="lead-bmin" :label="$t('leads.formBudgetMin')">
            <InputNumber id="lead-bmin" v-model:value="createForm.budgetMin" class="w-full" :min="0" />
          </FormItem>
          <FormItem html-for="lead-bmax" :label="$t('leads.formBudgetMax')">
            <InputNumber id="lead-bmax" v-model:value="createForm.budgetMax" class="w-full" :min="0" />
          </FormItem>
          <FormItem html-for="lead-adult" :label="$t('leads.formAdultCount')">
            <InputNumber id="lead-adult" v-model:value="createForm.adultCount" class="w-full" :min="0" />
          </FormItem>
          <FormItem html-for="lead-child" :label="$t('leads.formChildCount')">
            <InputNumber id="lead-child" v-model:value="createForm.childCount" class="w-full" :min="0" />
          </FormItem>
        </div>
        <FormItem html-for="lead-remark" :label="$t('leads.formRemark')">
          <Textarea
            id="lead-remark"
            v-model:value="createForm.remark"
            :maxlength="500"
            :rows="2"
            show-count
          />
        </FormItem>
      </Form>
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
      <Form layout="vertical">
        <FormItem html-for="fu-stage" :label="$t('leads.formStage')">
          <Select id="fu-stage" v-model:value="followUpForm.stage">
            <SelectOption
              v-for="option in followUpStageOptions"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </SelectOption>
          </Select>
        </FormItem>
        <FormItem html-for="fu-detail" :label="$t('leads.formFollowUpDetail')">
          <Textarea
            id="fu-detail"
            v-model:value="followUpForm.detail"
            :maxlength="500"
            :rows="3"
            show-count
          />
        </FormItem>
        <FormItem html-for="fu-next" :label="$t('leads.formNextFollowUp')">
          <Input id="fu-next" v-model:value="followUpForm.nextFollowUpAt" type="datetime-local" />
        </FormItem>
      </Form>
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
      <Alert
        v-if="membersError"
        class="mb-4"
        data-testid="leads-members-error"
        show-icon
        type="warning"
        :message="membersError"
      />
      <Alert
        v-else-if="!membersLoading && members.length === 0"
        class="mb-4"
        data-testid="leads-no-members"
        show-icon
        type="info"
        :message="$t('leads.assignNoMembers')"
      />
      <Form layout="vertical">
        <FormItem html-for="assign-owner" :label="$t('leads.assignOwner')">
          <Select
            id="assign-owner"
            v-model:value="assignOwnerId"
            :loading="membersLoading"
            :options="memberOptions"
            :placeholder="$t('leads.assignPick')"
          />
        </FormItem>
      </Form>
    </Modal>
  </Page>
</template>
