<script lang="ts" setup>
import type { FinanceApplicationItem, SortOrder } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import { authorizationForRole, DEFAULT_PAGE_SIZE, PERMISSIONS } from '@erp/contracts';
import { Pagination } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  amountClassOf,
  APPLICATION_KIND_LABEL_KEYS,
  PAYMENT_METHOD_LABEL_KEYS,
  signedAmountOf,
  typeBadgeClass,
} from '../finance-application-display';

defineOptions({ name: 'FinanceApplicationsTrash' });

/**
 * 回收站（对齐目标站 /customer-payments/trash、/supplier-payments/trash）。
 *
 * 删除不是「消失」：软删之后这一页能看见、能恢复；彻底删除是第二道门，
 * 库函数还要求 settings.manage，所以这里是否显示按钮只是少给点错机会。
 * 恢复和彻底删除都是批量动作（目标站 batch_action=restore / delete），
 * 单选只是「批量里的一条」。
 */

const authStore = useAuthStore();
const router = useRouter();

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_WRITE));
const canPurge = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));

const rows = ref<FinanceApplicationItem[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(DEFAULT_PAGE_SIZE);
const sort = ref<'amount' | 'createdAt' | 'occurredOn'>('createdAt');
const order = ref<SortOrder>('desc');
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');
const selectedIds = ref<string[]>([]);
const purgeDialogOpen = ref(false);
const submitting = ref(false);
const actionError = ref('');

const selectedCount = computed(() => selectedIds.value.length);

function isSelected(row: FinanceApplicationItem): boolean {
  return selectedIds.value.includes(row.id);
}

function toggleRow(row: FinanceApplicationItem, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const next = selectedIds.value.filter((id) => id !== row.id);
  selectedIds.value = checked ? [...next, row.id] : next;
}

function toggleAll(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  selectedIds.value = checked ? rows.value.map((row) => row.id) : [];
}

function clearSelection(): void {
  selectedIds.value = [];
}

async function load(): Promise<void> {
  if (!canRead.value) {
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  try {
    const result = await authStore.api.call('listFinanceApplications', {
      body: {
        order: order.value,
        page: page.value,
        pageSize: pageSize.value,
        sort: sort.value,
        trashed: true,
      },
    });
    rows.value = result.items;
    total.value = result.total;
    selectedIds.value = selectedIds.value.filter((id) =>
      result.items.some((row) => row.id === id),
    );
    viewState.value = 'ready';
  } catch (error_) {
    rows.value = [];
    total.value = 0;
    if (
      error_ instanceof ApiClientError &&
      ['FORBIDDEN', 'TENANT_SCOPE_DENIED'].includes(error_.code)
    ) {
      viewState.value = 'forbidden';
      errorText.value = error_.message;
      return;
    }
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.applications.loadFailed');
  }
}

async function runBatch(action: 'purge' | 'restore'): Promise<void> {
  if (submitting.value || selectedIds.value.length === 0) return;
  submitting.value = true;
  actionError.value = '';
  try {
    const result = await authStore.api.call('batchFinanceApplications', {
      body: { action, ids: [...selectedIds.value] },
    });
    clearSelection();
    purgeDialogOpen.value = false;
    await load();
    // 用库返回的真实影响行数，而不是「已选条数」：状态边界可能让少数行没被改动。
    if (result.affected === 0) {
      actionError.value = $t('finance-pages.applications.deleteFailed');
    }
  } catch (error_) {
    actionError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.applications.deleteFailed');
  } finally {
    submitting.value = false;
  }
}

function onPageChange(next: number, size: number): void {
  page.value = next;
  pageSize.value = size;
  void load();
}

function backToReview(): void {
  void router.push('/review');
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="target-page">
    <div class="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
      <div>
        <h5 class="mb-0 fw-600 c-dark">
          <i class="bi bi-trash3 me-2 c-blue"></i>{{ $t('finance-pages.applications.trashPageTitle') }}
        </h5>
        <p class="text-muted mb-0 tx-s">
          {{ $t('finance-pages.applications.trashPageDesc') }}
        </p>
      </div>
      <button type="button" class="rv-btn-outline" data-testid="trash-back" @click="backToReview">
        <i class="bi bi-arrow-left me-1"></i
        >{{ $t('finance-pages.applications.backToReview') }}
      </button>
    </div>

    <div v-if="viewState === 'forbidden'" class="alert alert-warning" data-testid="trash-forbidden">
      <i class="bi bi-shield-lock me-2"></i
      >{{ $t('finance-pages.applications.forbidden') }}
    </div>

    <template v-else>
      <div v-if="viewState === 'error'" class="alert alert-danger py-2 px-3 mb-3" data-testid="trash-error">
        {{ errorText || $t('finance-pages.applications.loadFailed') }}
      </div>

      <div v-if="selectedCount > 0" class="rv-batch-bar" data-testid="trash-batch-bar">
        <span class="rv-batch-count">
          {{ $t('finance-pages.applications.selectedCount', { count: selectedCount }) }}
        </span>
        <button
          v-if="canWrite"
          type="button"
          class="btn btn-sm btn-primary"
          data-testid="trash-restore-selected"
          :disabled="submitting"
          @click="runBatch('restore')"
        >
          <i class="bi bi-arrow-counterclockwise me-1"></i
          >{{ $t('finance-pages.applications.restoreSelected') }}
        </button>
        <button
          v-if="canPurge"
          type="button"
          class="btn btn-sm rv-btn-danger"
          data-testid="trash-purge-selected"
          :disabled="submitting"
          @click="purgeDialogOpen = true"
        >
          <i class="bi bi-x-octagon me-1"></i
          >{{ $t('finance-pages.applications.purgeSelected') }}
        </button>
        <button type="button" class="btn btn-sm rv-btn-reset" @click="clearSelection">
          {{ $t('finance-pages.applications.batchCancel') }}
        </button>
      </div>

      <div v-if="actionError" class="alert alert-danger py-2 px-3 mb-3" data-testid="trash-action-error">
        {{ actionError }}
      </div>

      <div class="card mb-3 oms-card">
        <div v-if="rows.length === 0" class="p-4 text-center text-muted tx-s" data-testid="trash-empty">
          <i class="bi bi-inbox me-2"></i>{{ $t('finance-pages.applications.trashEmpty') }}
        </div>
        <div v-else class="table-responsive">
          <table class="table oms-striped table-sm table-hover table-borderless rv-sub-table ov-trunc-row">
            <thead>
              <tr>
                <th style="width: 4%">
                  <input
                    v-if="canWrite"
                    type="checkbox"
                    class="rv-row-check"
                    aria-label="select-all"
                    :checked="rows.length > 0 && selectedCount === rows.length"
                    @change="toggleAll"
                  />
                </th>
                <th style="width: 8%">{{ $t('finance-pages.applications.colKind') }}</th>
                <th style="width: 12%">{{ $t('finance-pages.applications.colAmount') }}</th>
                <th style="width: 11%">{{ $t('finance-pages.applications.colMethod') }}</th>
                <th style="width: 15%">{{ $t('finance-pages.applications.colCustomerSupplier') }}</th>
                <th style="width: 18%">{{ $t('finance-pages.applications.colPurpose') }}</th>
                <th style="width: 14%">{{ $t('finance-pages.applications.deletedAt') }}</th>
                <th style="width: 18%">{{ $t('finance-pages.applications.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.id" data-testid="trash-row">
                <td>
                  <input
                    v-if="canWrite"
                    type="checkbox"
                    class="rv-row-check"
                    :checked="isSelected(row)"
                    :aria-label="row.orderNumber"
                    @change="toggleRow(row, $event)"
                  />
                </td>
                <td>
                  <span class="badge" :class="typeBadgeClass(row.kind)">{{
                    $t(APPLICATION_KIND_LABEL_KEYS[row.kind])
                  }}</span>
                </td>
                <td class="fw-semibold" :class="amountClassOf(row.kind)">{{ signedAmountOf(row) }}</td>
                <td class="tx-s">{{ $t(PAYMENT_METHOD_LABEL_KEYS[row.method]) }}</td>
                <td class="tx-s">{{ row.customerName }}</td>
                <td class="tx-xs c-muted">{{ row.lineName }}</td>
                <td class="tx-xs c-muted">{{ row.deletedAt ?? '—' }}</td>
                <td>
                  <button
                    v-if="canWrite"
                    type="button"
                    class="rv-btn-ghost"
                    data-testid="trash-row-restore"
                    @click="
                      selectedIds = [row.id];
                      void runBatch('restore');
                    "
                  >
                    <i class="bi bi-arrow-counterclockwise me-1"></i
                    >{{ $t('finance-pages.applications.restore') }}
                  </button>
                  <button
                    v-if="canPurge"
                    type="button"
                    class="rv-btn-ghost"
                    data-testid="trash-row-purge"
                    @click="
                      selectedIds = [row.id];
                      purgeDialogOpen = true;
                    "
                  >
                    <i class="bi bi-x-octagon me-1"></i
                    >{{ $t('finance-pages.applications.purge') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <nav v-if="total > pageSize" class="d-flex justify-content-end mt-3" aria-label="trash pagination">
        <Pagination
          :current="page"
          :page-size="pageSize"
          :total="total"
          show-size-changer
          @change="onPageChange"
        />
      </nav>
    </template>

    <div
      v-if="purgeDialogOpen"
      class="rv-modal-mask"
      data-testid="trash-purge-mask"
      @click.self="purgeDialogOpen = false"
    >
      <div class="rv-modal-card" role="dialog" aria-modal="true" data-testid="trash-purge-modal">
        <div class="rv-modal-header">
          <h6 class="mb-0 fw-bold">{{ $t('finance-pages.applications.purgeConfirmTitle') }}</h6>
        </div>
        <div class="rv-modal-body">
          <p class="text-muted mb-0 tx-s" data-testid="trash-purge-info">
            {{ $t('finance-pages.applications.purgeConfirmInfo', { count: selectedCount }) }}
          </p>
        </div>
        <div class="rv-modal-footer">
          <button type="button" class="btn btn-sm btn-muted" @click="purgeDialogOpen = false">
            {{ $t('finance-pages.common.cancel') }}
          </button>
          <button
            type="button"
            class="btn btn-sm btn-danger px-4"
            data-testid="trash-confirm-purge"
            :disabled="submitting"
            @click="runBatch('purge')"
          >
            {{ $t('finance-pages.applications.purge') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.target-page .rv-batch-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.45rem 0.75rem;
  margin-bottom: 0.75rem;
  border: 1px solid #fecaca;
  border-radius: 0.5rem;
  background: #fef2f2;
}

.target-page .rv-batch-count {
  font-size: 0.78rem;
  font-weight: 600;
  color: #b91c1c;
}

.target-page .rv-btn-danger {
  background: #dc2626;
  border: 1px solid #dc2626;
  color: #fff;
  font-size: 0.75rem;
  padding: 0.25rem 0.7rem;
  border-radius: 0.375rem;
}

.target-page .rv-btn-outline {
  display: inline-flex;
  align-items: center;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  padding: 0.3rem 0.7rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: #475569;
}

.target-page .rv-btn-ghost {
  border: 1px solid #e2e8f0;
  border-radius: 0.375rem;
  background: #fff;
  color: #475569;
  font-size: 0.72rem;
  padding: 0.15rem 0.5rem;
  margin-right: 0.3rem;
}

.target-page .rv-row-check {
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.target-page .rv-sub-table th {
  font-size: 0.7rem;
  color: #94a3b8;
  font-weight: 600;
}

.target-page .rv-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 1050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(15 23 42 / 45%);
}

.target-page .rv-modal-card {
  width: min(440px, 92vw);
  background: #fff;
  border-radius: 0.75rem;
  box-shadow: 0 20px 40px rgb(15 23 42 / 20%);
}

.target-page .rv-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1rem;
  border-bottom: 1px solid #eef2f7;
}

.target-page .rv-modal-body {
  padding: 1rem;
}

.target-page .rv-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
  border-top: 1px solid #eef2f7;
}
</style>
