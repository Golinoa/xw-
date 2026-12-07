<script lang="ts" setup>
import type {
  ApprovalFlow,
  ApprovalRole,
  ApprovalStep,
  ApprovalStepPermission,
  ApprovalStreamKey,
  ApprovalStreams,
  Permission,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import {
  APPROVAL_ROLES,
  APPROVAL_ROLE_PERMISSION,
  APPROVAL_STREAMS,
  authorizationForRole,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  message,
  Modal,
  Select,
  SelectOption,
  Spin,
  Switch,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  addStep,
  approvalStreamsOf,
  canAddStep,
  canRemoveStep,
  DEFAULT_APPROVAL_FLOW,
  defaultRoleForPermission,
  describeStreams,
  isStreamValid,
  normalizeSteps,
  removeStep,
  roleOptions,
  toApprovalFlow,
} from './approval-display';

/**
 * 审批配置（R-APPROVAL-01，F34）。
 *
 * 收款流和付款流是两条独立配置：每级是「角色 + 指定人」，另有一个执行人开关。
 * 顶层 steps 只是兼容字段，保存时永远从收款流推导，避免同一份配置出现两个真相。
 */
defineOptions({ name: 'ApprovalSettings' });

type ApprovalForm = ApprovalFlow & { streams: ApprovalStreams };
type MemberOption = { label: string; value: string | null };

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canManage = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));

const loading = ref(true);
const saving = ref(false);
const errorText = ref('');
const members = ref<MemberOption[]>([]);

const roleSelectOptions = computed(() =>
  roleOptions().map((option) => ({ label: $t(option.labelKey), value: option.value })),
);

const approverOptions = computed<MemberOption[]>(() => [
  { label: $t('settings-pages.approval.approverAny'), value: null },
  ...members.value.map((member) => ({ label: member.label, value: member.value })),
]);

function ensureStepDefaults(step: ApprovalStep): ApprovalStep {
  return {
    ...step,
    role: step.role ?? defaultRoleForPermission(step.permission),
    userId: step.userId ?? null,
  };
}

const initial = toApprovalFlow(
  approvalStreamsOf(DEFAULT_APPROVAL_FLOW),
  DEFAULT_APPROVAL_FLOW.allowSelfApproval,
  DEFAULT_APPROVAL_FLOW.allowWithdraw,
);

const form = reactive<ApprovalForm>({
  allowSelfApproval: initial.allowSelfApproval,
  allowWithdraw: initial.allowWithdraw,
  steps: initial.steps,
  streams: {
    receipt: {
      steps: initial.streams?.receipt.steps.map(ensureStepDefaults) ?? [],
      executor: { enabled: false, role: null },
    },
    payment: {
      steps: initial.streams?.payment.steps.map(ensureStepDefaults) ?? [],
      executor: { enabled: false, role: null },
    },
  },
});

function syncTopSteps(): void {
  form.steps = normalizeSteps(form.streams.receipt.steps);
}

function fill(flow: ApprovalFlow): void {
  const normalized = toApprovalFlow(
    approvalStreamsOf(flow),
    flow.allowSelfApproval,
    flow.allowWithdraw,
  );
  form.allowSelfApproval = normalized.allowSelfApproval;
  form.allowWithdraw = normalized.allowWithdraw;
  form.streams = {
    receipt: {
      steps: normalized.streams?.receipt.steps.map(ensureStepDefaults) ?? [],
      executor: { ...(normalized.streams?.receipt.executor ?? { enabled: false, role: null }) },
    },
    payment: {
      steps: normalized.streams?.payment.steps.map(ensureStepDefaults) ?? [],
      executor: { ...(normalized.streams?.payment.executor ?? { enabled: false, role: null }) },
    },
  };
  syncTopSteps();
}

