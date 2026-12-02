<script lang="ts" setup>
import type { OrderDetail } from '@erp/contracts';

import { computed, ref, watch } from 'vue';

import { Alert, Form, FormItem, Modal, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

const props = defineProps<{
  open: boolean;
  order: null | OrderDetail;
}>();

const emit = defineEmits<{
  changed: [order: OrderDetail];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const saving = ref(false);
const error = ref('');
const salesOwnerId = ref<string | undefined>(undefined);
const departureOwnerId = ref<string | undefined>(undefined);

const members = ref<Array<{ displayName?: string; role: string; status: string; userId: string }>>(
  []
);

const salesOptions = computed(() =>
  members.value
    .filter(
      (member) => member.status === 'active' && ['admin', 'operator', 'sales'].includes(member.role)
    )
    .map((member) => ({
      label: member.displayName ?? member.userId.slice(0, 8),
      value: member.userId,
    }))
);
const departureOptions = computed(() =>
  members.value
    .filter(
      (member) =>
        member.status === 'active' && ['admin', 'departure', 'operator'].includes(member.role)
    )
    .map((member) => ({
      label: member.displayName ?? member.userId.slice(0, 8),
      value: member.userId,
    }))
);

watch(
  () => props.open,
  async (open) => {
    if (!open || !props.order) return;
    error.value = '';
    salesOwnerId.value = props.order.salesOwnerId;
    departureOwnerId.value = props.order.departureOwnerId;
    const organizationId = authStore.currentOrganization?.organizationId;
    if (!organizationId) return;
    try {
      const result = await authStore.api.call('listMembers', {
        params: { id: organizationId },
      });
      members.value = result.members;
    } catch {
      members.value = [];
    }
  }
);

async function save() {
  if (!props.order) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await authStore.api.call('assignOrderOwners', {
      params: { orderId: props.order.id },
      body: {
        salesOwnerId: salesOwnerId.value ?? null,
        departureOwnerId: departureOwnerId.value ?? null,
        version: props.order.version,
      },
    });
    emit('changed', result.order);
    emit('update:open', false);
  } catch (error_) {
    error.value =
      error_ instanceof ApiClientError ? error_.message : $t('shell.orders.assignFailed');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    :open="open"
    :title="$t('shell.orders.assignTitle')"
    :confirm-loading="saving"
    @update:open="emit('update:open', $event)"
    @ok="save"
  >
    <div class="space-y-3">
      <p class="text-sm text-muted-foreground">{{ $t('shell.orders.assignHint') }}</p>
      <Form layout="vertical">
        <FormItem :label="$t('shell.orders.salesOwner')">
          <Select
            v-model:value="salesOwnerId"
            allow-clear
            :options="salesOptions"
            :placeholder="$t('shell.orders.salesOwnerPlaceholder')"
          />
        </FormItem>
        <FormItem :label="$t('shell.orders.departureOwner')">
          <Select
            v-model:value="departureOwnerId"
            allow-clear
            :options="departureOptions"
            :placeholder="$t('shell.orders.departureOwnerPlaceholder')"
          />
        </FormItem>
      </Form>
      <Alert v-if="error" type="error" :message="error" />
    </div>
  </Modal>
</template>
