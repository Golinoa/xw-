<script lang="ts" setup>
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';

import { Tag } from 'ant-design-vue';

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
</script>
<template>
  <div class="target-page changelog-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.menu.changelog') }}</h5>
      <p class="mb-0">{{ $t('basic-system.changelog.description') }}</p>
    </div>

    <div v-if="!canRead" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('basic-system.changelog.forbidden') }}
    </div>

    <div v-else class="card oms-card">
      <div class="card-body">
        <p class="text-muted small mb-3">{{ $t('basic-system.changelog.note') }}</p>

        <div class="d-flex flex-wrap align-items-center gap-2 small mb-4">
          <span class="text-muted">{{ $t('basic-system.changelog.version') }}</span>
          <Tag color="blue">
            <template v-if="version">{{ $t(versionLabelKey(version)) }} {{ version }}</template>
            <template v-else>{{ $t('basic-system.changelog.versionUnknown') }}</template>
          </Tag>
          <span class="text-muted">{{ $t('basic-system.changelog.buildEnv') }}</span>
          <Tag>{{ $t(envKey) }}</Tag>
          <span class="text-muted">
            {{ $t('basic-system.changelog.entryCount', { count: entryCount() }) }}
          </span>
        </div>

        <div v-for="group in groups" :key="group.scope" class="mb-4">
          <h6 class="mb-2">{{ $t(group.labelKey) }}</h6>
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th>{{ $t('basic-system.changelog.colItem') }}</th>
                  <th style="width: 220px">{{ $t('basic-system.changelog.colPath') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="record in group.entries" :key="record.path">
                  <td>{{ $t((record as { itemKey: string }).itemKey) }}</td>
                  <td>
                    <RouterLink :to="(record as { path: string }).path">
                      <code class="small">{{ (record as { path: string }).path }}</code>
                    </RouterLink>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <h6 class="mb-2">{{ $t('basic-system.changelog.limitsTitle') }}</h6>
        <p class="text-muted small mb-2">{{ $t('basic-system.changelog.limitsNote') }}</p>
        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table mb-0">
            <thead>
              <tr>
                <th style="width: 220px">{{ $t('basic-system.changelog.colPath') }}</th>
                <th>{{ $t('basic-system.changelog.colItem') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in limitRows" :key="row.key">
                <td>
                  <code class="small">{{ (row as { path: string }).path }}</code>
                </td>
                <td>{{ $t((row as { detailKey: string }).detailKey) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>
