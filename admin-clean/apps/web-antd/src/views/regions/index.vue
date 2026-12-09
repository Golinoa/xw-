<script lang="ts" setup>
import type { Permission, TourRoute } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { InputSearch } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { aggregateRegions, REGION_PAGE_SIZE, shouldLoadNextPage } from './regions-display';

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
      error instanceof ApiClientError ? error.message : $t('basic-system.regions.loadFailed');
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
  <div class="target-page regions-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-geo-alt"></i></span>
      <div>
        <h5 class="mb-0">{{ $t('shell.menu.regions') }}</h5>
        <p class="mb-0">{{ $t('basic-system.regions.description') }}</p>
      </div>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="regions-no-permission">
      <i class="bi bi-shield-lock me-2"></i>{{ $t('basic-system.regions.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-card mb-3">
        <div class="card-body py-2 px-3">
          <p class="text-muted tx-sm mb-1">{{ $t('basic-system.regions.note') }}</p>
          <p class="text-muted tx-sm mb-0">
            {{
              $t('basic-system.regions.sourceHint', { pages: loadedPages, routes: routes.length })
            }}
          </p>
        </div>
      </div>

      <div class="card oms-filter-card mb-3">
        <div class="card-body py-2 px-3">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <InputSearch
              v-model:value="keywordInput"
              allow-clear
              class="w-60"
              :placeholder="$t('basic-system.regions.keywordPlaceholder')"
              @search="search"
            />
            <button class="btn btn-sm btn-light" type="button" @click="resetKeyword">
              {{ $t('common.reset') }}
            </button>
            <span class="text-muted tx-sm">
              {{
                $t('basic-system.regions.total', {
                  total: aggregate.totalRegions,
                  routes: aggregate.matchedRoutes,
                })
              }}
            </span>
          </div>
          <p v-if="loadFailed" class="text-danger small mt-2 mb-0" role="alert">{{ loadFailed }}</p>
        </div>
      </div>

      <div class="card oms-list-card">
        <div class="table-responsive oms-table-scroll">
          <table class="table oms-data-table table-hover align-middle mb-0">
            <thead>
              <tr>
                <th>{{ $t('basic-system.regions.colRegion') }}</th>
                <th class="text-end" style="width: 100px">
                  {{ $t('basic-system.regions.colCount') }}
                </th>
                <th class="text-end" style="width: 120px">
                  {{ $t('basic-system.regions.colSelfGroup') }}
                </th>
                <th class="text-end" style="width: 120px">
                  {{ $t('basic-system.regions.colInactive') }}
                </th>
                <th>{{ $t('basic-system.regions.colRoutes') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="record in rows" :key="record.key">
                <td :class="{ 'text-muted': record.isUnclassified }">{{ regionText(record) }}</td>
                <td class="text-end">{{ record.routeCount }}</td>
                <td class="text-end">{{ record.selfGroupCount }}</td>
                <td class="text-end">{{ record.inactiveCount }}</td>
                <td>
                  <span
                    v-for="name in record.routeNames"
                    :key="name"
                    class="badge bg-light text-dark border me-1 mb-1"
                  >
                    {{ name }}
                  </span>
                  <span v-if="record.hiddenNameCount > 0" class="text-muted tx-xs">
                    {{
                      $t('basic-system.regions.routeNamesMore', { count: record.hiddenNameCount })
                    }}
                  </span>
                  <span v-if="record.routeNames.length === 0" class="text-muted">—</span>
                </td>
              </tr>
              <tr v-if="rows.length === 0 && !loading">
                <td colspan="5" class="text-center text-muted py-4">
                  {{
                    keyword
                      ? $t('basic-system.regions.emptyFiltered')
                      : $t('basic-system.regions.empty')
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>
