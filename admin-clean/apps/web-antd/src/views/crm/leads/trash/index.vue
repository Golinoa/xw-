<script lang="ts" setup>
import type { Lead, Permission } from '@erp/contracts';

import type { TrashRow } from './lead-trash-display';
import type { TrashTableRow } from './lead-trash-table';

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
import { canRestore, clampRestoreDetail, restoreDetail, toTrashRow } from './lead-trash-display';
import { toTrashTableRows } from './lead-trash-table';

/**
 * 线索回收站（目标站 leads_trash 的内容区）。
 *
 * 事实：leads 表没有 deleted_at，契约里也没有删除/恢复端点。业务上「放弃」= stage lost，
 * 所以本页列的是 lost 阶段线索，恢复动作走 followUpLead（把阶段推回「需求沟通」）。
 * 表头逐列对齐目标站（12 列），行模型在 trash/lead-trash-table.ts：
 * 「编号」用 id 前八位大写，「删除时间」用 last_follow_up_at（缺失退回 created_at）。
 */
defineOptions({ name: 'CrmLeadsTrash' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const leads = ref<Lead[]>([]);
const total = ref(0);
const restoringId = ref<null | string>(null);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.ORDER_WRITE));

const filters = reactive({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
const pageSizeOptions = PAGE_SIZE_OPTIONS.map(String);

const rows = computed<TrashTableRow[]>(() => toTrashTableRows(leads.value));
const trashRows = computed(() => {
  const map = new Map<string, TrashRow>();
  for (const lead of leads.value) map.set(lead.id, toTrashRow(lead));
  return map;
});

function budgetText(row: TrashTableRow): string {
  if (row.budgetMin === null && row.budgetMax === null) return '—';
  return formatMoney(row.budgetMin ?? 0) + ' ~ ' + formatMoney(row.budgetMax ?? 0);
}

function canRestoreRow(row: TrashTableRow): boolean {
  const target = trashRows.value.get(row.id);
  return target ? canRestore(target) : false;
}

function restoreDetailOf(row: TrashTableRow): string {
  const target = trashRows.value.get(row.id);
  return target ? restoreDetail(target) : '';
}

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
        order: 'desc',
        page: filters.page,
        pageSize: filters.pageSize,
        sort: 'createdAt',
        stage: 'lost',
      },
    });
    if (seq !== requestSeq) return;
    leads.value = result.items;
    total.value = result.total;
  } catch (error) {
    if (seq !== requestSeq) return;
    leads.value = [];
    total.value = 0;
    errorText.value = error instanceof ApiClientError ? error.message : $t('leadTrash.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function restore(row: TrashTableRow) {
  if (!canWrite.value) {
    message.warning($t('leadTrash.restoreNoPermission'));
    return;
  }
  restoringId.value = row.id;
  try {
    await authStore.api.call('followUpLead', {
      body: {
        detail: clampRestoreDetail(restoreDetailOf(row)),
        leadId: row.id,
        stage: 'contacting',
      },
    });
    message.success($t('leadTrash.restored'));
    await load();
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leadTrash.restoreFailed'));
  } finally {
    restoringId.value = null;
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
  <div class="target-page lead-trash-page">
    <CrmPageHeader
      :subtitle="$t('leadTrash.count', { total })"
      :title="$t('shell.menu.leadsTrash')"
    />

    <div v-if="!canRead" class="alert alert-warning" data-testid="trash-no-permission" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadTrash.noPermission') }}
    </div>

    <template v-else>
      <div v-if="errorText" class="alert alert-danger" data-testid="trash-error" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">{{ errorText }}</span>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0" data-testid="crm-trash-table">
              <thead>
                <tr>
                  <th style="width: 110px">{{ $t('leadTrash.colNumber') }}</th>
                  <th>{{ $t('leadTrash.colName') }}</th>
                  <th style="width: 130px">{{ $t('leadTrash.colPhone') }}</th>
                  <th style="width: 120px">{{ $t('leadTrash.colDestination') }}</th>
                  <th style="width: 110px">{{ $t('leadTrash.colDepartureCity') }}</th>
                  <th style="width: 120px">{{ $t('leadTrash.colDepartureDate') }}</th>
                  <th style="width: 150px">{{ $t('leadTrash.colBudget') }}</th>
                  <th style="width: 110px">{{ $t('leadTrash.colStage') }}</th>
                  <th style="width: 100px">{{ $t('leadTrash.colSource') }}</th>
                  <th style="width: 110px">{{ $t('leadTrash.colOwner') }}</th>
                  <th style="width: 160px">{{ $t('leadTrash.colDeletedAt') }}</th>
                  <th style="width: 90px">{{ $t('leadTrash.colAction') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :key="row.id">
                  <td class="text-muted">{{ row.number }}</td>
                  <td class="fw-semibold">{{ row.name }}</td>
                  <td>{{ displayText(row.contact) }}</td>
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
                  <td>{{ displayText(row.ownerName) }}</td>
                  <td>{{ formatDateTime(row.deletedAt) }}</td>
                  <td>
                    <Popconfirm
                      v-if="canWrite && canRestoreRow(row)"
                      :cancel-text="$t('common.cancel')"
                      :ok-text="$t('leadTrash.restore')"
                      :title="$t('leadTrash.restoreConfirm', { name: row.name })"
                      @confirm="restore(row)"
                    >
                      <Button :loading="restoringId === row.id" size="small" type="link">
                        {{ $t('leadTrash.restore') }}
                      </Button>
                    </Popconfirm>
                    <span v-else class="text-muted">{{ $t('leadTrash.noAction') }}</span>
                  </td>
                </tr>
                <tr v-if="rows.length === 0">
                  <td class="text-center text-muted py-5" colspan="12">
                    {{ loading ? $t('common.loading') : $t('leadTrash.emptyNow') }}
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
