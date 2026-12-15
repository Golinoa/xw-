<script setup lang="ts">
import type { Guide, GuideExpense, GuideExpenseKind } from '@erp/contracts';

import type { ExpenseFormErrors, ExpenseFormValues } from './fund-record-display';

import { reactive, ref, watch } from 'vue';

import { Alert, Input, Modal, Select, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatMoney } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  EMPTY_EXPENSE_FORM,
  EXPENSE_KIND_LABEL_KEYS,
  toCreateExpenseBody,
  todayExpenseDate,
  validateExpenseForm,
} from './fund-record-display';

/**
 * 新建报账单据。
 *
 * 报账是「挂到某个导游身上的一笔钱」：导游必选（路径参数），金额与发生日期必填，
 * 关联订单可选 —— 有单就挂上去，方便从订单反查这笔钱，没有就是纯垫付。
 */

const props = defineProps<{ guides: Guide[]; open: boolean }>();
const emit = defineEmits<{
  saved: [expense: GuideExpense];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();

const form = reactive<ExpenseFormValues>({ ...EMPTY_EXPENSE_FORM });
const guideId = ref('');
const errors = reactive<ExpenseFormErrors>({});
const guideError = ref('');
const submitError = ref('');
const saving = ref(false);

const kindOptions = (['advance', 'reimburse'] as GuideExpenseKind[]).map((kind) => ({
  label: $t(EXPENSE_KIND_LABEL_KEYS[kind]),
  value: kind,
}));

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    Object.assign(form, EMPTY_EXPENSE_FORM);
    form.occurredOn = todayExpenseDate();
    guideId.value = '';
    errors.amount = undefined;
    errors.occurredOn = undefined;
    guideError.value = '';
    submitError.value = '';
    saving.value = false;
  },
);

const activeGuides = () => props.guides.filter((guide) => guide.status === 'active');

function inputText(event: Event): string {
  const target = event.target;
  return target instanceof HTMLInputElement ? target.value : '';
}

function onOccurredOnChange(event: Event) {
  form.occurredOn = inputText(event);
}

async function save() {
  submitError.value = '';
  guideError.value = '';
  const checked = validateExpenseForm(form);
  errors.amount = checked.amount;
  errors.occurredOn = checked.occurredOn;
  if (!guideId.value) {
    guideError.value = $t('business-resources.guideFundRecords.guideRequired');
  }
  if (errors.amount ?? errors.occurredOn ?? guideError.value) return;

  saving.value = true;
  try {
    const result = await authStore.api.call('createGuideExpense', {
      body: toCreateExpenseBody(form),
      params: { guideId: guideId.value },
    });
    emit('saved', result.expense);
    emit('update:open', false);
  } catch (error_) {
    submitError.value =
      error_ instanceof ApiClientError && error_.message
        ? error_.message
        : $t('business-resources.guideFundRecords.saveFailed');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    :confirm-loading="saving"
    :open="open"
    :title="$t('business-resources.guideFundRecords.createTitle')"
    @ok="save"
    @update:open="emit('update:open', $event)"
  >
    <div class="d-grid gap-2">
      <Alert v-if="submitError" type="error" :message="submitError" />
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.formGuide') }}
        </label>
        <Select
          v-model:value="guideId"
          class="w-100"
          :options="activeGuides().map((guide) => ({ label: guide.name, value: guide.id }))"
          :placeholder="$t('business-resources.guideFundRecords.guidePlaceholder')"
        />
        <p v-if="guideError" class="text-danger small mb-0">{{ guideError }}</p>
      </div>
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.formKind') }}
        </label>
        <Select v-model:value="form.kind" class="w-100" :options="kindOptions" />
      </div>
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.formAmount') }}
        </label>
        <Input v-model:value="form.amount" inputmode="decimal" />
        <p v-if="errors.amount" class="text-danger small mb-0">{{ $t(errors.amount) }}</p>
      </div>
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.formOccurredOn') }}
        </label>
        <input
          class="form-control"
          type="date"
          :value="form.occurredOn"
          @change="onOccurredOnChange"
        />
        <p v-if="errors.occurredOn" class="text-danger small mb-0">{{ $t(errors.occurredOn) }}</p>
      </div>
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.formOrderId') }}
        </label>
        <Input v-model:value="form.orderId" allow-clear />
      </div>
      <div>
        <label class="form-label small mb-1">
          {{ $t('business-resources.guideFundRecords.formRemark') }}
        </label>
        <Textarea v-model:value="form.remark" :maxlength="500" :rows="2" />
      </div>
      <p v-if="form.amount" class="text-muted small mb-0">
        {{ formatMoney(Number(form.amount)) }}
      </p>
    </div>
  </Modal>
</template>
