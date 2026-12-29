<script lang="ts" setup>
/**
 * 员工账户快捷创建面板。
 *
 * 与用户管理页同一口径：管理员直接填写员工邮箱、初始密码、显示名与角色即可创建账号，
 * 不发送邀请邮件/验证码；完整增删改查、重置密码与启停统一在「用户管理」页完成。
 */
import { computed, ref } from 'vue';

import { MEMBER_PASSWORD_MIN_LENGTH } from '@erp/contracts';
import {
  Button,
  Card,
  Input,
  InputPassword,
  message,
  Select,
  SelectOption,
} from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';
import {
  isInviteEmailValid,
  normalizeInviteEmail,
  validateMemberPassword,
} from '#/views/users/users-display';

defineOptions({ name: 'MemberManagementPanel' });

type MemberRole = 'admin' | 'departure' | 'finance' | 'operator' | 'sales';

const authStore = useAuthStore();

const email = ref('');
const displayName = ref('');
const password = ref('');
const confirmPassword = ref('');
const role = ref<MemberRole>('operator');
const actionError = ref('');
const busy = ref(false);

const roleOptions = computed(() => [
  { label: $t('shell.role.admin'), value: 'admin' },
  { label: $t('shell.role.operator'), value: 'operator' },
  { label: $t('shell.role.sales'), value: 'sales' },
  { label: $t('shell.role.departure'), value: 'departure' },
  { label: $t('shell.role.finance'), value: 'finance' },
]);

async function createAccount() {
  actionError.value = '';
  if (!email.value.trim()) {
    actionError.value = $t('shell.workbench.memberEmailRequired');
    return;
  }
  if (!isInviteEmailValid(email.value)) {
    actionError.value = $t('shell.workbench.memberEmailInvalid');
    return;
  }
  const passwordError = validateMemberPassword(
    password.value,
    confirmPassword.value,
  );
  if (passwordError) {
    actionError.value = $t(`shell.workbench.passwordError_${passwordError}`, {
      min: MEMBER_PASSWORD_MIN_LENGTH,
    });
    return;
  }
  const name = displayName.value.trim();
  busy.value = true;
  try {
    const created = await authStore.createMember({
      email: normalizeInviteEmail(email.value),
      password: password.value,
      role: role.value,
      ...(name ? { displayName: name } : {}),
    });
    if (!created) {
      actionError.value =
        authStore.lastSessionError?.message ??
        $t('shell.workbench.memberCreateFailed');
      return;
    }
    message.success($t('shell.workbench.memberCreated'));
    email.value = '';
    displayName.value = '';
    password.value = '';
    confirmPassword.value = '';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Card :title="$t('shell.workbench.membersTitle')">
    <p class="mb-4 text-sm text-muted-foreground">
      {{ $t('shell.workbench.membersHint') }}
    </p>

    <form class="grid max-w-xl gap-3" @submit.prevent="createAccount">
      <label class="text-sm" for="member-email">{{
        $t('shell.workbench.memberEmail')
      }}</label>
      <Input
        id="member-email"
        v-model:value.trim="email"
        aria-label="member-email"
        autocomplete="off"
        :placeholder="$t('shell.workbench.memberEmailPlaceholder')"
        type="email"
      />
      <label class="text-sm" for="member-display-name">{{
        $t('shell.workbench.memberDisplayName')
      }}</label>
      <Input
        id="member-display-name"
        v-model:value.trim="displayName"
        aria-label="member-display-name"
        :maxlength="40"
        :placeholder="$t('shell.workbench.memberDisplayNamePlaceholder')"
      />
      <label class="text-sm" for="member-role">{{
        $t('shell.workbench.memberRole')
      }}</label>
      <Select id="member-role" v-model:value="role" aria-label="member-role">
        <SelectOption
          v-for="item in roleOptions"
          :key="item.value"
          :value="item.value"
        >
          {{ item.label }}
        </SelectOption>
      </Select>
      <label class="text-sm" for="member-password">{{
        $t('shell.workbench.memberPassword')
      }}</label>
      <InputPassword
        id="member-password"
        v-model:value="password"
        aria-label="member-password"
        autocomplete="new-password"
        :placeholder="
          $t('shell.workbench.memberPasswordPlaceholder', {
            min: MEMBER_PASSWORD_MIN_LENGTH,
          })
        "
      />
      <label class="text-sm" for="member-password-confirm">{{
        $t('shell.workbench.memberPasswordConfirm')
      }}</label>
      <InputPassword
        id="member-password-confirm"
        v-model:value="confirmPassword"
        aria-label="member-password-confirm"
        autocomplete="new-password"
        :placeholder="$t('shell.workbench.memberPasswordConfirmPlaceholder')"
      />
      <Button
        aria-label="create-member"
        :disabled="!email || busy"
        html-type="submit"
        :loading="busy"
        type="primary"
      >
        {{ $t('shell.workbench.createMember') }}
      </Button>
    </form>

    <p v-if="actionError" class="mt-3 text-sm text-red-600" role="alert">
      {{ actionError }}
    </p>
  </Card>
</template>
