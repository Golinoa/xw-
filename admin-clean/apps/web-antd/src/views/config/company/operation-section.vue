<script lang="ts" setup>
import type { SettingsForm } from './settings-form';

import { ref, watch } from 'vue';

import { Input, Switch } from 'ant-design-vue';

import { $t } from '#/locales';

import { digestPassword, type PasswordIssue, passwordIssue } from './operation-security';

/**
 * 操作校验。
 *
 * 契约事实：20261216100005_settings_fields.sql 之后 rules 是正式字段
 * data.operationRules{operationPasswordRequired, passwordDigest, requirePasswordOnConfirm,
 * requirePasswordOnApprove, requirePasswordOnCancel}。总开关与三个节点开关都真落库；
 * 后端在「操作密码已启用」时要求写敏感配置（approvalRules/operationRules/orderRules）
 * 必须带正确密码，否则 400 + details.field=operationPassword。
 *
 * 密码只存 SHA-256 摘要，明文只在本次提交的 body.operationPassword 里出现一次。
 */
defineOptions({ name: 'SettingsOperationSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const password = ref('');
const issue = ref<PasswordIssue>(null);

/** 换回服务端数据后清掉输入框里的明文。 */
watch(
  () => form.value.operationRules.passwordDigest,
  () => {
    password.value = '';
  },
);

function issueText(): string {
  if (issue.value === 'missing') return $t('settings-pages.operation.passwordMissing');
  if (issue.value === 'tooShort') return $t('settings-pages.operation.passwordTooShort');
  return '';
}

async function submit(): Promise<void> {
  const rules = form.value.operationRules;
  const typed = password.value.trim();
  const problem: PasswordIssue =
    rules.operationPasswordRequired && !rules.passwordDigest && !typed
      ? 'missing'
      : passwordIssue(typed, rules.operationPasswordRequired);
  if (problem) {
    issue.value = problem;
    return;
  }
  issue.value = null;
  if (typed) {
    rules.passwordDigest = await digestPassword(typed);
    // 后端校验要的是明文，随这次保存发一次，成功后由 use-company-settings 清空。
    form.value.operationPassword = typed;
  }
  emit('save');
}
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-operation">
    <div class="card-body">
      <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
        <Switch
          v-model:checked="form.operationRules.operationPasswordRequired"
          :disabled="readOnly"
          data-testid="settings-operation-toggle"
        />
        <span class="fw-medium">{{ $t('settings-pages.operation.toggle') }}</span>
        <span class="badge" :class="form.operationRules.operationPasswordRequired ? 'bg-success' : 'bg-secondary'">
          {{ form.operationRules.operationPasswordRequired ? $t('settings-pages.operation.enabled') : $t('settings-pages.operation.disabled') }}
        </span>
      </div>
      <p class="small text-muted mb-3">
        {{ form.operationRules.operationPasswordRequired ? $t('settings-pages.operation.enabledHint') : $t('settings-pages.operation.disabledHint') }}
      </p>

      <div class="row g-3">
        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-operation-password">
            {{ $t('settings-pages.operation.password') }}
          </label>
          <Input.Password
            id="settings-operation-password"
            v-model:value="password"
            :disabled="readOnly || !form.operationRules.operationPasswordRequired"
            :maxlength="64"
            :placeholder="$t('settings-pages.operation.passwordPlaceholder')"
            data-testid="settings-operation-password"
          />
          <p v-if="issue" class="form-text text-danger mb-0" data-testid="settings-operation-password-issue">
            {{ issueText() }}
          </p>
          <p v-else class="form-text text-muted mb-0">{{ $t('settings-pages.operation.passwordHint') }}</p>
        </div>
      </div>

      <hr class="my-3" />

      <div class="fw-medium mb-1">{{ $t('settings-pages.operation.nodesTitle') }}</div>
      <p class="small text-muted mb-2">{{ $t('settings-pages.operation.nodesHint') }}</p>

      <div class="d-flex flex-column gap-2">
        <label class="d-flex align-items-center gap-2 mb-0" for="settings-operation-confirm">
          <Switch
            id="settings-operation-confirm"
            v-model:checked="form.operationRules.requirePasswordOnConfirm"
            :disabled="readOnly || !form.operationRules.operationPasswordRequired"
            size="small"
            data-testid="settings-operation-node-confirm"
          />
          <span class="small">{{ $t('settings-pages.operation.nodeConfirm') }}</span>
        </label>
        <label class="d-flex align-items-center gap-2 mb-0" for="settings-operation-approve">
          <Switch
            id="settings-operation-approve"
            v-model:checked="form.operationRules.requirePasswordOnApprove"
            :disabled="readOnly || !form.operationRules.operationPasswordRequired"
            size="small"
            data-testid="settings-operation-node-approve"
          />
          <span class="small">{{ $t('settings-pages.operation.nodeApprove') }}</span>
        </label>
        <label class="d-flex align-items-center gap-2 mb-0" for="settings-operation-cancel">
          <Switch
            id="settings-operation-cancel"
            v-model:checked="form.operationRules.requirePasswordOnCancel"
            :disabled="readOnly || !form.operationRules.operationPasswordRequired"
            size="small"
            data-testid="settings-operation-node-cancel"
          />
          <span class="small">{{ $t('settings-pages.operation.nodeCancel') }}</span>
        </label>
      </div>

      <div class="d-flex justify-content-end mt-4">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="readOnly || saving"
          data-testid="settings-operation-save"
          @click="submit"
        >
          {{ $t('settings-pages.common.save') }}
        </button>
      </div>
    </div>
  </div>
</template>
