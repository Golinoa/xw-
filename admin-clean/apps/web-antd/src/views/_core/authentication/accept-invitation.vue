<script lang="ts" setup>
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { LOGIN_PATH } from '@vben/constants';

import { Button, Input, message } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  canSubmit,
  PASSWORD_MIN_LENGTH,
  passwordStrength,
  strengthColor,
  strengthLabelKey,
  validatePasswords,
} from '#/views/settings/password/password-display';

import {
  describeInvitationFailure,
  type InvitationAcceptFailure,
  readInvitationId,
  validateInvitationLogin,
} from './accept-invitation-display';

defineOptions({ name: 'AcceptInvitation' });

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

/**
 * 邀请 id 从链接里取，取不到就直接停在「链接不完整」这一步。
 * 后面每一步都要它，缺了就没法接受邀请，所以不写兜底假 id。
 */
const invitationId = readInvitationId(route.query as Record<string, unknown>);

const stage = ref<'done' | 'login' | 'missing' | 'password'>(
  invitationId ? 'login' : 'missing',
);

const email = ref('');
const temporaryPassword = ref('');
const password = ref('');
const confirm = ref('');
const errorText = ref('');
const submitting = ref(false);
const failure = ref<InvitationAcceptFailure | null>(null);

const strength = computed(() => passwordStrength(password.value));
const passwordReady = computed(() => canSubmit(password.value, confirm.value) && !submitting.value);

/** 登录步骤：用邮箱 + 管理员转达的临时密码换一个会话，拿到就走设置密码。 */
async function submitLogin() {
  errorText.value = '';
  const error = validateInvitationLogin(email.value, temporaryPassword.value);
  if (error) {
    errorText.value = $t(`basic-system.acceptInvite.${error}`);
    return;
  }
  submitting.value = true;
  try {
    // 传空回调是为了不让 authLogin 自己跳首页：这里下一步是设密码，跳走邀请就接不上了。
    await authStore.authLogin(
      { password: temporaryPassword.value, username: email.value.trim() },
      () => undefined,
    );
    stage.value = 'password';
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError && error_.code === 'INVALID_CREDENTIALS'
        ? $t('basic-system.acceptInvite.badCredentials')
        : $t('basic-system.acceptInvite.loginFailed');
  } finally {
    submitting.value = false;
  }
}

/** 设置密码：校验两次输入后写进 Supabase，会话保持不变，紧接着接受邀请。 */
async function submitPassword() {
  errorText.value = '';
  const error = validatePasswords(password.value, confirm.value);
  if (error) {
    errorText.value = $t(`basic-system.password.${error}`, { min: PASSWORD_MIN_LENGTH });
    return;
  }
  submitting.value = true;
  try {
    const ok = await authStore.setInitialPassword(password.value);
    if (!ok) {
      errorText.value = authStore.notice || $t('basic-system.acceptInvite.passwordFailed');
      return;
    }
    await finish();
  } finally {
    submitting.value = false;
  }
}

/** 接受邀请。成功或被判「已接受」都直接进系统；其余分支把原因留在页面上。 */
async function finish() {
  const ok = await authStore.acceptInvitation(invitationId);
  if (ok) {
    stage.value = 'done';
    message.success($t('basic-system.acceptInvite.accepted'));
    await router.replace('/');
    return;
  }
  const code = authStore.lastSessionError?.code;
  const status = authStore.lastSessionError?.status;
  failure.value = describeInvitationFailure(code, status);
  if (failure.value === 'accepted') {
    // 邀请已经接受过（例如管理员重发后又点旧链接）：会话有效就直接进系统。
    stage.value = 'done';
    message.success($t('basic-system.acceptInvite.acceptedBefore'));
    await router.replace('/');
    return;
  }
  errorText.value = $t(`basic-system.acceptInvite.${failure.value}`);
}

function goLogin() {
  void router.replace({ path: LOGIN_PATH });
}
</script>

<template>
  <div class="target-page accept-invite-page">
    <div class="card oms-card" style="max-width: 560px">
      <div class="card-body">
        <h5 class="mb-1">{{ $t('basic-system.acceptInvite.title') }}</h5>
        <p class="text-muted small mb-4">{{ $t('basic-system.acceptInvite.subtitle') }}</p>

        <div v-if="errorText" class="alert alert-danger" role="alert" data-testid="accept-error">
          <i class="bi bi-x-circle me-2"></i>{{ errorText }}
        </div>

        <template v-if="stage === 'missing'">
          <p class="mb-3">{{ $t('basic-system.acceptInvite.missingId') }}</p>
          <Button type="primary" @click="goLogin">{{ $t('basic-system.acceptInvite.toLogin') }}</Button>
        </template>

        <form v-else-if="stage === 'login'" @submit.prevent="submitLogin">
          <p class="text-muted small mb-3">{{ $t('basic-system.acceptInvite.stepLogin') }}</p>
          <div class="mb-3">
            <label class="form-label small text-muted" for="invite-email">
              {{ $t('basic-system.acceptInvite.email') }}
            </label>
            <Input
              id="invite-email"
              v-model:value="email"
              autocomplete="username"
              :placeholder="$t('basic-system.acceptInvite.emailPlaceholder')"
            />
          </div>
          <div class="mb-3">
            <label class="form-label small text-muted" for="invite-temp-password">
              {{ $t('basic-system.acceptInvite.temporaryPassword') }}
            </label>
            <Input.Password
              id="invite-temp-password"
              v-model:value="temporaryPassword"
              autocomplete="current-password"
              :placeholder="$t('basic-system.acceptInvite.temporaryPlaceholder')"
            />
          </div>
          <Button type="primary" html-type="submit" :loading="submitting" block>
            {{ $t('basic-system.acceptInvite.next') }}
          </Button>
        </form>

        <form v-else-if="stage === 'password'" @submit.prevent="submitPassword">
          <p class="text-muted small mb-3">{{ $t('basic-system.acceptInvite.stepPassword', { min: PASSWORD_MIN_LENGTH }) }}</p>
          <div class="mb-3">
            <label class="form-label small text-muted" for="invite-password">
              {{ $t('basic-system.password.newPassword') }}
            </label>
            <Input.Password
              id="invite-password"
              v-model:value="password"
              autocomplete="new-password"
              :placeholder="$t('basic-system.password.placeholder', { min: PASSWORD_MIN_LENGTH })"
            />
            <div v-if="password" class="d-flex align-items-center gap-2 mt-2 small">
              <span class="text-muted">{{ $t('basic-system.password.strengthLabel') }}</span>
              <span :style="{ color: strengthColor(strength) }">{{ $t(strengthLabelKey(strength)) }}</span>
            </div>
          </div>
          <div class="mb-3">
            <label class="form-label small text-muted" for="invite-confirm">
              {{ $t('basic-system.password.confirmPassword') }}
            </label>
            <Input.Password
              id="invite-confirm"
              v-model:value="confirm"
              autocomplete="new-password"
              :placeholder="$t('basic-system.password.placeholder', { min: PASSWORD_MIN_LENGTH })"
            />
          </div>
          <Button type="primary" html-type="submit" :disabled="!passwordReady" block>
            {{ $t('basic-system.acceptInvite.finish') }}
          </Button>
        </form>

        <template v-else>
          <p class="mb-3">{{ $t('basic-system.acceptInvite.done') }}</p>
          <Button type="primary" @click="() => router.replace('/')">
            {{ $t('basic-system.acceptInvite.enter') }}
          </Button>
        </template>
      </div>
    </div>
  </div>
</template>
