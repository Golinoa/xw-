<script lang="ts" setup>
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';

import { Page } from '@vben/common-ui';

import { Alert, Card, Table, Tag } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  buildEnvLabelKey,
  entriesByScope,
  entryCount,
  KNOWN_LIMITS,
  resolveVersion,
  versionLabelKey,
} from './changelog-display';

defineOptions({ name: 'DocsChangelog' });

const authStore = useAuthStore();
const canRead = computed(() => authStore.isAuthenticated);

/**
 * 版本号取构建注入的 VITE_APP_VERSION（internal/vite-config 的 inject-metadata 插件写入）。
 * 本地开发没注入时留空，页面显示「未知」——不编一个像真版本的数字。
 */
const version = ref(resolveVersion(import.meta.env.VITE_APP_VERSION as string | undefined));
const envKey = buildEnvLabelKey(import.meta.env.PROD);
const groups = entriesByScope();
const limitRows = KNOWN_LIMITS.map((limit) => ({ key: limit.path, ...limit }));

const columns = [
  { key: 'item', title: $t('basic-system.changelog.colItem') },
  { dataIndex: 'path', key: 'path', title: $t('basic-system.changelog.colPath'), width: 220 },
];

const limitColumns = [
  { key: 'path', title: $t('basic-system.changelog.colPath'), width: 220 },
  { key: 'detail', title: $t('basic-system.changelog.colItem') },
];
</script>

<template>
  <Page :description="$t('basic-system.changelog.description')" :title="$t('shell.menu.changelog')">
    <Alert v-if="!canRead" :message="$t('basic-system.changelog.forbidden')" show-icon type="warning" />

    <Card v-else>
      <p class="mb-4 text-sm text-muted-foreground">{{ $t('basic-system.changelog.note') }}</p>

      <div class="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <span class="text-muted-foreground">{{ $t('basic-system.changelog.version') }}</span>
        <Tag color="blue">
          <template v-if="version">{{ $t(versionLabelKey(version)) }} {{ version }}</template>
          <template v-else>{{ $t('basic-system.changelog.versionUnknown') }}</template>
        </Tag>
        <span class="text-muted-foreground">{{ $t('basic-system.changelog.buildEnv') }}</span>
        <Tag>{{ $t(envKey) }}</Tag>
        <span class="text-muted-foreground">
          {{ $t('basic-system.changelog.entryCount', { count: entryCount() }) }}
        </span>
      </div>

      <div v-for="group in groups" :key="group.scope" class="mb-6">
        <h3 class="mb-2 text-base font-medium">{{ $t(group.labelKey) }}</h3>
        <Table
          :columns="columns"
          :data-source="group.entries"
          :pagination="false"
          row-key="path"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'item'">
              {{ $t((record as { itemKey: string }).itemKey) }}
            </template>
            <template v-else-if="column.key === 'path'">
              <RouterLink :to="(record as { path: string }).path">
                <code class="text-xs">{{ (record as { path: string }).path }}</code>
              </RouterLink>
            </template>
          </template>
        </Table>
      </div>

      <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.changelog.limitsTitle') }}</h3>
      <p class="mb-2 text-sm text-muted-foreground">{{ $t('basic-system.changelog.limitsNote') }}</p>
      <Table
        :columns="limitColumns"
        :data-source="limitRows"
        :pagination="false"
        row-key="key"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'detail'">
            {{ $t((record as { detailKey: string }).detailKey) }}
          </template>
        </template>
      </Table>
    </Card>
  </Page>
</template>
