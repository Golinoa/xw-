<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';

import {
  type AccountBalance,
  authorizationForRole,
  type FundMethod,
  PERMISSIONS,
} from '@erp/contracts';
import { Form, FormItem, Input, InputNumber, message, Modal, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  type AdjustConfirmModel,
  BALANCE_METHOD_LABEL_KEYS,
  type BalanceTableRow,
  buildAdjustConfirm,
  checkAdjust,
  checkCreateAccount,
  FUND_METHODS_ORDER,
  sumAccountBalances,
  toBalanceTableRow,
  toCreateAccountPayload,
} from './balance-display';

defineOptions({ name: 'FinanceBalances' });

/** 表格槽位给的 record 是宽类型，只在模板边界收窄一次，业务函数不收 any。 */
function asBalanceRow(record: unknown): AccountBalance {
  return record as AccountBalance;
}

/**
 * 余额页只展示服务端算好的四个金额列：期初 / 已确认收款 / 已付款 / 期末。
 * 调整余额必须先写原因、再过一层确认弹窗——它改的是资金口径，
 * 一次误点就会让账实不符，而历史流水只追加、不涂改。
 */
const authStore = useAuthStore();

const permissions = computed(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_WRITE));
const canManage = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));
const canAdjust = computed(() => permissions.value.includes(PERMISSIONS.FINANCE_APPROVE));

const rows = ref<BalanceTableRow[]>([]);
const viewState = ref<'error' | 'forbidden' | 'loading' | 'ready'>('loading');
const errorText = ref('');
const totals = computed(() => sumAccountBalances(rows.value));

const methodOptions = computed(() =>
  FUND_METHODS_ORDER.map((method) => ({
    label: $t(BALANCE_METHOD_LABEL_KEYS[method]),
    value: method,
  })),
);

const columns = computed(() => [
  { dataIndex: 'accountName', key: 'accountName', title: $t('finance-pages.balances.colAccount') },
  { dataIndex: 'method', key: 'method', title: $t('finance-pages.balances.colMethod'), width: 110 },
  {
    align: 'right' as const,
    dataIndex: 'openingBalance',
    key: 'openingBalance',
    title: $t('finance-pages.balances.colOpening'),
    width: 130,
  },
  {
    align: 'right' as const,
    dataIndex: 'confirmedIn',
    key: 'confirmedIn',
    title: $t('finance-pages.balances.colConfirmedIn'),
    width: 130,
  },
  {
    align: 'right' as const,
    dataIndex: 'confirmedOut',
    key: 'confirmedOut',
    title: $t('finance-pages.balances.colConfirmedOut'),
    width: 130,
  },
  {
    align: 'right' as const,
    dataIndex: 'adjustments',
    key: 'adjustments',
    title: $t('finance-pages.balances.colAdjustments'),
    width: 120,
  },
  {
    align: 'right' as const,
    dataIndex: 'balance',
    key: 'balance',
    title: $t('finance-pages.balances.colBalance'),
    width: 140,
  },
  { dataIndex: 'action', key: 'action', title: $t('finance-pages.balances.colAction'), width: 90 },
]);

async function load(): Promise<void> {
  if (!canRead.value) {
    rows.value = [];
    viewState.value = 'forbidden';
    return;
  }
  viewState.value = 'loading';
  errorText.value = '';
  try {
    const result = await authStore.api.call('listAccountBalances');
    rows.value = result.items.map((item: AccountBalance) => toBalanceTableRow(item));
    viewState.value = 'ready';
  } catch (error_) {
    rows.value = [];
    viewState.value = 'error';
    errorText.value =
      error_ instanceof ApiClientError ? error_.message : $t('finance-pages.balances.loadFailed');
  }
}

/* ---------------- 新建账户 ---------------- */
const createOpen = ref(false);
const creating = ref(false);
const createError = ref('');
const createForm = ref<{
  method: FundMethod;
  name: string;
  openingBalance: number | undefined;
  remark: string;
}>({ method: 'bank', name: '', openingBalance: 0, remark: '' });

function openCreate(): void {
  createForm.value = { method: 'bank', name: '', openingBalance: 0, remark: '' };
  createError.value = '';
  createOpen.value = true;
}

async function submitCreate(): Promise<void> {
  if (creating.value) return;
  const problem = checkCreateAccount(createForm.value);
  if (problem === 'name-required') {
    createError.value = $t('finance-pages.balances.nameRequired');
    return;
  }
  if (problem === 'opening-invalid') {
    createError.value = $t('finance-pages.balances.openingInvalid');
    return;
  }
  if (problem !== 'none') {
    createError.value = $t('finance-pages.balances.createFailed');
    return;
  }
  creating.value = true;
  createError.value = '';
  try {
    await authStore.api.call('createFundAccount', {
      body: toCreateAccountPayload({
        method: createForm.value.method,
        name: createForm.value.name,
        openingBalance: createForm.value.openingBalance ?? 0,
        remark: createForm.value.remark,
      }),
    });
    message.success($t('finance-pages.balances.created'));
    createOpen.value = false;
    await load();
  } catch (error_) {
    createError.value =
      error_ instanceof ApiClientError ? error_.message : $t('finance-pages.balances.createFailed');
  } finally {
    creating.value = false;
  }
}

