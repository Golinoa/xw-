<script lang="ts" setup>
import type { SettingsForm } from './settings-form';

import { computed, ref, watch } from 'vue';

import { Input, Switch } from 'ant-design-vue';

import { $t } from '#/locales';

import {
  digestPassword,
  type PasswordIssue,
  passwordIssue,
  readOperationPolicy,
  writeOperationPolicy,
} from './operation-security';

/**
 * 操作安全：目标站只有「操作密码验证」一块（开关 + 密码 + 保存）。
 * 契约没有安全字段，策略编码成 businessDictionary 里的 operation:security 一行，只存摘要。
 */
defineOptions({ name: 'SettingsOperationSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const policy = computed(() => readOperationPolicy(form.value.businessDictionary));
const enabled = ref(false);
const password = ref('');
const issue = ref<PasswordIssue>(null);

watch(
  policy,
  (next) => {
    enabled.value = next.enabled;
  },
  { immediate: true },
);

function issueText(): string {
  if (issue.value === 'missing') return $t('settings-pages.operation.passwordMissing');
  if (issue.value === 'tooShort') return $t('settings-pages.operation.passwordTooShort');
  return '';
}

async function submit(): Promise<void> {
  const existing = policy.value.digest;
  const typed = password.value.trim();
  const problem: PasswordIssue = enabled.value && !existing && !typed ? 'missing' : passwordIssue(typed, enabled.value);
  if (problem) {
    issue.value = problem;
    return;
  }
  issue.value = null;
  const digest = typed ? await digestPassword(typed) : existing;
  form.value.businessDictionary = writeOperationPolicy(form.value.businessDictionary, {
    digest,
    enabled: enabled.value,
  });
  password.value = '';
  emit('save');
}
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-operation">
    <div class="card-body">
      <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
        <Switch v-model:checked="enabled" :disabled="readOnly" data-testid="settings-operation-toggle" />
        <span class="fw-medium">{{ $t('settings-pages.operation.toggle') }}</span>
        <span class="badge" :class="enabled ? 'bg-success' : 'bg-secondary'">
          {{ enabled ? $t('settings-pages.operation.enabled') : $t('settings-pages.operation.disabled') }}
        </span>
      </div>
      <p class="small text-muted mb-3">
        {{ enabled ? $t('settings-pages.operation.enabledHint') : $t('settings-pages.operation.disabledHint') }}
      </p>

      <div class="row g-3">
        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-operation-password">
            {{ $t('settings-pages.operation.password') }}
          </label>
          <Input.Password
            id="settings-operation-password"
            v-model:value="password"
            :disabled="readOnly || !enabled"
            :maxlength="64"
            :placeholder="$t('settings-pages.operation.passwordPlaceholder')"
          />
          <p v-if="issue" class="form-text text-danger mb-0" data-testid="settings-operation-password-issue">
            {{ issueText() }}
          </p>
          <p v-else class="form-text text-muted mb-0">{{ $t('settings-pages.operation.passwordHint') }}</p>
        </div>
      </div>

      <p class="small text-warning mt-3 mb-0">{{ $t('settings-pages.operation.gapNote') }}</p>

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
