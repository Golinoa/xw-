<script setup lang="ts">
import type { GuideExpense } from '@erp/contracts';

import { ref, watch } from 'vue';

import { Alert, Modal, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import { DECIDE_REASON_MAX, toDecideBody } from './fund-record-display';

/**
 * 报账审批：通过或驳回。
 *
 * 通过是一步；驳回要写原因（可选，但留空就没人知道为什么），
 * 所以两种决定共用一个弹窗，只切标题与原因框的必填感。服务端只接受 pending 的单据，
 * 已经决过的单据会以 guide_expense_state_conflict 拒绝 —— 那说明列表过期，刷新即可。
 */

const props = defineProps<{
  decision: 'approve' | 'reject';
  expense: GuideExpense | null;
  open: boolean;
}>();
const emit = defineEmits<{
  decided: [expense: GuideExpense];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();

const reason = ref('');
const submitError = ref('');
const saving = ref(false);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    reason.value = '';
    submitError.value = '';
    saving.value = false;
  },
);

async function save() {
  const expense = props.expense;
  if (!expense) return;
  submitError.value = '';
  saving.value = true;
  try {
    const result = await authStore.api.call('decideGuideExpense', {
      body: toDecideBody(props.decision, reason.value),
      params: { expenseId: expense.id },
    });
    emit('decided', result.expense);
    emit('update:open', false);
  } catch (error_) {
    submitError.value =
      error_ instanceof ApiClientError && error_.message
        ? error_.message
        : $t('business-resources.guideFundRecords.decideFailed');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    :confirm-loading="saving"
    :ok-text="
      decision === 'approve'
        ? $t('business-resources.guideFundRecords.approve')
        : $t('business-resources.guideFundRecords.reject')
    "
    :open="open"
    :title="
      $t('business-resources.guideFundRecords.decideTitle', {
        amount: expense ? formatMoney(expense.amount) : '',
        guide: expense?.guideName ?? '',
      })
    "
    @ok="save"
    @update:open="emit('update:open', $event)"
  >
    <div class="d-grid gap-2">
      <Alert v-if="submitError" type="error" :message="submitError" />
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.rejectReason') }}
        </label>
        <Textarea v-model:value="reason" :maxlength="DECIDE_REASON_MAX" :rows="3" />
      </div>
    </div>
  </Modal>
</template>
