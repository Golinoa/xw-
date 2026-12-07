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
  Table,
  Tag,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { stageLabelKey, stageTagColor } from '../lead-display';
import type { TrashRow } from './lead-trash-display';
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

const columns = [
  { dataIndex: 'name', key: 'name', title: $t('leadTrash.colLead') },
  { dataIndex: 'stage', key: 'stage', title: $t('leadTrash.colStage'), width: 110 },
  { dataIndex: 'ownerName', key: 'ownerName', title: $t('leadTrash.colOwner'), width: 140 },
  { dataIndex: 'createdAt', key: 'createdAt', title: $t('leadTrash.colCreatedAt'), width: 170 },
  { key: 'action', title: $t('leadTrash.colAction'), width: 120 },
];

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
    message.error(
      error instanceof ApiClientError ? error.message : $t('leadTrash.restoreFailed'),
    );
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
  <Page :description="$t('leadTrash.description')" :title="$t('shell.menu.leadsTrash')">
    <Card>
      <Alert
        v-if="!canRead"
        class="mb-4"
        data-testid="trash-no-permission"
        show-icon
        type="warning"
        :message="$t('leadTrash.noPermission')"
      />
      <template v-else>
        <Alert
          class="mb-4"
          data-testid="trash-no-soft-delete"
          show-icon
          type="info"
          :message="$t('leadTrash.noSoftDelete')"
        />
        <Alert class="mb-4" show-icon type="warning" :message="$t('leadTrash.restoreHint')" />

        <Alert
          v-if="errorText"
          class="mb-4"
          data-testid="trash-error"
          show-icon
          type="error"
          :message="errorText"
        >
          <template #action>
            <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
          </template>
        </Alert>

        <div class="mb-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>{{ $t('leadTrash.summary', {
            total: summary.total,
            owned: summary.owned,
            unowned: summary.unowned,
          }) }}</span>
          <span class="ml-auto">{{ $t('leadTrash.total', { total }) }}</span>
        </div>

        <Table
          :columns="columns"
          :data-source="items"
          :loading="loading"
          :locale="{ emptyText: $t('leadTrash.empty') }"
          :pagination="false"
          row-key="id"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'name'">
              <div class="font-semibold">{{ (record as TrashRow).name }}</div>
              <div class="text-sm text-muted-foreground">
                {{ displayText((record as TrashRow).contact) }}
              </div>
            </template>
            <template v-else-if="column.key === 'stage'">
              <Tag :color="stageTagColor((record as TrashRow).stage)">
                {{ $t(stageLabelKey((record as TrashRow).stage as LeadStage)) }}
              </Tag>
            </template>
            <template v-else-if="column.key === 'ownerName'">
              {{ displayText((record as TrashRow).ownerName) }}
            </template>
            <template v-else-if="column.key === 'createdAt'">
              {{ formatDateTime((record as TrashRow).createdAt) }}
            </template>
            <template v-else-if="column.key === 'action'">
              <Popconfirm
                v-if="canWrite && canRestore(record as TrashRow)"
                :cancel-text="$t('common.cancel')"
                :ok-text="$t('leadTrash.restore')"
                :title="$t('leadTrash.restoreConfirm', { name: (record as TrashRow).name })"
                @confirm="restore(record as TrashRow)"
              >
                <Button
                  :loading="restoringId === (record as TrashRow).id"
                  size="small"
                  type="link"
                >
                  {{ $t('leadTrash.restore') }}
                </Button>
              </Popconfirm>
              <span v-else class="text-muted-foreground">{{ $t('leadTrash.noAction') }}</span>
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
      </template>
    </Card>
  </Page>
</template>