async function loadMembers(): Promise<void> {
  members.value = [];
  const organizationId = authStore.currentOrganization?.organizationId;
  if (!organizationId) return;
  try {
    const result = await authStore.api.call('listMembers', { params: { id: organizationId } });
    members.value = result.members.map((member) => ({
      label: member.displayName ?? member.userId.slice(0, 8),
      value: member.userId,
    }));
  } catch {
    members.value = [];
  }
}

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    fill(await authStore.api.call('getApprovalFlow'));
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('settings-pages.approval.loadFailed');
  } finally {
    loading.value = false;
  }
}

function isApprovalRole(value: unknown): value is ApprovalRole {
  return typeof value === 'string' && APPROVAL_ROLES.some((role) => role === value);
}

function streamTitle(key: ApprovalStreamKey): string {
  return key === 'receipt'
    ? $t('settings-pages.approval.streamReceipt')
    : $t('settings-pages.approval.streamPayment');
}

function onAddStep(key: ApprovalStreamKey): void {
  const stream = form.streams[key];
  const result = addStep(stream.steps);
  if (!result.ok) {
    errorText.value = $t('settings-pages.approval.maxStepsHint');
    return;
  }
  errorText.value = '';
  stream.steps = result.steps.map(ensureStepDefaults);
  syncTopSteps();
}

function onRemoveStep(key: ApprovalStreamKey, index: number): void {
  const stream = form.streams[key];
  const result = removeStep(stream.steps, index);
  if (!result.ok) {
    errorText.value =
      result.reason === 'tooFew'
        ? $t('settings-pages.approval.minStepsHint')
        : $t('settings-pages.approval.removeFailed');
    return;
  }
  errorText.value = '';
  stream.steps = result.steps.map(ensureStepDefaults);
  syncTopSteps();
}

function onRoleChange(key: ApprovalStreamKey, index: number, value: unknown): void {
  if (!isApprovalRole(value)) {
    errorText.value = $t('settings-pages.approval.rolePermissionMismatch');
    return;
  }
  const step = form.streams[key].steps[index];
  if (!step) return;
  step.role = value;
  step.permission = APPROVAL_ROLE_PERMISSION[value] as ApprovalStepPermission;
  errorText.value = '';
  syncTopSteps();
}

function onApproverChange(key: ApprovalStreamKey, index: number, value: unknown): void {
  const step = form.streams[key].steps[index];
  if (!step) return;
  if (value === null || value === '') {
    step.userId = null;
  } else if (typeof value === 'string') {
    step.userId = value;
  } else {
    return;
  }
  syncTopSteps();
}

function onExecutorRoleChange(key: ApprovalStreamKey, value: unknown): void {
  if (value === null || value === '') {
    form.streams[key].executor.role = null;
    return;
  }
  if (isApprovalRole(value)) form.streams[key].executor.role = value;
}

/** 保存前先按契约校验，再把「只影响此后发起的申请」讲清楚才允许提交。 */
function askSave(): void {
  errorText.value = '';
  const validation = isStreamValid(
    toApprovalFlow(form.streams, form.allowSelfApproval, form.allowWithdraw),
  );
  if (!validation.ok) {
    errorText.value = validation.message;
    return;
  }
  Modal.confirm({
    cancelText: $t('settings-pages.approval.cancel'),
    content: $t('settings-pages.approval.confirmBody'),
    okText: $t('settings-pages.approval.confirmOk'),
    onOk: () => submit(),
    title: $t('settings-pages.approval.confirmTitle'),
  });
}

async function submit(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  errorText.value = '';
  try {
    const body = toApprovalFlow(form.streams, form.allowSelfApproval, form.allowWithdraw);
    const saved = await authStore.api.call('updateApprovalFlow', { body });
    fill(saved);
    message.success($t('settings-pages.approval.saved'));
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('settings-pages.approval.saveFailed');
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void load();
  void loadMembers();
});
</script>

