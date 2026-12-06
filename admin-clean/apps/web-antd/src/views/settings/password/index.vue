<script lang="ts" setup>
import { computed, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { Alert, Button, Card, Input, message, Tag } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  canSubmit,
  PASSWORD_MIN_LENGTH,
  passwordStrength,
  strengthColor,
  strengthLabelKey,
  validatePasswords,
} from './password-display';

defineOptions({ name: 'ChangePassword' });

const authStore = useAuthStore();

const password = ref('');
const confirm = ref('');
const submitting = ref(false);
const formError = ref('');

const strength = computed(() => passwordStrength(password.value));
const submittable = computed(() => canSubmit(password.value, confirm.value) && !submitting.value);

/**
 * 修改密码走 authStore.updatePassword：它内部调用 auth.updateUser({password})，
 * 成功后 signOut 并清会话。所以成功之后这里不需要（也不需要能）做后续业务跳转，
 * 只把 authStore.notice 的文案展示出来——那句话已经写明「请用新密码重新登录」。
 */
async function submit() {
  const error = validatePasswords(password.value, confirm.value);
  if (error) {
    formError.value = $t(`basic-system.password.${error}`, { min: PASSWORD_MIN_LENGTH });
    return;
  }
  formError.value = '';
  submitting.value = true;
  try {
    const ok = await authStore.updatePassword(password.value);
    if (ok) {
      password.value = '';
      confirm.value = '';
      message.success(authStore.notice);
    } else {
      formError.value = authStore.notice || $t('basic-system.password.failed');
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Page :description="$t('basic-system.password.description')" :title="$t('shell.menu.password')">
    <Card class="max-w-xl">
      <p class="mb-4 text-sm text-muted-foreground">
        {{ $t('basic-system.password.note', { min: PASSWORD_MIN_LENGTH }) }}
      </p>

      <Alert v-if="formError" :message="formError" class="mb-4" role="alert" show-icon type="error" />

      <div class="space-y-4">
        <div>
          <label class="mb-1 block text-sm" for="new-password">
            {{ $t('basic-system.password.newPassword') }}
          </label>
          <Input.Password
            id="new-password"
            v-model:value="password"
            autocomplete="new-password"
            :placeholder="$t('basic-system.password.placeholder', { min: PASSWORD_MIN_LENGTH })"
          />
          <div v-if="password" class="mt-2 flex items-center gap-2 text-sm">
            <span class="text-muted-foreground">{{ $t('basic-system.password.strengthLabel') }}</span>
            <Tag :color="strengthColor(strength)">{{ $t(strengthLabelKey(strength)) }}</Tag>
          </div>
        </div>

        <div>
          <label class="mb-1 block text-sm" for="confirm-password">
            {{ $t('basic-system.password.confirmPassword') }}
          </label>
          <Input.Password
            id="confirm-password"
            v-model:value="confirm"
            autocomplete="new-password"
            :placeholder="$t('basic-system.password.confirmPlaceholder')"
          />
          <p
            v-if="confirm && password !== confirm"
            class="mt-2 text-sm text-red-600"
            role="alert"
          >
            {{ $t('basic-system.password.errorMismatch') }}
          </p>
        </div>

        <Button :disabled="!submittable" :loading="submitting" type="primary" @click="submit">
          {{ $t('basic-system.password.submit') }}
        </Button>
      </div>
    </Card>
  </Page>
</template>
