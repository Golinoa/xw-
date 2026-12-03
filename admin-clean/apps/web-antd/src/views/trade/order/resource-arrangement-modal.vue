<script lang="ts" setup>
import type { OrderDetail, OrderPayable, ResourceArrangement } from '@erp/contracts';

import { ref, watch } from 'vue';

import { Alert, Form, FormItem, Modal, Select, Textarea } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

const props = defineProps<{
  open: boolean;
  order: null | OrderDetail;
  payable: null | OrderPayable;
}>();

const emit = defineEmits<{
  changed: [order: OrderDetail];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const saving = ref(false);
const error = ref('');
const type = ref<ResourceArrangement['type']>('other');
const status = ref<ResourceArrangement['status']>('pending');
const contactNote = ref('');

watch(
  () => props.open,
  (open) => {
    if (!open || !props.payable) return;
    const existing = props.payable.arrangement;
    type.value = existing?.type ?? 'other';
    status.value = existing?.status ?? 'pending';
    contactNote.value = existing?.contactNote ?? '';
    error.value = '';
  }
);

async function save() {
  if (!props.order || !props.payable) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await authStore.api.call('upsertResourceArrangement', {
      params: { orderId: props.order.id },
      body: {
        payableId: props.payable.id,
        type: type.value,
        status: status.value,
        contactNote: contactNote.value || null,
      },
    });
    emit('changed', result.order);
    emit('update:open', false);
  } catch (error_) {
    error.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.arrangeFailed');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    :open="open"
    :title="$t('shell.orders.arrangeTitle')"
    :confirm-loading="saving"
    @update:open="emit('update:open', $event)"
    @ok="save"
  >
    <div class="space-y-3">
      <p class="text-sm text-muted-foreground">{{ payable?.supplierName }} · {{ payable?.name }}</p>
      <Form layout="vertical">
        <FormItem :label="$t('shell.orders.arrangeType')">
          <Select
            v-model:value="type"
            :options="[
              { label: $t('shell.orders.arrangeDriver'), value: 'driver' },
              { label: $t('shell.orders.arrangeTicket'), value: 'ticket' },
              { label: $t('shell.orders.arrangeHotel'), value: 'hotel' },
              { label: $t('shell.orders.arrangeOther'), value: 'other' },
            ]"
          />
        </FormItem>
        <FormItem :label="$t('shell.orders.arrangeStatus')">
          <Select
            v-model:value="status"
            :options="[
              { label: $t('shell.orders.arrangePending'), value: 'pending' },
              { label: $t('shell.orders.arrangeContacting'), value: 'contacting' },
              { label: $t('shell.orders.arrangeArranged'), value: 'arranged' },
              { label: $t('shell.orders.arrangeCancelled'), value: 'cancelled' },
            ]"
          />
        </FormItem>
        <FormItem :label="$t('shell.orders.arrangeNote')">
          <Textarea v-model:value="contactNote" :rows="3" :maxlength="1000" />
        </FormItem>
      </Form>
      <Alert v-if="error" type="error" :message="error" />
    </div>
  </Modal>
</template>
