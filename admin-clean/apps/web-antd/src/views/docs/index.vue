<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';

import { Page } from '@vben/common-ui';

import { Alert, Card, Table, Tag } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  DOC_NAV,
  dataScopeKey,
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

const navColumns = [
  { dataIndex: 'path', key: 'path', title: $t('basic-system.docs.colPath'), width: 240 },
  { key: 'menu', title: $t('basic-system.docs.colMenu') },
  { key: 'read', title: $t('basic-system.docs.colPermission'), width: 220 },
  { key: 'write', title: $t('basic-system.docs.colWrite'), width: 220 },
];

const statusColumns = [
  { dataIndex: 'value', key: 'value', title: $t('basic-system.docs.colStatusValue'), width: 160 },
  { key: 'label', title: $t('basic-system.docs.colStatusLabel') },
];

const actionColumns = [
  { dataIndex: 'value', key: 'value', title: $t('basic-system.docs.colActionValue'), width: 160 },
  { key: 'label', title: $t('basic-system.docs.colActionLabel') },
];

const financeColumns = [
  { dataIndex: 'value', key: 'value', title: $t('basic-system.docs.colStatus'), width: 160 },
  { key: 'label', title: $t('basic-system.docs.colLabel') },
];

onMounted(() => {
  loading.value = false;
});
</script>

<template>
  <Page :description="$t('basic-system.docs.description')" :title="$t('shell.menu.docs')">
    <Alert v-if="!canRead" :message="$t('basic-system.docs.forbidden')" show-icon type="warning" />

    <Card v-else :loading="loading">
      <div class="space-y-8">
        <section>
          <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.docs.navTitle') }}</h3>
          <Table
            :columns="navColumns"
            :data-source="navRows"
            :pagination="false"
            row-key="key"
            size="small"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'path'">
                <RouterLink :to="(record as { path: string }).path">
                  <code class="text-xs">{{ (record as { path: string }).path }}</code>
                </RouterLink>
              </template>
              <template v-else-if="column.key === 'menu'">
                {{ $t((record as { menuKey: string }).menuKey) }}
              </template>
              <template v-else-if="column.key === 'read'">
                <code v-if="(record as { readPermission?: Permission }).readPermission" class="text-xs">
                  {{ (record as { readPermission?: Permission }).readPermission }}
                </code>
                <span v-else class="text-muted-foreground">{{ $t('basic-system.common.all') }}</span>
              </template>
              <template v-else-if="column.key === 'write'">
                <code v-if="(record as { writePermission?: Permission }).writePermission" class="text-xs">
                  {{ (record as { writePermission?: Permission }).writePermission }}
                </code>
                <span v-else class="text-muted-foreground">—</span>
              </template>
            </template>
          </Table>
        </section>

        <section>
          <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.docs.orderTitle') }}</h3>
          <p class="mb-2 text-sm text-muted-foreground">{{ $t('basic-system.docs.orderNote') }}</p>
          <div class="grid gap-4 md:grid-cols-2">
            <Table
              :columns="statusColumns"
              :data-source="statusRows"
              :pagination="false"
              row-key="value"
              size="small"
            >
              <template #bodyCell="{ column, record }">
                <template v-if="column.key === 'label'">
                  {{ $t((record as { labelKey: string }).labelKey) }}
                </template>
              </template>
            </Table>
            <Table
              :columns="actionColumns"
              :data-source="actionRows"
              :pagination="false"
              row-key="value"
              size="small"
            >
              <template #bodyCell="{ column, record }">
                <template v-if="column.key === 'label'">
                  {{ $t((record as { labelKey: string }).labelKey) }}
                </template>
              </template>
            </Table>
          </div>
        </section>

        <section>
          <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.docs.financeTitle') }}</h3>
          <p class="mb-2 text-sm text-muted-foreground">
            {{ $t('basic-system.docs.financeNote') }}
          </p>
          <Table
            :columns="financeColumns"
            :data-source="financeRows"
            :pagination="false"
            row-key="value"
            size="small"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'label'">
                {{ $t((record as { labelKey: string }).labelKey) }}
              </template>
            </template>
          </Table>
        </section>

        <section>
          <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.docs.permissionTitle') }}</h3>
          <div class="flex flex-wrap gap-2">
            <Tag color="blue">{{ $t(dataScopeKey('all')) }}</Tag>
            <Tag>{{ $t(dataScopeKey('own')) }}</Tag>
          </div>
        </section>

        <section>
          <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.docs.priceBasisTitle') }}</h3>
          <p class="text-sm">{{ $t('basic-system.docs.priceBasis') }}</p>
        </section>

        <section>
          <h3 class="mb-2 text-base font-medium">{{ $t('basic-system.docs.notImplementedTitle') }}</h3>
          <p class="text-sm text-muted-foreground">{{ $t('basic-system.docs.notImplemented') }}</p>
          <RouterLink class="mt-2 inline-block text-sm" to="/docs/changelog">
            {{ $t('basic-system.docs.changelogLink') }}
          </RouterLink>
        </section>
      </div>
    </Card>
  </Page>
</template>