<template>
  <Page
    :description="$t('settings-pages.approval.description')"
    :title="$t('shell.menu.approvalSettings')"
  >
    <Card>
      <Alert
        v-if="!canManage"
        class="mb-4"
        data-testid="approval-read-only"
        show-icon
        type="warning"
        :message="$t('settings-pages.approval.readOnly')"
      />

      <Alert
        v-if="errorText"
        class="mb-4"
        data-testid="approval-error"
        show-icon
        type="error"
        :message="errorText"
      >
        <template #action>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </template>
      </Alert>

      <Spin :spinning="loading">
        <div class="mb-4 text-sm text-muted-foreground" data-testid="approval-summary">
          {{ $t('settings-pages.approval.flowSummary') }}：{{ describeStreams(form) }}
        </div>

        <h3 class="mb-4 font-medium">{{ $t('settings-pages.approval.streamsTitle') }}</h3>

        <div class="grid gap-4 md:grid-cols-2">
          <section
            v-for="key in APPROVAL_STREAMS"
            :key="key"
            class="rounded border border-border p-4"
            :data-testid="`approval-stream-${key}`"
          >
            <h4 class="mb-3 font-medium">{{ streamTitle(key) }}</h4>

            <div
              v-for="(step, index) in form.streams[key].steps"
              :key="step.step"
              class="mb-3 flex flex-wrap items-center gap-2"
            >
              <span class="w-16 text-sm text-muted-foreground">
                {{ $t('settings-pages.approval.stepIndex', { index: index + 1 }) }}
              </span>
              <Select
                class="w-36"
                :disabled="!canManage"
                :value="step.role ?? defaultRoleForPermission(step.permission)"
                @update:value="(value) => onRoleChange(key, index, value)"
              >
                <SelectOption v-for="option in roleSelectOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </SelectOption>
              </Select>
              <Select
                class="w-36"
                :disabled="!canManage"
                :value="step.userId ?? ''"
                @update:value="(value) => onApproverChange(key, index, value)"
              >
                <SelectOption
                  v-for="option in approverOptions"
                  :key="option.value ?? 'any'"
                  :value="option.value"
                >
                  {{ option.label }}
                </SelectOption>
              </Select>
              <Button
                danger
                :disabled="!canManage || !canRemoveStep(form.streams[key].steps)"
                @click="onRemoveStep(key, index)"
              >
                {{ $t('settings-pages.approval.removeStep') }}
              </Button>
            </div>

            <p class="mb-3 text-xs text-muted-foreground">
              {{ $t('settings-pages.approval.maxStepsHint') }}
            </p>

            <Button
              class="mb-4"
              :disabled="!canManage || !canAddStep(form.streams[key].steps)"
              @click="onAddStep(key)"
            >
              {{ $t('settings-pages.approval.addStep') }}
            </Button>

            <div class="mb-2 flex flex-wrap items-center gap-3">
              <Switch v-model:checked="form.streams[key].executor.enabled" :disabled="!canManage" />
              <span>{{ $t('settings-pages.approval.executorEnabled') }}</span>
            </div>
            <div class="flex flex-wrap items-center gap-3">
              <span class="text-sm">{{ $t('settings-pages.approval.executorRole') }}</span>
              <Select
                class="w-36"
                :disabled="!canManage || !form.streams[key].executor.enabled"
                :value="form.streams[key].executor.role ?? ''"
                @update:value="(value) => onExecutorRoleChange(key, value)"
              >
                <SelectOption v-for="option in roleSelectOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </SelectOption>
              </Select>
            </div>
          </section>
        </div>

        <div class="mb-2 mt-6 flex items-center gap-3">
          <Switch v-model:checked="form.allowSelfApproval" :disabled="!canManage" />
          <span>{{ $t('settings-pages.approval.selfApproval') }}</span>
        </div>
        <div class="mb-6 flex items-center gap-3">
          <Switch v-model:checked="form.allowWithdraw" :disabled="!canManage" />
          <span>{{ $t('settings-pages.approval.withdraw') }}</span>
        </div>

        <Button
          type="primary"
          data-testid="approval-save"
          :disabled="!canManage"
          :loading="saving"
          @click="askSave"
        >
          {{ $t('settings-pages.approval.save') }}
        </Button>
      </Spin>
    </Card>
  </Page>
</template>
