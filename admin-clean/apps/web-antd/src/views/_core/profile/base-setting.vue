<script setup lang="ts">
import type { BasicOption } from '@vben/types';

import type { VbenFormSchema } from '#/adapter/form';

import { computed, onMounted, ref } from 'vue';

import { ProfileBaseSetting } from '@vben/common-ui';
import { useUserStore } from '@vben/stores';

import { Button, message } from 'ant-design-vue';

import { supabase } from '#/lib/supabase';
import { $t } from '#/locales';

const profileBaseSettingRef = ref();
const userStore = useUserStore();

const ROLE_LABELS: Record<string, string> = {
  owner: '公司负责人',
  admin: '管理员',
  member: '成员',
  viewer: '只读',
};

const roleOptions = computed((): BasicOption[] =>
  (userStore.userInfo?.roles ?? []).map((role) => ({
    label: ROLE_LABELS[role] ?? role,
    value: role,
  })),
);

const formSchema = computed((): VbenFormSchema[] => {
  return [
    {
      component: 'Input',
      fieldName: 'realName',
      label: $t('shell.profile.realName'),
    },
    {
      component: 'Input',
      fieldName: 'username',
      label: $t('shell.profile.loginEmail'),
      componentProps: { disabled: true },
    },
    {
      component: 'Input',
      fieldName: 'loginUsername',
      label: $t('shell.profile.loginUsername'),
    },
    {
      component: 'Input',
      fieldName: 'loginPhone',
      label: $t('shell.profile.loginPhone'),
    },
    {
      component: 'Select',
      componentProps: {
        disabled: true,
        mode: 'tags',
        options: roleOptions.value,
      },
      fieldName: 'roles',
      label: $t('shell.profile.role'),
    },
  ];
});

onMounted(() => {
  const info = userStore.userInfo;
  profileBaseSettingRef.value?.getFormApi().setValues({
    realName: info?.realName ?? '',
    username: info?.username ?? '',
    loginUsername: info?.username && !info.username.includes('@') ? info.username : '',
    loginPhone: '',
    roles: info?.roles ?? [],
  });
});

async function saveLoginIdentifiers() {
  if (!supabase) {
    message.error($t('shell.profile.loginIdentifiersUnavailable'));
    return;
  }
  const values = profileBaseSettingRef.value?.getFormApi?.()?.getValues?.() ?? {};
  const { error } = await supabase.rpc('set_login_identifiers', {
    p_username: String(values.loginUsername ?? '').trim(),
    p_phone: String(values.loginPhone ?? '').trim(),
  });
  if (error) {
    message.error($t('shell.profile.loginIdentifiersSaveFailed'));
    return;
  }
  message.success($t('shell.profile.loginIdentifiersSaved'));
}
</script>
<template>
  <div>
    <ProfileBaseSetting ref="profileBaseSettingRef" :form-schema="formSchema" />
    <div class="mt-4 flex justify-end">
      <Button type="primary" @click="saveLoginIdentifiers">
        {{ $t('shell.profile.saveLoginIdentifiers') }}
      </Button>
    </div>
  </div>
</template>
