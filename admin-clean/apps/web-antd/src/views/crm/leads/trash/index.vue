<script lang="ts" setup>
import type { LeadStage, Permission } from '@erp/contracts';

import type { TrashRow } from './lead-trash-display';

import { computed, onMounted, reactive, ref } from 'vue';

import {
  authorizationForRole,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  PERMISSIONS,
} from '@erp/contracts';
import { Button, message, Pagination, Popconfirm, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { stageLabelKey, stageTagColor } from '../lead-display';
import {
  canRestore,
  clampRestoreDetail,
  restoreDetail,
  toTrashRows,
  trashSummary,
} from './lead-trash-display';

/**
 * 线索回收站。
 *
 * 事实：leads 表没有 deleted_at，契约里也没有删除/恢复端点。业务上「放弃」= stage lost，
 * 所以本页列的是 lost 阶段线索，恢复动作走 followUpLead（把阶段推回「需求沟通」）。
 * 页面显式写明这一点，避免让人以为存在真正的软删除。
 */
defineOptions({ name: 'CrmLeadsTrash' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const items = ref<TrashRow[]>([]);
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

const summary = computed(() => trashSummary(items.value));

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
        order: 'desc',
        page: filters.page,
        pageSize: filters.pageSize,
        sort: 'createdAt',
        stage: 'lost',
      },
    });
    if (seq !== requestSeq) return;
    items.value = toTrashRows(result.items);
    total.value = result.total;
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    total.value = 0;
    errorText.value = error instanceof ApiClientError ? error.message : $t('leadTrash.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

async function restore(row: TrashRow) {
  if (!canWrite.value) {
    message.warning($t('leadTrash.restoreNoPermission'));
    return;
  }
  restoringId.value = row.id;
  try {
    await authStore.api.call('followUpLead', {
      body: {
        detail: clampRestoreDetail(restoreDetail(row)),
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
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.menu.leadsTrash') }}</h5>
      <p class="mb-0">{{ $t('leadTrash.description') }}</p>
    </div>

    <div v-if="!canRead" class="alert alert-warning" data-testid="trash-no-permission" role="alert">
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadTrash.noPermission') }}
    </div>

    <template v-else>
      <div class="alert alert-info" data-testid="trash-no-soft-delete" role="alert">
        <i class="bi bi-info-circle me-2"></i>{{ $t('leadTrash.noSoftDelete') }}
      </div>
      <div class="alert alert-warning" role="alert">
        <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadTrash.restoreHint') }}
      </div>

      <div v-if="errorText" class="alert alert-danger" data-testid="trash-error" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">{{ errorText }}</span>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </div>
      </div>

      <div class="card oms-card oms-list-card">
        <div class="card-body p-0">
          <div class="d-flex flex-wrap align-items-center gap-2 p-3 text-muted small">
            <span>
              {{
                $t('leadTrash.summary', {
                  total: summary.total,
                  owned: summary.owned,
                  unowned: summary.unowned,
                })
              }}
            </span>
            <span class="ms-auto">{{ $t('leadTrash.total', { total }) }}</span>
          </div>

          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table mb-0">
              <thead>
                <tr>
                  <th>{{ $t('leadTrash.colLead') }}</th>
                  <th style="width: 110px">{{ $t('leadTrash.colStage') }}</th>
                  <th style="width: 140px">{{ $t('leadTrash.colOwner') }}</th>
                  <th style="width: 170px">{{ $t('leadTrash.colCreatedAt') }}</th>
                  <th style="width: 120px">{{ $t('leadTrash.colAction') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in items" :key="row.id">
                  <td>
                    <div class="fw-semibold">{{ row.name }}</div>
                    <div class="text-muted small">{{ displayText(row.contact) }}</div>
                  </td>
                  <td>
                    <Tag :color="stageTagColor(row.stage)">
                      {{ $t(stageLabelKey(row.stage as LeadStage)) }}
                    </Tag>
                  </td>
                  <td>{{ displayText(row.ownerName) }}</td>
                  <td>{{ formatDateTime(row.createdAt) }}</td>
                  <td>
                    <Popconfirm
                      v-if="canWrite && canRestore(row)"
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
                <tr v-if="items.length === 0">
                  <td class="text-center text-muted py-5" colspan="5">
                    {{ loading ? $t('common.loading') : $t('leadTrash.empty') }}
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
              :show-size-changer="true"
              @change="onPageChange"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
