<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';

import { Tag } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  dataScopeKey,
  DOC_NAV,
  financeStatusRows,
  orderActionRows,
  orderStatusRows,
} from './docs-display';

defineOptions({ name: 'Docs' });

const authStore = useAuthStore();
const loading = ref(true);

/**
 * 帮助页没有后端依赖：内容全部来自代码仓里的契约定义。
 * 但它是登录后才能看的页面，未登录时给出明确提示而不是空白。
 */
const canRead = computed(() => authStore.isAuthenticated);

const navRows = DOC_NAV.map((item) => ({ key: item.path, ...item }));
const statusRows = orderStatusRows();
const actionRows = orderActionRows();
const financeRows = financeStatusRows();

onMounted(() => {
  loading.value = false;
});
</script>
<template>
  <div class="target-page docs-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.menu.docs') }}</h5>
      <p class="mb-0">{{ $t('basic-system.docs.description') }}</p>
    </div>

    <div v-if="!canRead" class="alert alert-warning" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('basic-system.docs.forbidden') }}
    </div>

    <template v-else>
      <div class="card oms-card">
        <div class="card-body">
          <h6 class="mb-2">{{ $t('basic-system.docs.navTitle') }}</h6>
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th style="width: 240px">{{ $t('basic-system.docs.colPath') }}</th>
                  <th>{{ $t('basic-system.docs.colMenu') }}</th>
                  <th style="width: 220px">{{ $t('basic-system.docs.colPermission') }}</th>
                  <th style="width: 220px">{{ $t('basic-system.docs.colWrite') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in navRows" :key="row.key">
                  <td>
                    <RouterLink :to="(row as { path: string }).path">
                      <code class="small">{{ (row as { path: string }).path }}</code>
                    </RouterLink>
                  </td>
                  <td>{{ $t((row as { menuKey: string }).menuKey) }}</td>
                  <td>
                    <code
                      v-if="(row as { readPermission?: Permission }).readPermission"
                      class="small"
                    >
                      {{ (row as { readPermission?: Permission }).readPermission }}
                    </code>
                    <span v-else class="text-muted">{{ $t('basic-system.common.all') }}</span>
                  </td>
                  <td>
                    <code
                      v-if="(row as { writePermission?: Permission }).writePermission"
                      class="small"
                    >
                      {{ (row as { writePermission?: Permission }).writePermission }}
                    </code>
                    <span v-else class="text-muted">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card oms-card mt-3">
        <div class="card-body">
          <h6 class="mb-2">{{ $t('basic-system.docs.orderTitle') }}</h6>
          <p class="text-muted small mb-2">{{ $t('basic-system.docs.orderNote') }}</p>
          <div class="row g-3">
            <div class="col-12 col-xl-6">
              <div class="oms-table-scroll">
                <table class="table table-hover oms-data-table mb-0">
                  <thead>
                    <tr>
                      <th style="width: 160px">{{ $t('basic-system.docs.colStatusValue') }}</th>
                      <th>{{ $t('basic-system.docs.colStatusLabel') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in statusRows" :key="row.value">
                      <td>
                        <code class="small">{{ row.value }}</code>
                      </td>
                      <td>{{ $t((row as { labelKey: string }).labelKey) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div class="col-12 col-xl-6">
              <div class="oms-table-scroll">
                <table class="table table-hover oms-data-table mb-0">
                  <thead>
                    <tr>
                      <th style="width: 160px">{{ $t('basic-system.docs.colActionValue') }}</th>
                      <th>{{ $t('basic-system.docs.colActionLabel') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in actionRows" :key="row.value">
                      <td>
                        <code class="small">{{ row.value }}</code>
                      </td>
                      <td>{{ $t((row as { labelKey: string }).labelKey) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-card mt-3">
        <div class="card-body">
          <h6 class="mb-2">{{ $t('basic-system.docs.financeTitle') }}</h6>
          <p class="text-muted small mb-2">{{ $t('basic-system.docs.financeNote') }}</p>
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th style="width: 160px">{{ $t('basic-system.docs.colStatus') }}</th>
                  <th>{{ $t('basic-system.docs.colLabel') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in financeRows" :key="row.value">
                  <td>
                    <code class="small">{{ row.value }}</code>
                  </td>
                  <td>{{ $t((row as { labelKey: string }).labelKey) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="row g-3 mt-1">
        <div class="col-12 col-xl-6">
          <div class="card oms-card h-100">
            <div class="card-body">
              <h6 class="mb-2">{{ $t('basic-system.docs.permissionTitle') }}</h6>
              <div class="d-flex flex-wrap gap-2">
                <Tag color="blue">{{ $t(dataScopeKey('all')) }}</Tag>
                <Tag>{{ $t(dataScopeKey('own')) }}</Tag>
              </div>
            </div>
          </div>
        </div>
        <div class="col-12 col-xl-6">
          <div class="card oms-card h-100">
            <div class="card-body">
              <h6 class="mb-2">{{ $t('basic-system.docs.priceBasisTitle') }}</h6>
              <p class="mb-0 small">{{ $t('basic-system.docs.priceBasis') }}</p>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-card mt-3">
        <div class="card-body">
          <h6 class="mb-2">{{ $t('basic-system.docs.notImplementedTitle') }}</h6>
          <p class="text-muted small">{{ $t('basic-system.docs.notImplemented') }}</p>
          <RouterLink class="small" to="/docs/changelog">
            {{ $t('basic-system.docs.changelogLink') }}
          </RouterLink>
        </div>
      </div>
    </template>
  </div>
</template>
