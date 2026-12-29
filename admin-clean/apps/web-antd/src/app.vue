<script lang="ts" setup>
import { computed, onMounted, onUnmounted } from 'vue';

import { useAntdDesignTokens } from '@vben/hooks';
import { preferences, usePreferences } from '@vben/preferences';

import { App, ConfigProvider, message, theme } from 'ant-design-vue';

import {
  SERVER_ERROR_EVENT,
  type ServerErrorDetail,
} from '#/lib/api-client';
import { createToastDeduplicator } from '#/lib/server-error-dedupe';
import {
  enhanceTableLayout,
  startTableLayoutObserver,
} from '#/lib/table-layout';
import { antdLocale } from '#/locales';

defineOptions({ name: 'App' });

/** 同一句服务错误 5s 内只弹一次，避免并发请求把页面盖满 toast。 */
const shouldShowServerError = createToastDeduplicator(5000);

function onServerError(event: Event) {
  const detail = (event as CustomEvent<ServerErrorDetail>).detail;
  const text = detail?.message ?? '服务暂时不可用，请稍后重试';
  if (!shouldShowServerError(text)) return;
  message.error(text, 4);
}

let stopTableLayout: (() => void) | undefined;

onMounted(() => {
  window.addEventListener(SERVER_ERROR_EVENT, onServerError);
  enhanceTableLayout(document);
  stopTableLayout = startTableLayoutObserver(document);
});
onUnmounted(() => {
  window.removeEventListener(SERVER_ERROR_EVENT, onServerError);
  stopTableLayout?.();
});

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
