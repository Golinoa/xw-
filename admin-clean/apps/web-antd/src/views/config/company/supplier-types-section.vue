<script lang="ts" setup>
import type { SettingsForm } from './settings-form';

import { Input, Switch } from 'ant-design-vue';

import { $t } from '#/locales';

import {
  addToggleItem,
  enabledCount,
  moveToggleItem,
  removeToggleItem,
  renameToggleItem,
  toggleItemEnabled,
} from './settings-collections';

/**
 * 供应商类型 + 结算类型。
 *
 * 契约事实：供应商类型一直走 supplierTypes[{key,label}]（契约 min(1)，留空回落到默认档）；
 * 结算类型从「业务字典 settlementType: 前缀」搬成了正式字段
 * settlementTypes[{key,label,enabled}]，启用状态真落库。
 */
defineOptions({ name: 'SettingsSupplierTypesSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

function renameSupplier(key: string, event: Event): void {
  const label = (event.target as HTMLInputElement).value;
  form.value.supplierTypes = form.value.supplierTypes.map((item) =>
    item.key === key ? { ...item, label } : item,
  );
}

function addSupplier(): void {
  const used = new Set(form.value.supplierTypes.map((item) => item.key));
  let index = 1;
  while (used.has('custom-' + index)) index += 1;
  form.value.supplierTypes = [
    ...form.value.supplierTypes,
    { key: 'custom-' + index, label: '' },
  ];
}

function removeSupplier(key: string): void {
  form.value.supplierTypes = form.value.supplierTypes.filter((item) => item.key !== key);
}

function renameSettlement(key: string, event: Event): void {
  form.value.settlementTypes = renameToggleItem(
    form.value.settlementTypes,
    key,
    (event.target as HTMLInputElement).value,
  );
}

function setSettlementEnabled(key: string, checked: boolean): void {
  form.value.settlementTypes = toggleItemEnabled(form.value.settlementTypes, key, checked);
}

function moveSettlement(key: string, direction: -1 | 1): void {
  form.value.settlementTypes = moveToggleItem(form.value.settlementTypes, key, direction);
}

function removeSettlement(key: string): void {
  form.value.settlementTypes = removeToggleItem(form.value.settlementTypes, key);
}

function addSettlement(): void {
  form.value.settlementTypes = addToggleItem(form.value.settlementTypes, 'settlement-type-');
}
</script>

<template>
  <div data-testid="settings-section-supplier-types">
    <div class="card oms-card mb-3">
      <div class="card-header d-flex flex-wrap align-items-center gap-2">
        <span class="fw-medium">{{ $t('settings-pages.supplierTypes.supplierTitle') }}</span>
        <button type="button" class="btn btn-sm btn-outline-primary ms-auto" :disabled="readOnly" @click="addSupplier">
          {{ $t('settings-pages.supplierTypes.addSupplier') }}
        </button>
      </div>
      <div class="card-body p-0">
        <table class="table table-sm align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">{{ $t('settings-pages.supplierTypes.name') }}</th>
              <th scope="col" style="width: 120px" class="text-end">{{ $t('settings-pages.supplierTypes.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in form.supplierTypes" :key="item.key">
              <td>
                <Input
                  :value="item.label"
                  :disabled="readOnly"
                  :placeholder="$t('settings-pages.supplierTypes.namePlaceholder')"
                  @change="(event) => renameSupplier(item.key, event)"
                />
              </td>
              <td class="text-end">
                <button type="button" class="btn btn-sm btn-outline-danger" :disabled="readOnly" @click="removeSupplier(item.key)">
                  {{ $t('settings-pages.common.delete') }}
                </button>
              </td>
            </tr>
            <tr v-if="form.supplierTypes.length === 0">
              <td colspan="2" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card oms-card">
      <div class="card-header d-flex flex-wrap align-items-center gap-2">
        <span class="fw-medium">{{ $t('settings-pages.supplierTypes.settlementTitle') }}</span>
        <span class="small text-muted">
          {{ $t('settings-pages.supplierTypes.settlementEnabledCount', { count: enabledCount(form.settlementTypes), total: form.settlementTypes.length }) }}
        </span>
        <button type="button" class="btn btn-sm btn-outline-primary ms-auto" :disabled="readOnly" @click="addSettlement">
          {{ $t('settings-pages.supplierTypes.addSettlement') }}
        </button>
      </div>
      <div class="card-body p-0">
        <table class="table table-sm align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">{{ $t('settings-pages.supplierTypes.name') }}</th>
              <th scope="col" style="width: 110px">{{ $t('settings-pages.supplierTypes.status') }}</th>
              <th scope="col" style="width: 200px" class="text-end">{{ $t('settings-pages.supplierTypes.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in form.settlementTypes" :key="row.key" :data-testid="`settings-settlement-type-${row.key}`">
              <td>
                <Input
                  :value="row.label"
                  :disabled="readOnly"
                  :placeholder="$t('settings-pages.supplierTypes.namePlaceholder')"
                  @change="(event) => renameSettlement(row.key, event)"
                />
              </td>
              <td>
                <div class="d-flex align-items-center gap-2">
                  <Switch
                    :checked="row.enabled"
                    :disabled="readOnly"
                    size="small"
                    @change="(checked) => setSettlementEnabled(row.key, checked === true)"
                  />
                  <span class="small" :class="row.enabled ? 'text-success' : 'text-muted'">
                    {{ row.enabled ? $t('settings-pages.common.statusEnabled') : $t('settings-pages.common.statusDisabled') }}
                  </span>
                </div>
              </td>
              <td class="text-end">
                <div class="btn-group btn-group-sm">
                  <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || index === 0" @click="moveSettlement(row.key, -1)">
                    {{ $t('settings-pages.common.moveUp') }}
                  </button>
                  <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || index === form.settlementTypes.length - 1" @click="moveSettlement(row.key, 1)">
                    {{ $t('settings-pages.common.moveDown') }}
                  </button>
                  <button type="button" class="btn btn-outline-danger" :disabled="readOnly" @click="removeSettlement(row.key)">
                    {{ $t('settings-pages.common.delete') }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="form.settlementTypes.length === 0">
              <td colspan="3" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="card-footer d-flex flex-wrap align-items-center gap-2">
        <span class="small text-muted">{{ $t('settings-pages.supplierTypes.settlementHint') }}</span>
        <button
          type="button"
          class="btn btn-primary ms-auto"
          :disabled="readOnly || saving"
          data-testid="settings-supplier-types-save"
          @click="emit('save')"
        >
          {{ $t('settings-pages.common.save') }}
        </button>
      </div>
    </div>
  </div>
</template>