/* ---------------- 调整余额：填表 → 确认 → 提交 ---------------- */
const adjustTarget = ref<AccountBalance | null>(null);
const adjustOpen = ref(false);
const adjustForm = ref<{ amount: number | undefined; reason: string }>({
  amount: undefined,
  reason: '',
});
const adjustError = ref('');
const confirmModel = ref<AdjustConfirmModel | null>(null);
const adjustConfirmOpen = ref(false);
const adjusting = ref(false);

function openAdjust(row: AccountBalance): void {
  adjustTarget.value = row;
  adjustForm.value = { amount: undefined, reason: '' };
  adjustError.value = '';
  adjustOpen.value = true;
}

/** 第一层：本地校验通过才弹确认框，不让用户先确认再被打回。 */
function askAdjustConfirm(): void {
  const target = adjustTarget.value;
  if (!target) return;
  const check = checkAdjust({
    accountId: target.accountId,
    amount: adjustForm.value.amount,
    reason: adjustForm.value.reason,
  });
  if (check.problem === 'amount-invalid' || check.problem === 'amount-zero') {
    adjustError.value = $t('finance-pages.balances.adjustZero');
    return;
  }
  if (check.problem === 'reason-required') {
    adjustError.value = $t('finance-pages.balances.adjustReasonRequired');
    return;
  }
  if (check.problem !== 'none') {
    adjustError.value = $t('finance-pages.balances.adjustFailed');
    return;
  }
  adjustError.value = '';
  confirmModel.value = buildAdjustConfirm({
    accountId: target.accountId,
    accountName: target.accountName,
    amount: check.amount,
    reason: adjustForm.value.reason,
  });
  adjustConfirmOpen.value = true;
}

