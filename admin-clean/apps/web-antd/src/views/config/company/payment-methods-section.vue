<script lang="ts" setup>
import type { SettingsForm, SettingsPaymentMethod } from './settings-form';

import { computed } from 'vue';

import { Input, Select, SelectOption } from 'ant-design-vue';

import { $t } from '#/locales';

import {
  addPaymentMethod,
  BANK_OPTIONS,
  bankOf,
  enabledOf,
  type PaymentSide,
  removePaymentMethod,
  renamePaymentMethod,
  sideOf,
  splitPaymentMethods,
  togglePaymentMethod,
  withBank,
  withSide,
} from './payment-methods-admin';

/**
 * 收款方式 / 付款方式两栏：目标站用「通用」徽标表示同时用于收付款。
 * 银行图标、方向、启用状态落在契约的 customFields 扩展位上，保存走 updatePaymentMethods。
 */
defineOptions({ name: 'SettingsPaymentMethodsSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const lists = computed(() => splitPaymentMethods(form.value.paymentMethods));

function replace(next: SettingsPaymentMethod[]): void {
  form.value.paymentMethods = next;
}

function rename(key: string, event: Event): void {
  replace(renamePaymentMethod(form.value.paymentMethods, key, (event.target as HTMLInputElement).value));
}

function setBank(method: SettingsPaymentMethod, bank: string): void {
  replace(form.value.paymentMethods.map((item) => (item.key === method.key ? withBank(item, bank) : item)));
}

function setSide(method: SettingsPaymentMethod, side: PaymentSide): void {
  replace(form.value.paymentMethods.map((item) => (item.key === method.key ? withSide(item, side) : item)));
}

function toggle(method: SettingsPaymentMethod): void {
  replace(togglePaymentMethod(form.value.paymentMethods, method.key));
}

function remove(method: SettingsPaymentMethod): void {
  replace(removePaymentMethod(form.value.paymentMethods, method.key));
}

function add(side: PaymentSide): void {
  replace(addPaymentMethod(form.value.paymentMethods, '', side, ''));
}

const sideOptions: { labelKey: string; value: PaymentSide }[] = [
  { labelKey: 'settings-pages.paymentMethods.sideIn', value: 'in' },
  { labelKey: 'settings-pages.paymentMethods.sideOut', value: 'out' },
  { labelKey: 'settings-pages.paymentMethods.sideBoth', value: 'both' },
];
</script>

<template>
  <div data-testid="settings-section-payment-methods">
    <div v-for="group in (['in', 'out'] as const)" :key="group" class="card oms-card mb-3">
      <div class="card-header d-flex flex-wrap align-items-center gap-2">
        <span class="fw-medium">
          {{ group === 'in' ? $t('settings-pages.paymentMethods.inTitle') : $t('settings-pages.paymentMethods.outTitle') }}
        </span>
        <button
          type="button"
          class="btn btn-sm btn-outline-primary ms-auto"
          :disabled="readOnly"
          @click="add(group)"
        >
          {{ $t('settings-pages.paymentMethods.add') }}
        </button>
      </div>
      <div class="card-body p-0">
        <table class="table table-sm align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">{{ $t('settings-pages.paymentMethods.name') }}</th>
              <th scope="col" style="width: 140px">{{ $t('settings-pages.paymentMethods.bank') }}</th>
              <th scope="col" style="width: 120px">{{ $t('settings-pages.paymentMethods.side') }}</th>
              <th scope="col" style="width: 96px">{{ $t('settings-pages.paymentMethods.status') }}</th>
              <th scope="col" style="width: 140px" class="text-end">{{ $t('settings-pages.paymentMethods.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="method in lists[group]" :key="method.key">
              <td>
                <div class="d-flex align-items-center gap-2">
                  <Input
                    :value="method.label"
                    :disabled="readOnly"
                    :placeholder="$t('settings-pages.paymentMethods.namePlaceholder')"
                    @change="(event) => rename(method.key, event)"
                  />
                  <span v-if="sideOf(method) === 'both'" class="badge bg-secondary">
                    {{ $t('settings-pages.paymentMethods.universal') }}
                  </span>
                </div>
              </td>
              <td>
                <Select
                  :value="bankOf(method)"
                  class="w-100"
                  :disabled="readOnly"
                  :placeholder="$t('settings-pages.paymentMethods.bankPlaceholder')"
                  @change="(value) => setBank(method, String(value ?? ''))"
                >
                  <SelectOption v-for="option in BANK_OPTIONS" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </SelectOption>
                </Select>
              </td>
              <td>
                <Select
                  :value="sideOf(method)"
                  class="w-100"
                  :disabled="readOnly"
                  @change="(value) => setSide(method, value as PaymentSide)"
                >
                  <SelectOption v-for="option in sideOptions" :key="option.value" :value="option.value">
                    {{ $t(option.labelKey) }}
                  </SelectOption>
                </Select>
              </td>
              <td>
                <span class="badge" :class="[enabledOf(method) ? 'bg-success' : 'bg-secondary']">
                  {{ enabledOf(method) ? $t('settings-pages.paymentMethods.enabled') : $t('settings-pages.paymentMethods.disabled') }}
                </span>
              </td>
              <td class="text-end">
                <div class="btn-group btn-group-sm">
                  <button type="button" class="btn btn-outline-secondary" :disabled="readOnly" @click="toggle(method)">
                    {{ enabledOf(method) ? $t('settings-pages.paymentMethods.disable') : $t('settings-pages.paymentMethods.enable') }}
                  </button>
                  <button type="button" class="btn btn-outline-danger" :disabled="readOnly" @click="remove(method)">
                    {{ $t('settings-pages.paymentMethods.remove') }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="lists[group].length === 0">
              <td colspan="5" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="d-flex justify-content-end">
      <button
        type="button"
        class="btn btn-primary"
        :disabled="readOnly || saving"
        data-testid="settings-payment-methods-save"
        @click="emit('save')"
      >
        {{ $t('settings-pages.common.save') }}
      </button>
    </div>
  </div>
</template>
