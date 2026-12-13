<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';

import {
  type AccountBalance,
  authorizationForRole,
  PERMISSIONS,
} from '@erp/contracts';
import { Input, InputNumber, message, Modal } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  ACCOUNT_NUMBER_PLACEHOLDER,
  type AccountCatalogRow,
  mergeAccountCatalog,
  planOpeningSave,
  sumCatalogRows,
} from './account-catalog';

defineOptions({ name: 'FinanceBalances' });

/**
 * 余额页对齐目标站：固定 17 个付款方式账户的目录，没有流水的账户也占一行。
 * 页面上没有「新增账户」按钮（目标站也没有）：账户由目录决定，
 * 「设置」只改期初余额——没有账户就建，有账户就只调差额。
 */
const authStore = useAuthStore();

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() =>
  permissions.value.includes(PERMISSIONS.FINANCE_WRITE),
);
/** 新建账户要 settings.manage、调账要 finance.approve，两个都没有就不给「设置」。 */
const canSet = computed(
  () =>
    permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE) ||
    permissions.value.includes(PERMISSIONS.FINANCE_APPROVE),
);

const balances = ref<AccountBalance[]>([]);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');

const rows = computed<AccountCatalogRow[]>(() =>
  mergeAccountCatalog(balances.value),
);
const totals = computed(() => sumCatalogRows(rows.value));

const columns = computed(() => [
  { key: 'accountName', title: $t('finance-pages.balances.colAccountName') },
  {
    key: 'accountNumber',
    title: $t('finance-pages.balances.colAccountNumber'),
  },
  { key: 'type', title: $t('finance-pages.balances.colType') },
  {
    align: 'right' as const,
    key: 'opening',
    title: $t('finance-pages.balances.colOpening'),
  },
  {
    align: 'right' as const,
    key: 'confirmedIn',
    title: $t('finance-pages.balances.colConfirmedIn'),
  },
  {
    align: 'right' as const,
    key: 'confirmedOut',
    title: $t('finance-pages.balances.colConfirmedOut'),
  },
  {
    align: 'right' as const,
    key: 'balance',
    title: $t('finance-pages.balances.colBalance'),
  },
  { key: 'action', title: $t('finance-pages.balances.colAction'), width: 96 },
]);

