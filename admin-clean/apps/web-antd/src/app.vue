<script lang="ts" setup>
import { computed, onMounted, onUnmounted } from 'vue';

import { useAntdDesignTokens } from '@vben/hooks';
import { preferences, usePreferences } from '@vben/preferences';

import { App, ConfigProvider, message, theme } from 'ant-design-vue';

import {
  SERVER_ERROR_EVENT,
  type ServerErrorDetail,
} from '#/lib/api-client';
import { antdLocale } from '#/locales';

defineOptions({ name: 'App' });

function onServerError(event: Event) {
  const detail = (event as CustomEvent<ServerErrorDetail>).detail;
  message.error(detail?.message ?? '服务暂时不可用，请稍后重试', 4);
}

onMounted(() => window.addEventListener(SERVER_ERROR_EVENT, onServerError));
onUnmounted(() => window.removeEventListener(SERVER_ERROR_EVENT, onServerError));

const { isDark } = usePreferences();
const { tokens } = useAntdDesignTokens();

const tokenTheme = computed(() => {
  const algorithm = isDark.value
    ? [theme.darkAlgorithm]
    : [theme.defaultAlgorithm];

  // antd 紧凑模式算法
  if (preferences.app.compact) {
    algorithm.push(theme.compactAlgorithm);
  }

  return {
    algorithm,
    token: tokens,
  };
});
</script>

<template>
  <ConfigProvider :locale="antdLocale" :theme="tokenTheme">
    <App>
      <RouterView />
    </App>
  </ConfigProvider>
</template>
