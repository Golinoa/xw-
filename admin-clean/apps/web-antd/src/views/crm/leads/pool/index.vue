<script lang="ts" setup>
import type { LeadStage, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  message,
  Pagination,
  Popconfirm,
  Select,
  SelectOption,
  Table,
  Tag,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { budgetFilled, stageLabelKey, stageTagColor } from '../lead-display';
import type { PoolRow, PoolSort } from './lead-pool-display';
import { poolSummary, sortPoolRows, staleHintKey, toPoolRows } from './lead-pool-display';

/**
 * 公海线索页。
 *
 * 数据来自 listLeads + inPool=true（服务端把 inPool 翻成 owner_id is null），
 * 认领走 claimLead（服务端要求 owner_id 为空、未转客户、version 匹配）。
 * 页面不自己算「谁该在公海」，只把服务端返回的集合按契约再防一遍。
 */
defineOptions({ name: 'CrmLeadsPool' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const items = ref<PoolRow[]>([]);
const total = ref(0);
const claimingId = ref<null | string>(null);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));

const filters = reactive({ page: 1, pageSize: DEFAULT_PAGE_SIZE, sort: 'idleDesc' as PoolSort });
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

const sortOptions = computed(() => [
  { label: $t('leadPool.sortIdle'), value: 'idleDesc' },
  { label: $t('leadPool.sortCreated'), value: 'createdDesc' },
]);

const columns = computed(() => [
  { dataIndex: 'name', key: 'name', title: $t('leadPool.colLead') },
  { dataIndex: 'budgetMin', key: 'budget', title: $t('leadPool.colBudget'), width: 180 },
  { dataIndex: 'stage', key: 'stage', title: $t('leadPool.colStage'), width: 110 },
  { dataIndex: 'idleDays', key: 'idleDays', title: $t('leadPool.colIdle'), width: 170 },
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('leadPool.colCreatedAt'), width: 170 },
  { key: 'action', title: $t('leadPool.colAction'), width: 110 },
]);

const summary = computed(() => poolSummary(items.value));

/** 请求序号：翻页快于响应时，后到的旧响应会被丢掉，避免页码与内容错位。 */
let requestSeq = 0;

async function load() {
  if (!canRead.value) {
    items.value = [];
    total.value = 0;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('listLeads', {
      body: {
        inPool: true,
        order: 'desc',
        page: filters.page,
        pageSize: filters.pageSize,
        sort: 'createdAt',
      },
    });
    if (seq !== requestSeq) return;
    items.value = sortPoolRows(toPoolRows(result.items, new Date()), filters.sort);
    total.value = result.total;
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    errorText.value = error instanceof ApiClientError ? error.message : $t('leadPool.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function claim(row: PoolRow) {
  if (!canWrite.value) {
    message.warning($t('leadPool.claimNoPermission'));
    return;
  }
  claimingId.value = row.id;
  try {
    await authStore.api.call('claimLead', { body: { leadId: row.id, version: row.version } });
    message.success($t('leadPool.claimed'));
    await load();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leadPool.claimFailed'));
  } finally {
    claimingId.value = null;
  }
}

function onSortChange(value: unknown) {
  filters.sort = value === 'createdDesc' ? 'createdDesc' : 'idleDesc';
  items.value = sortPoolRows(items.value, filters.sort);
}

function onPageChange(page: number, pageSize: number) {
  filters.page = pageSize === filters.pageSize ? page : 1;
  filters.pageSize = pageSize;
  void load();
}

onMounted(load);
</script>

<template>
  <Page :description="$t('leadPool.description')" :title="$t('shell.menu.leadsPool')">
    <Card>
      <Alert
        v-if="!canRead"
        class="mb-4"
        data-testid="pool-no-permission"
        show-icon
        type="warning"
        :message="$t('leadPool.noPermission')"
      />
      <Alert v-else class="mb-4" show-icon type="info" :message="$t('leadPool.note')" />

      <Alert
        v-if="errorText"
        class="mb-4"
        data-testid="pool-error"
        show-icon
        type="error"
        :message="errorText"
      >
        <template #action>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </template>
      </Alert>

      <div class="mb-4 flex flex-wrap items-center gap-3">
        <span class="text-sm text-muted-foreground">
          {{ $t('leadPool.summary', { stale: summary.stale, total: summary.total }) }}
        </span>
        <Select :value="filters.sort" aria-label="pool-sort" class="w-[180px]" @change="onSortChange">
          <SelectOption v-for="option in sortOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </SelectOption>
        </Select>
        <span class="ml-auto text-sm text-muted-foreground">
          {{ $t('leadPool.total', { total }) }}
        </span>
      </div>

      <Table
        :columns="columns"
        :data-source="items"
        :loading="loading"
        :locale="{ emptyText: $t('leadPool.empty') }"
        :pagination="false"
        row-key="id"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">
            <div class="font-semibold">{{ (record as PoolRow).name }}</div>
            <div class="text-sm text-muted-foreground">
              {{ displayText((record as PoolRow).contact) }}
            </div>
            <div class="text-sm text-muted-foreground">
              {{ displayText((record as PoolRow).source) }} →
              {{ displayText((record as PoolRow).destination) }}
            </div>
          </template>
          <template v-else-if="column.key === 'budget'">
            <template
              v-if="budgetFilled((record as PoolRow).budgetMin, (record as PoolRow).budgetMax)"
            >
              {{ formatMoney((record as PoolRow).budgetMin) }} ~
              {{ formatMoney((record as PoolRow).budgetMax) }}
            </template>
            <span v-else class="text-muted-foreground">{{ $t('leads.budgetUnset') }}</span>
          </template>
          <template v-else-if="column.key === 'stage'">
            <Tag :color="stageTagColor((record as PoolRow).stage as LeadStage)">
              {{ $t(stageLabelKey((record as PoolRow).stage as LeadStage)) }}
            </Tag>
          </template>
          <template v-else-if="column.key === 'idleDays'">
            <div>{{ $t('leadPool.idleDaysValue', { days: (record as PoolRow).idleDays }) }}</div>
            <div v-if="staleHintKey(record as PoolRow)" class="text-sm text-amber-600">
              {{ $t(staleHintKey(record as PoolRow)) }}
            </div>
          </template>
          <template v-else-if="column.key === 'createdAt'">
            {{ formatDateTime((record as PoolRow).createdAt) }}
          </template>
          <template v-else-if="column.key === 'action'">
            <Popconfirm
              v-if="canWrite"
              :cancel-text="$t('common.cancel')"
              :ok-text="$t('leadPool.claim')"
              :title="$t('leadPool.claimConfirm', { name: (record as PoolRow).name })"
              @confirm="claim(record as PoolRow)"
            >
              <Button :loading="claimingId === (record as PoolRow).id" size="small" type="link">
                {{ $t('leadPool.claim') }}
              </Button>
            </Popconfirm>
            <span v-else class="text-muted-foreground">—</span>
          </template>
        </template>
      </Table>

      <div v-if="total > 0" class="mt-4 flex justify-end">
        <Pagination
          :current="filters.page"
          :page-size="filters.pageSize"
          :page-size-options="pageSizeOptions"
          :total="total"
          show-size-changer
          @change="onPageChange"
        />
      </div>
    </Card>
  </Page>
</template>
