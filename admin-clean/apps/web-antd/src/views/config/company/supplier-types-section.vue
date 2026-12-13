<script lang="ts" setup>
import type { SettingsForm } from './settings-form';

import { computed } from 'vue';

import { Input } from 'ant-design-vue';

import { $t } from '#/locales';

import {
  addNamespaceRow,
  moveNamespaceRow,
  namespaceRows,
  removeNamespaceRow,
  renameNamespaceRow,
} from './dictionary-namespaces';

/**
 * 供应商类型走契约的 supplierTypes[{key,label}]（契约 min(1)）；
 * 结算类型契约没有字段，落进 businessDictionary 的 settlementType: 前缀。
 */
defineOptions({ name: 'SettingsSupplierTypesSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const settlementRows = computed(() => namespaceRows(form.value.businessDictionary, 'settlementType'));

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
  form.value.businessDictionary = renameNamespaceRow(
    form.value.businessDictionary,
    key,
    (event.target as HTMLInputElement).value,
  );
}

function moveSettlement(key: string, direction: -1 | 1): void {
  form.value.businessDictionary = moveNamespaceRow(
    form.value.businessDictionary,
    'settlementType',
    key,
    direction,
  );
}

function removeSettlement(key: string): void {
  form.value.businessDictionary = removeNamespaceRow(form.value.businessDictionary, key);
}

function addSettlement(): void {
  form.value.businessDictionary = addNamespaceRow(form.value.businessDictionary, 'settlementType');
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
        <span class="small text-muted">{{ $t('settings-pages.supplierTypes.settlementGap') }}</span>
        <button type="button" class="btn btn-sm btn-outline-primary ms-auto" :disabled="readOnly" @click="addSettlement">
          {{ $t('settings-pages.supplierTypes.addSettlement') }}
        </button>
      </div>
      <div class="card-body p-0">
        <table class="table table-sm align-middle mb-0">
          <thead>
            <tr>
              <th scope="col">{{ $t('settings-pages.supplierTypes.name') }}</th>
              <th scope="col" style="width: 96px">{{ $t('settings-pages.supplierTypes.badge') }}</th>
              <th scope="col" style="width: 200px" class="text-end">{{ $t('settings-pages.supplierTypes.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in settlementRows" :key="row.key">
              <td>
                <Input
                  :value="row.label"
                  :disabled="readOnly"
                  :placeholder="$t('settings-pages.supplierTypes.namePlaceholder')"
                  @change="(event) => renameSettlement(row.key, event)"
                />
              </td>
              <td class="text-muted">—</td>
              <td class="text-end">
                <div class="btn-group btn-group-sm">
                  <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || row.sort === 1" @click="moveSettlement(row.key, -1)">
                    {{ $t('settings-pages.common.moveUp') }}
                  </button>
                  <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || row.sort === settlementRows.length" @click="moveSettlement(row.key, 1)">
                    {{ $t('settings-pages.common.moveDown') }}
                  </button>
                  <button type="button" class="btn btn-outline-danger" :disabled="readOnly" @click="removeSettlement(row.key)">
                    {{ $t('settings-pages.common.delete') }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="settlementRows.length === 0">
              <td colspan="3" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="card-footer d-flex">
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
