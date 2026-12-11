<script lang="ts" setup>
import type { LeadStage, Permission } from '@erp/contracts';

import type { PoolRow, PoolSort } from './lead-pool-display';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { Button, message, Pagination, Popconfirm, Select, SelectOption, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { budgetFilled, stageLabelKey, stageTagColor } from '../lead-display';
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
  <div class="target-page lead-pool-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.menu.leadsPool') }}</h5>
      <p class="mb-0">{{ $t('leadPool.description') }}</p>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="pool-no-permission" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadPool.noPermission') }}
    </div>

    <template v-else>
      <div class="alert alert-info" role="alert">
        <i class="bi bi-info-circle me-2"></i>{{ $t('leadPool.note') }}
      </div>

      <div v-if="errorText" class="alert alert-danger" data-testid="pool-error" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">{{ errorText }}</span>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="d-flex flex-wrap align-items-center gap-2 p-3">
            <span class="text-muted small">
              {{ $t('leadPool.summary', { stale: summary.stale, total: summary.total }) }}
            </span>
            <Select
              :value="filters.sort"
              aria-label="pool-sort"
              style="width: 180px"
              @change="onSortChange"
            >
              <SelectOption v-for="option in sortOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </SelectOption>
            </Select>
            <span class="ms-auto text-muted small">{{ $t('leadPool.total', { total }) }}</span>
          </div>

          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th>{{ $t('leadPool.colLead') }}</th>
                  <th style="width: 180px">{{ $t('leadPool.colBudget') }}</th>
                  <th style="width: 110px">{{ $t('leadPool.colStage') }}</th>
                  <th style="width: 170px">{{ $t('leadPool.colIdle') }}</th>
                  <th style="width: 170px">{{ $t('leadPool.colCreatedAt') }}</th>
                  <th style="width: 110px">{{ $t('leadPool.colAction') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in items" :key="row.id">
                  <td>
                    <div class="fw-semibold">{{ row.name }}</div>
                    <div class="text-muted small">{{ displayText(row.contact) }}</div>
                    <div class="text-muted small">
                      {{ displayText(row.source) }} → {{ displayText(row.destination) }}
                    </div>
                  </td>
                  <td>
                    <template v-if="budgetFilled(row.budgetMin, row.budgetMax)">
                      {{ formatMoney(row.budgetMin) }} ~ {{ formatMoney(row.budgetMax) }}
                    </template>
                    <span v-else class="text-muted">{{ $t('leads.budgetUnset') }}</span>
                  </td>
                  <td>
                    <Tag :color="stageTagColor(row.stage as LeadStage)">
                      {{ $t(stageLabelKey(row.stage as LeadStage)) }}
                    </Tag>
                  </td>
                  <td>
                    <div>{{ $t('leadPool.idleDaysValue', { days: row.idleDays }) }}</div>
                    <div v-if="staleHintKey(row)" class="text-warning small">
                      {{ $t(staleHintKey(row) as string) }}
                    </div>
                  </td>
                  <td>{{ formatDateTime(row.createdAt) }}</td>
                  <td>
                    <Popconfirm
                      v-if="canWrite"
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('leadPool.claim')"
                      :title="$t('leadPool.claimConfirm', { name: row.name })"
                      @confirm="claim(row)"
                    >
                      <Button :loading="claimingId === row.id" size="small" type="link">
                        {{ $t('leadPool.claim') }}
                      </Button>
                    </Popconfirm>
                    <span v-else class="text-muted">—</span>
                  </td>
                </tr>
                <tr v-if="items.length === 0">
                  <td class="text-center text-muted py-5" colspan="6">
                    {{ loading ? $t('common.loading') : $t('leadPool.empty') }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-if="total > 0" class="d-flex justify-content-end p-3">
            <Pagination
              :current="filters.page"
              :page-size="filters.pageSize"
              :page-size-options="pageSizeOptions"
              :total="total"
              show-size-changer
              @change="onPageChange"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
