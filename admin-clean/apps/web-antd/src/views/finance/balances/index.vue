<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';

import { Page } from '@vben/common-ui';

import {
  type AccountBalance,
  authorizationForRole,
  type FundMethod,
  PERMISSIONS,
} from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  Form,
  FormItem,
  Input,
  InputNumber,
  message,
  Modal,
  Select,
  Table,
  TableSummaryCell,
  TableSummaryRow,
  Tag,
} from 'ant-design-vue';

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
const adjustForm = ref<{ amount: number | undefined; reason: string }>({ amount: undefined, reason: '' });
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
  <Page
    :description="$t('finance-pages.balances.description')"
    :title="$t('finance-pages.menu.accountBalances')"
  >
    <Alert
      v-if="!canRead || viewState === 'forbidden'"
      :message="$t('finance-pages.balances.forbidden')"
      show-icon
      type="warning"
    />

    <Card v-else>
      <Alert
        v-if="viewState === 'error'"
        :message="errorText || $t('finance-pages.balances.loadFailed')"
        closable
        show-icon
        type="error"
        @close="load"
      >
        <template #action>
          <Button size="small" @click="load">{{ $t('finance-pages.common.retry') }}</Button>
        </template>
      </Alert>

      <p class="mb-3 text-sm text-muted-foreground">
        {{ $t('finance-pages.balances.formulaNote') }}
      </p>

      <div class="mb-4 flex flex-wrap items-center gap-3">
        <span class="text-sm text-muted-foreground">
          {{ $t('finance-pages.balances.count', { total: totals.count }) }}
        </span>
        <Button v-if="canManage" size="small" type="primary" @click="openCreate">
          {{ $t('finance-pages.balances.create') }}
        </Button>
      </div>

      <Table
        :columns="columns"
        :data-source="rows"
        :loading="viewState === 'loading'"
        :pagination="false"
        row-key="accountId"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'method'">
            <Tag>{{ $t(record.methodLabelKey) }}</Tag>
          </template>
          <template v-else-if="column.key === 'openingBalance'">
            {{ formatMoney(record.openingBalance) }}
          </template>
          <template v-else-if="column.key === 'confirmedIn'">
            {{ formatMoney(record.confirmedIn) }}
          </template>
          <template v-else-if="column.key === 'confirmedOut'">
            {{ formatMoney(record.confirmedOut) }}
          </template>
          <template v-else-if="column.key === 'adjustments'">
            <span :class="record.hasAdjustment ? '' : 'text-muted-foreground'">
              {{ formatMoney(record.adjustments) }}
            </span>
          </template>
          <template v-else-if="column.key === 'balance'">
            <span class="font-medium">{{ formatMoney(record.balance) }}</span>
          </template>
          <template v-else-if="column.key === 'action'">
            <Button v-if="canAdjust" size="small" type="link" @click="openAdjust(asBalanceRow(record))">
              {{ $t('finance-pages.balances.adjust') }}
            </Button>
            <span v-else class="text-xs text-muted-foreground">
              {{ $t('finance-pages.common.none') }}
            </span>
          </template>
        </template>

        <template #emptyText>
          <div class="py-6 text-center text-sm text-muted-foreground">
            <p>{{ $t('finance-pages.balances.empty') }}</p>
            <p class="mt-1 text-xs">{{ $t('finance-pages.balances.emptyActionHint') }}</p>
            <Button v-if="canManage" class="mt-3" size="small" type="primary" @click="openCreate">
              {{ $t('finance-pages.balances.create') }}
            </Button>
          </div>
        </template>

        <template #summary>
          <TableSummaryRow v-if="totals.count > 0">
            <TableSummaryCell :col-span="2">
              <span class="font-medium">
                {{ $t('finance-pages.balances.totalRow', { count: totals.count }) }}
              </span>
            </TableSummaryCell>
            <TableSummaryCell align="right">
              {{ formatMoney(totals.openingTotal) }}
            </TableSummaryCell>
            <TableSummaryCell align="right">
              {{ formatMoney(totals.confirmedInTotal) }}
            </TableSummaryCell>
            <TableSummaryCell align="right">
              {{ formatMoney(totals.confirmedOutTotal) }}
            </TableSummaryCell>
            <TableSummaryCell align="right">
              {{ formatMoney(totals.adjustmentTotal) }}
            </TableSummaryCell>
            <TableSummaryCell align="right">
              <span class="font-medium">{{ formatMoney(totals.balanceTotal) }}</span>
            </TableSummaryCell>
            <TableSummaryCell />
          </TableSummaryRow>
        </template>
      </Table>

      <p class="mt-3 text-xs text-muted-foreground">
        {{ $t('finance-pages.balances.serverComputedHint') }}
      </p>
    </Card>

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
        <FormItem html-for="bal-opening" :label="$t('finance-pages.balances.openingBalance')" required>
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
      <Alert v-if="createError" show-icon type="error" :message="createError" role="alert" />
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
      <Alert
        v-if="adjustTarget"
        class="mb-3"
        show-icon
        type="info"
        :message="formatMoney(adjustTarget.balance)"
        :description="$t('finance-pages.balances.formulaNote')"
      />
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
      <Alert v-if="adjustError" show-icon type="error" :message="adjustError" role="alert" />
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
      <p v-if="confirmModel" class="text-sm">
        {{
          $t('finance-pages.balances.adjustConfirmContent', {
            amount: formatMoney(confirmModel.amount),
            name: confirmModel.accountName,
            reason: confirmModel.reason,
          })
        }}
      </p>
    </Modal>
  </Page>
</template>