async function load(): Promise<void> {
  if (!canRead.value) {
    balances.value = [];
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  try {
    const result = await authStore.api.call('listAccountBalances');
    balances.value = result.items;
    viewState.value = 'ready';
  } catch (error_) {
    balances.value = [];
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.balances.loadFailed');
  }
}

/* ---------------- 设置账户信息 ---------------- */
const settingsOpen = ref(false);
const settingsRow = ref<AccountCatalogRow | null>(null);
const settingsOpening = ref<number | undefined>(0);
const settingsAccountNumber = ref(ACCOUNT_NUMBER_PLACEHOLDER);
const settingsError = ref('');
const saving = ref(false);

function openSettings(row: AccountCatalogRow): void {
  settingsRow.value = row;
  settingsOpening.value = row.openingBalance;
  settingsAccountNumber.value = ACCOUNT_NUMBER_PLACEHOLDER;
  settingsError.value = '';
  settingsOpen.value = true;
}

async function submitSettings(): Promise<void> {
  const row = settingsRow.value;
  if (!row || saving.value) return;
  const plan = planOpeningSave(
    { openingBalance: settingsOpening.value, row },
    $t('finance-pages.balances.openingAdjustReason'),
  );
  if (plan.action === 'none') {
    if (
      typeof settingsOpening.value !== 'number' ||
      settingsOpening.value < 0
    ) {
      settingsError.value = $t('finance-pages.balances.openingInvalid');
      return;
    }
    settingsOpen.value = false;
    return;
  }
  saving.value = true;
  settingsError.value = '';
  try {
    await (plan.action === 'create'
      ? authStore.api.call('createFundAccount', {
          body: {
            method: plan.method,
            name: plan.name,
            openingBalance: plan.openingBalance,
          },
        })
      : authStore.api.call('adjustAccountBalance', {
          body: {
            accountId: plan.accountId,
            amount: plan.amount,
            reason: plan.reason,
          },
        }));
    message.success($t('finance-pages.balances.saved'));
    settingsOpen.value = false;
    await load();
  } catch (error_) {
    settingsError.value =
      error_ instanceof ApiClientError
        ? error_.message
        : $t('finance-pages.balances.saveFailed');
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="target-page balances-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-wallet2"></i></span>
      <div>
        <h5>{{ $t('finance-pages.menu.accountBalances') }}</h5>
        <p>{{ $t('finance-pages.balances.description') }}</p>
      </div>
    </div>

    <div
      v-if="!canRead || viewState === 'forbidden'"
      class="alert alert-warning"
      role="alert"
    >
      {{ $t('finance-pages.balances.forbidden') }}
    </div>

    <template v-else>
      <div class="row g-3 mb-3">
        <div class="col-12 col-md-4">
          <div class="card oms-card h-100">
            <div class="card-body">
              <div class="tx-xs c-muted">
                {{ $t('finance-pages.balances.kpiTotalBalance') }}
              </div>
              <div class="fs-4 fw-semibold" data-testid="balances-kpi-total">
                {{ formatMoney(totals.balanceTotal) }}
              </div>
            </div>
          </div>
        </div>
        <div class="col-12 col-md-4">
          <div class="card oms-card h-100">
            <div class="card-body">
              <div class="tx-xs c-muted">
                {{ $t('finance-pages.balances.kpiTotalIn') }}
              </div>
              <div
                class="fs-4 fw-semibold c-green"
                data-testid="balances-kpi-in"
              >
                {{ formatMoney(totals.confirmedInTotal) }}
              </div>
            </div>
          </div>
        </div>
        <div class="col-12 col-md-4">
          <div class="card oms-card h-100">
            <div class="card-body">
              <div class="tx-xs c-muted">
                {{ $t('finance-pages.balances.kpiTotalOut') }}
              </div>
              <div
                class="fs-4 fw-semibold c-red"
                data-testid="balances-kpi-out"
              >
                {{ formatMoney(totals.confirmedOutTotal) }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="card oms-card">
        <div class="card-body">
          <div
            v-if="viewState === 'error'"
            class="alert alert-danger d-flex justify-content-between align-items-center"
            role="alert"
          >
            <span>{{
              errorText || $t('finance-pages.balances.loadFailed')
            }}</span>
            <button
              type="button"
              class="btn btn-sm btn-outline-secondary"
              @click="load"
            >
              {{ $t('finance-pages.common.retry') }}
            </button>
          </div>

          <div class="oms-table-scroll">
            <table class="table table-hover oms-data-table">
              <thead>
                <tr>
                  <th v-for="column in columns" :key="column.key">
                    {{ column.title }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="viewState === 'loading'">
                  <td
                    :colspan="columns.length"
                    class="text-center text-muted py-4"
                  >
                    {{ $t('finance-pages.balances.loading') }}
                  </td>
                </tr>
                <tr
                  v-for="row in rows"
                  :key="row.key"
                  data-testid="balances-row"
                >
                  <td>{{ row.name }}</td>
                  <td class="c-muted">{{ ACCOUNT_NUMBER_PLACEHOLDER }}</td>
                  <td>
                    <span class="badge bg-light text-dark border">
                      {{ $t('finance-pages.balances.colTypeGeneral') }}
                    </span>
                  </td>
                  <td class="text-end">
                    {{ formatMoney(row.openingBalance) }}
                  </td>
                  <td class="text-end c-green">
                    {{ formatMoney(row.confirmedIn) }}
                  </td>
                  <td class="text-end c-red">
                    {{ formatMoney(row.confirmedOut) }}
                  </td>
                  <td class="text-end fw-semibold">
                    {{ formatMoney(row.balance) }}
                  </td>
                  <td>
                    <button
                      v-if="canSet"
                      type="button"
                      class="btn btn-sm btn-link p-0"
                      data-testid="balances-set"
                      @click="openSettings(row)"
                    >
                      {{ $t('finance-pages.balances.adjust') }}
                    </button>
                    <span v-else class="text-muted small">{{
                      $t('finance-pages.common.none')
                    }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <p class="text-muted small mt-3 mb-0">
            {{ $t('finance-pages.balances.formulaNote') }}
          </p>
        </div>
      </div>
    </template>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :confirm-loading="saving"
      :mask-closable="!saving"
      :ok-text="$t('finance-pages.balances.save')"
      :open="settingsOpen"
      :title="$t('finance-pages.balances.settingsTitle')"
      destroy-on-close
      @cancel="settingsOpen = false"
      @ok="submitSettings"
    >
      <div class="mb-3">
        <label class="form-label" for="bal-account-number">
          {{ $t('finance-pages.balances.colAccountNumber') }}
        </label>
        <Input
          id="bal-account-number"
          v-model:value="settingsAccountNumber"
          :disabled="true"
          :placeholder="$t('finance-pages.balances.accountNumberPlaceholder')"
          data-testid="balances-account-number"
        />
        <p class="tx-xs c-muted mt-1 mb-0">
          {{ $t('finance-pages.balances.accountNumberGap') }}
        </p>
      </div>
      <div class="mb-1">
        <label class="form-label" for="bal-opening">
          {{ $t('finance-pages.balances.colOpening') }}
        </label>
        <InputNumber
          id="bal-opening"
          v-model:value="settingsOpening"
          class="w-full"
          :min="0"
          :precision="2"
          :step="100"
          data-testid="balances-opening"
        />
      </div>
      <div v-if="settingsError" class="alert alert-danger mt-2" role="alert">
        {{ settingsError }}
      </div>
    </Modal>
  </div>
</template>
