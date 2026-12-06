<script lang="ts" setup>
import type { Permission, TourRoute } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Alert, Button, Card, InputSearch, Table, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  aggregateRegions,
  normalizeRegion,
  REGION_MAX_PAGES,
  REGION_NAME_PREVIEW_LIMIT,
  REGION_PAGE_SIZE,
  shouldLoadNextPage,
} from './regions-display';

defineOptions({ name: 'Regions' });

const authStore = useAuthStore();

const routes = ref<TourRoute[]>([]);
const loadedPages = ref(0);
const keywordInput = ref('');
const keyword = ref('');
const loading = ref(true);
const loadFailed = ref('');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ROUTE_READ));

const aggregate = computed(() => aggregateRegions(routes.value, keyword.value));
const rows = computed(() => aggregate.value.rows);

const columns = [
  { dataIndex: 'region', key: 'region', title: $t('basic-system.regions.colRegion') },
  { align: 'right' as const, dataIndex: 'routeCount', key: 'routeCount', title: $t('basic-system.regions.colCount'), width: 100 },
  { align: 'right' as const, dataIndex: 'selfGroupCount', key: 'selfGroupCount', title: $t('basic-system.regions.colSelfGroup'), width: 120 },
  { align: 'right' as const, dataIndex: 'inactiveCount', key: 'inactiveCount', title: $t('basic-system.regions.colInactive'), width: 120 },
  { dataIndex: 'routeNames', key: 'routeNames', title: $t('basic-system.regions.colRoutes') },
];

/**
 * 契约没有地区端点，也没有「按地区统计」的接口，只能把线路全量翻出来再本地归组。
 * 翻页上限 REGION_MAX_PAGES，命中上限就停下并把已读页数如实写进提示，不假装是全部。
 */
async function load() {
  if (!canRead.value) {
    routes.value = [];
    loadedPages.value = 0;
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = '';
  const collected: TourRoute[] = [];
  let page = 1;
  try {
    for (;;) {
      const result = await authStore.api.call('listRoutes', {
        body: { page, pageSize: REGION_PAGE_SIZE, sort: 'name', order: 'asc' },
      });
      collected.push(...result.items);
      loadedPages.value = page;
      if (!shouldLoadNextPage(collected.length, result.total, page)) break;
      page += 1;
    }
    routes.value = collected;
  } catch (error) {
    routes.value = collected;
    loadFailed.value =
      error instanceof ApiClientError
        ? error.message
        : $t('basic-system.regions.loadFailed');
  } finally {
    loading.value = false;
  }
}

function search() {
  keyword.value = keywordInput.value.trim();
}

function resetKeyword() {
  keywordInput.value = '';
  keyword.value = '';
}

function regionText(record: { isUnclassified: boolean; region: string }): string {
  return record.isUnclassified ? $t('basic-system.regions.unclassified') : record.region;
}

onMounted(load);
</script>

<template>
  <Page :description="$t('basic-system.regions.description')" :title="$t('shell.menu.regions')">
    <Alert v-if="!canRead" :message="$t('basic-system.regions.forbidden')" show-icon type="warning" />

    <Card v-else>
      <p class="mb-2 text-sm text-muted-foreground">{{ $t('basic-system.regions.note') }}</p>
      <p class="mb-4 text-sm text-muted-foreground">
        {{ $t('basic-system.regions.sourceHint', { pages: loadedPages, routes: routes.length }) }}
      </p>
      <p v-if="loadFailed" class="mb-4 text-sm text-red-600" role="alert">{{ loadFailed }}</p>

      <div class="mb-4 flex flex-wrap items-center gap-3">
        <InputSearch
          v-model:value="keywordInput"
          allow-clear
          class="w-60"
          :placeholder="$t('basic-system.regions.keywordPlaceholder')"
          @search="search"
        />
        <Button @click="resetKeyword">{{ $t('common.reset') }}</Button>
        <span class="mr-auto text-sm text-muted-foreground">
          {{
            $t('basic-system.regions.total', {
              total: aggregate.totalRegions,
              routes: aggregate.matchedRoutes,
            })
          }}
        </span>
      </div>

      <Table
        :columns="columns"
        :data-source="rows"
        :loading="loading"
        :pagination="false"
        row-key="key"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'region'">
            <span :class="{ 'text-muted-foreground': (record as { isUnclassified: boolean }).isUnclassified }">
              {{ regionText(record as { isUnclassified: boolean; region: string }) }}
            </span>
          </template>
          <template v-else-if="column.key === 'routeNames'">
            <div class="flex flex-wrap items-center gap-1">
              <Tag v-for="name in (record as { routeNames: string[] }).routeNames" :key="name">
                {{ name }}
              </Tag>
              <span
                v-if="(record as { hiddenNameCount: number }).hiddenNameCount > 0"
                class="text-xs text-muted-foreground"
              >
                {{
                  $t('basic-system.regions.routeNamesMore', {
                    count: (record as { hiddenNameCount: number }).hiddenNameCount,
                  })
                }}
              </span>
              <span
                v-if="(record as { routeNames: string[] }).routeNames.length === 0"
                class="text-muted-foreground"
              >
                —
              </span>
            </div>
          </template>
        </template>
        <template #emptyText>
          <div class="py-8 text-center text-muted-foreground">
            {{ keyword ? $t('basic-system.regions.emptyFiltered') : $t('basic-system.regions.empty') }}
          </div>
        </template>
      </Table>
    </Card>
  </Page>
</template>
