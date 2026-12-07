<script lang="ts" setup>
import type { ApprovalFlow, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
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
  canAddStep,
  canRemoveStep,
  DEFAULT_APPROVAL_FLOW,
  describeFlow,
  isFlowValid,
  normalizeSteps,
  permissionOptions,
  removeStep,
} from './approval-display';

/**
 * 审批配置（R-APPROVAL-01）。
 *
 * 三件事必须守住：
 * 1. 读对所有成员开放（申请人要知道这笔要过几级），所以没有 settings.manage 时
 *    仍然 GET，只是控件 disabled + 顶部 Alert 说明原因；
 * 2. 级次由页面重排，不让用户填数字——跳号会让某一级永远没人能签；
 * 3. 保存走 PATCH updateApprovalFlow，body 就是 ApprovalFlow 本身，服务端保存后
 *    会回读一次真实存储值，界面必须以响应回填，不能乐观更新。
 */
defineOptions({ name: 'ApprovalSettings' });

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canManage = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));

const loading = ref(true);
const saving = ref(false);
const errorText = ref('');

const form = reactive<ApprovalFlow>({
  allowSelfApproval: DEFAULT_APPROVAL_FLOW.allowSelfApproval,
  allowWithdraw: DEFAULT_APPROVAL_FLOW.allowWithdraw,
  steps: normalizeSteps(DEFAULT_APPROVAL_FLOW.steps),
});

const stepOptions = computed(() =>
  permissionOptions().map((option) => ({ label: $t(option.labelKey), value: option.value })),
);

function fill(flow: ApprovalFlow): void {
  form.steps = normalizeSteps(flow.steps);
  form.allowSelfApproval = flow.allowSelfApproval;
  form.allowWithdraw = flow.allowWithdraw;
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

function onAddStep(): void {
  const result = addStep(form.steps);
  if (!result.ok) {
    errorText.value = $t('settings-pages.approval.maxStepsHint');
    return;
  }
  errorText.value = '';
  form.steps = result.steps;
}

function onRemoveStep(index: number): void {
  const result = removeStep(form.steps, index);
  if (!result.ok) {
    errorText.value =
      result.reason === 'tooFew'
        ? $t('settings-pages.approval.minStepsHint')
        : $t('settings-pages.approval.removeFailed');
    return;
  }
  errorText.value = '';
  form.steps = result.steps;
}

/** 保存前先按契约校验，再把「只影响此后发起的申请」讲清楚才允许提交。 */
function askSave(): void {
  errorText.value = '';
  const validation = isFlowValid({
    allowSelfApproval: form.allowSelfApproval,
    allowWithdraw: form.allowWithdraw,
    steps: form.steps.map((step) => ({ ...step })),
  });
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
    const saved = await authStore.api.call('updateApprovalFlow', {
      body: {
        allowSelfApproval: form.allowSelfApproval,
        allowWithdraw: form.allowWithdraw,
        steps: normalizeSteps(form.steps),
      },
    });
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

onMounted(load);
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
          {{ $t('settings-pages.approval.flowSummary') }}：{{ describeFlow(form) }}
        </div>

        <h3 class="mb-2 font-medium">{{ $t('settings-pages.approval.stepsTitle') }}</h3>
        <div
          v-for="(step, index) in form.steps"
          :key="step.step"
          class="mb-2 flex items-center gap-2"
        >
          <span class="w-20 text-sm text-muted-foreground">
            {{ $t('settings-pages.approval.stepIndex', { index: index + 1 }) }}
          </span>
          <Select v-model:value="step.permission" class="w-60" :disabled="!canManage">
            <SelectOption v-for="option in stepOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </SelectOption>
          </Select>
          <Button
            danger
            :disabled="!canManage || !canRemoveStep(form.steps)"
            @click="onRemoveStep(index)"
          >
            {{ $t('settings-pages.approval.removeStep') }}
          </Button>
        </div>

        <p class="mb-4 text-xs text-muted-foreground">
          {{ $t('settings-pages.approval.maxStepsHint') }}
        </p>

        <Button class="mb-6" :disabled="!canManage || !canAddStep(form.steps)" @click="onAddStep">
          {{ $t('settings-pages.approval.addStep') }}
        </Button>

        <div class="mb-2 flex items-center gap-3">
          <Switch v-model:checked="form.allowSelfApproval" :disabled="!canManage" />
          <span>{{ $t('settings-pages.approval.selfApproval') }}</span>
        </div>
        <div class="mb-6 flex items-center gap-3">
          <Switch v-model:checked="form.allowWithdraw" :disabled="!canManage" />
          <span>{{ $t('settings-pages.approval.withdraw') }}</span>
        </div>

        <Button type="primary" :disabled="!canManage" :loading="saving" @click="askSave">
          {{ $t('settings-pages.approval.save') }}
        </Button>
      </Spin>
    </Card>
  </Page>
</template>
