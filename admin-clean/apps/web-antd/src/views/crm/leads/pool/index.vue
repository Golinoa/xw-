<script lang="ts" setup>
import type { Lead, Permission } from '@erp/contracts';

import type { PoolTableRow } from './lead-pool-table';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { Button, message, Pagination, Popconfirm, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime, formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import CrmPageHeader from '../crm-page-header.vue';
import { stageLabelKey, stageTagColor } from '../lead-display';
import { toPoolTableRows } from './lead-pool-table';

/**
 * 公海线索页（目标站 leads_pool 的内容区）。
 *
 * 数据来自 listLeads + inPool=true（服务端把 inPool 翻成 owner_id is null），
 * 认领走 claimLead（服务端要求 owner_id 为空、未转客户、version 匹配）。
 * 表头逐列对齐目标站（11 列），行模型在 pool/lead-pool-table.ts：
 * 「原负责人」契约里没有字段，恒显示「—」，并在 parity 文档里列为后端缺口。
 */
defineOptions({ name: 'CrmLeadsPool' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const leads = ref<Lead[]>([]);
const total = ref(0);
const claimingId = ref<null | string>(null);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));

const filters = reactive({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

const rows = computed<PoolTableRow[]>(() => toPoolTableRows(leads.value, new Date()));

function budgetText(row: PoolTableRow): string {
  if (row.budgetMin === null && row.budgetMax === null) return '—';
  const min = row.budgetMin ?? 0;
  const max = row.budgetMax ?? 0;
  return formatMoney(min) + ' ~ ' + formatMoney(max);
}

/** 请求序号：翻页快于响应时，后到的旧响应会被丢掉，避免页码与内容错位。 */
let requestSeq = 0;

async function load() {
  if (!canRead.value) {
    leads.value = [];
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
    leads.value = result.items;
    total.value = result.total;
  } catch (error) {
    if (seq !== requestSeq) return;
    leads.value = [];
    total.value = 0;
    errorText.value = error instanceof ApiClientError ? error.message : $t('leadPool.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function claim(row: PoolTableRow) {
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

function onPageChange(page: number, pageSize: number) {
  filters.page = pageSize === filters.pageSize ? page : 1;
  filters.pageSize = pageSize;
  void load();
}

onMounted(load);
</script>

<template>
  <div class="target-page lead-pool-page">
    <CrmPageHeader
      :subtitle="$t('leadPool.count', { total })"
      :title="$t('shell.menu.leadsPool')"
    />

    <div v-if="!canRead" class="alert alert-warning" data-testid="pool-no-permission" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadPool.noPermission') }}
    </div>

    <template v-else>
      <div v-if="errorText" class="alert alert-danger" data-testid="pool-error" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">{{ errorText }}</span>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0" data-testid="crm-pool-table">
              <thead>
                <tr>
                  <th>{{ $t('leadPool.colName') }}</th>
                  <th style="width: 130px">{{ $t('leadPool.colPhone') }}</th>
                  <th style="width: 120px">{{ $t('leadPool.colDestination') }}</th>
                  <th style="width: 110px">{{ $t('leadPool.colDepartureCity') }}</th>
                  <th style="width: 120px">{{ $t('leadPool.colDepartureDate') }}</th>
                  <th style="width: 150px">{{ $t('leadPool.colBudget') }}</th>
                  <th style="width: 110px">{{ $t('leadPool.colStage') }}</th>
                  <th style="width: 100px">{{ $t('leadPool.colSource') }}</th>
                  <th style="width: 110px">{{ $t('leadPool.colOriginalOwner') }}</th>
                  <th style="width: 160px">{{ $t('leadPool.colCreatedAt') }}</th>
                  <th style="width: 90px">{{ $t('leadPool.colAction') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :key="row.id">
                  <td class="fw-semibold">{{ row.name }}</td>
                  <td>{{ displayText(row.phone) }}</td>
                  <td>{{ displayText(row.destination) }}</td>
                  <td>{{ displayText(row.departureCity) }}</td>
                  <td>{{ displayText(row.expectedDate) }}</td>
                  <td>{{ budgetText(row) }}</td>
                  <td>
                    <Tag :color="stageTagColor(row.stage)">
                      {{ $t(stageLabelKey(row.stage)) }}
                    </Tag>
                  </td>
                  <td>{{ displayText(row.source) }}</td>
                  <td>{{ displayText(row.originalOwner) }}</td>
                  <td>{{ formatDateTime(row.createdAt) }}</td>
                  <td>
                    <Popconfirm
                      v-if="canWrite"
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('leadPool.claim')"
                      :title="$t('leadPool.claimConfirm')"
                      @confirm="claim(row)"
                    >
                      <Button :loading="claimingId === row.id" size="small" type="link">
                        {{ $t('leadPool.claim') }}
                      </Button>
                    </Popconfirm>
                    <span v-else class="text-muted">—</span>
                  </td>
                </tr>
                <tr v-if="rows.length === 0">
                  <td class="text-center text-muted py-5" colspan="11">
                    {{ loading ? $t('common.loading') : $t('leadPool.emptyNow') }}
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
              :show-size-changer="true"
              :total="total"
              @change="onPageChange"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