async function submitAdjust(): Promise<void> {
  const model = confirmModel.value;
  if (!model || adjusting.value) return;
  adjusting.value = true;
  adjustError.value = '';
  try {
    await authStore.api.call('adjustAccountBalance', {
      body: { accountId: model.accountId, amount: model.amount, reason: model.reason },
    });
    message.success($t('finance-pages.balances.adjusted'));
    adjustConfirmOpen.value = false;
    adjustOpen.value = false;
    adjustTarget.value = null;
    confirmModel.value = null;
    await load();
  } catch (error_) {
    adjustConfirmOpen.value = false;
    adjustError.value =
      error_ instanceof ApiClientError ? error_.message : $t('finance-pages.balances.adjustFailed');
  } finally {
    adjusting.value = false;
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

    <div v-if="!canRead || viewState === 'forbidden'" class="alert alert-warning" role="alert">
      {{ $t('finance-pages.balances.forbidden') }}
    </div>

    <div v-else class="card oms-card">
      <div class="card-body">
        <div
          v-if="viewState === 'error'"
          class="alert alert-danger d-flex justify-content-between align-items-center"
          role="alert"
        >
          <span>{{ errorText || $t('finance-pages.balances.loadFailed') }}</span>
          <button type="button" class="btn btn-sm btn-outline-secondary" @click="load">
            {{ $t('finance-pages.common.retry') }}
          </button>
        </div>
        <p class="text-muted small mb-3">{{ $t('finance-pages.balances.formulaNote') }}</p>

        <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
          <span class="text-muted small">{{
            $t('finance-pages.balances.count', { total: totals.count })
          }}</span>
          <button
            v-if="canManage"
            type="button"
            class="btn btn-primary btn-sm ms-auto"
            @click="openCreate"
          >
            {{ $t('finance-pages.balances.create') }}
          </button>
        </div>

        <div class="oms-table-scroll">
          <table class="table table-hover oms-data-table">
            <thead>
              <tr>
                <th v-for="column in columns" :key="column.key">{{ column.title }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.accountId">
                <td>{{ row.accountName }}</td>
                <td>
                  <span class="badge bg-light text-dark border">{{ $t(row.methodLabelKey) }}</span>
                </td>
                <td class="text-end">{{ formatMoney(row.openingBalance) }}</td>
                <td class="text-end">{{ formatMoney(row.confirmedIn) }}</td>
                <td class="text-end">{{ formatMoney(row.confirmedOut) }}</td>
                <td class="text-end" :class="{ 'text-muted': !row.hasAdjustment }">
                  {{ formatMoney(row.adjustments) }}
                </td>
                <td class="text-end fw-semibold">{{ formatMoney(row.balance) }}</td>
                <td>
                  <button
                    v-if="canAdjust"
                    type="button"
                    class="btn btn-sm btn-link p-0"
                    @click="openAdjust(asBalanceRow(row))"
                  >
                    {{ $t('finance-pages.balances.adjust') }}
                  </button>
                  <span v-else class="text-muted small">{{ $t('finance-pages.common.none') }}</span>
                </td>
              </tr>
              <tr v-if="rows.length === 0">
                <td :colspan="columns.length" class="text-center text-muted py-4">
                  <p class="mb-1">{{ $t('finance-pages.balances.empty') }}</p>
                  <p class="small mb-2">{{ $t('finance-pages.balances.emptyActionHint') }}</p>
                  <button
                    v-if="canManage"
                    type="button"
                    class="btn btn-primary btn-sm"
                    @click="openCreate"
                  >
                    {{ $t('finance-pages.balances.create') }}
                  </button>
                </td>
              </tr>
            </tbody>
            <tfoot v-if="totals.count > 0">
              <tr>
                <td colspan="2" class="fw-semibold">
                  {{ $t('finance-pages.balances.totalRow', { count: totals.count }) }}
                </td>
                <td class="text-end">{{ formatMoney(totals.openingTotal) }}</td>
                <td class="text-end">{{ formatMoney(totals.confirmedInTotal) }}</td>
                <td class="text-end">{{ formatMoney(totals.confirmedOutTotal) }}</td>
                <td class="text-end">{{ formatMoney(totals.adjustmentTotal) }}</td>
                <td class="text-end fw-semibold">{{ formatMoney(totals.balanceTotal) }}</td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p class="text-muted small mt-3 mb-0">
          {{ $t('finance-pages.balances.serverComputedHint') }}
        </p>
      </div>
    </div>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :confirm-loading="creating"
      :mask-closable="!creating"
      :ok-text="$t('finance-pages.balances.createOk')"
      :open="createOpen"
      :title="$t('finance-pages.balances.createTitle')"
      destroy-on-close
      @cancel="createOpen = false"
      @ok="submitCreate"
    >
      <Form layout="vertical">
        <FormItem html-for="bal-name" :label="$t('finance-pages.balances.accountName')" required>
          <Input id="bal-name" v-model:value="createForm.name" :maxlength="60" />
        </FormItem>
        <FormItem html-for="bal-method" :label="$t('finance-pages.balances.method')" required>
          <Select id="bal-method" v-model:value="createForm.method" :options="methodOptions" />
        </FormItem>
        <FormItem
          html-for="bal-opening"
          :label="$t('finance-pages.balances.openingBalance')"
          required
        >
          <InputNumber
            id="bal-opening"
            v-model:value="createForm.openingBalance"
            class="w-full"
            :min="0"
            :precision="2"
            :step="100"
          />
        </FormItem>
        <FormItem html-for="bal-remark" :label="$t('finance-pages.balances.remark')">
          <Input id="bal-remark" v-model:value="createForm.remark" :maxlength="200" />
        </FormItem>
      </Form>
      <div v-if="createError" class="alert alert-danger mt-2" role="alert">{{ createError }}</div>
    </Modal>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :mask-closable="!adjusting"
      :ok-text="$t('finance-pages.balances.adjustOk')"
      :open="adjustOpen"
      :title="$t('finance-pages.balances.adjustTitle', { name: adjustTarget?.accountName ?? '' })"
      destroy-on-close
      @cancel="adjustOpen = false"
      @ok="askAdjustConfirm"
    >
      <div v-if="adjustTarget" class="alert alert-info mb-3">
        <div class="fw-semibold">{{ formatMoney(adjustTarget.balance) }}</div>
        <div class="small">{{ $t('finance-pages.balances.formulaNote') }}</div>
      </div>
      <Form layout="vertical">
        <FormItem html-for="adj-amount" :label="$t('finance-pages.balances.adjustAmount')" required>
          <InputNumber
            id="adj-amount"
            v-model:value="adjustForm.amount"
            class="w-full"
            :precision="2"
            :step="100"
          />
        </FormItem>
        <FormItem html-for="adj-reason" :label="$t('finance-pages.balances.adjustReason')" required>
          <Input
            id="adj-reason"
            v-model:value="adjustForm.reason"
            :maxlength="200"
            :placeholder="$t('finance-pages.balances.adjustReasonPlaceholder')"
          />
        </FormItem>
      </Form>
      <div v-if="adjustError" class="alert alert-danger mt-2" role="alert">{{ adjustError }}</div>
    </Modal>

    <Modal
      :cancel-text="$t('finance-pages.common.cancel')"
      :confirm-loading="adjusting"
      :mask-closable="!adjusting"
      :ok-text="$t('finance-pages.common.confirm')"
      :open="adjustConfirmOpen"
      :title="$t('finance-pages.balances.adjustConfirmTitle')"
      @cancel="adjustConfirmOpen = false"
      @ok="submitAdjust"
    >
      <p v-if="confirmModel" class="small mb-0">
        {{
          $t('finance-pages.balances.adjustConfirmContent', {
            amount: formatMoney(confirmModel.amount),
            name: confirmModel.accountName,
            reason: confirmModel.reason,
          })
        }}
      </p>
    </Modal>
  </div>
</template>
