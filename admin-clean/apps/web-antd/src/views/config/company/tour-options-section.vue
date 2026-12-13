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

/** 地接设置选项：businessDictionary 的 tourOption: 前缀分组。 */
defineOptions({ name: 'SettingsTourOptionsSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const rows = computed(() => namespaceRows(form.value.businessDictionary, 'tourOption'));

function rename(key: string, event: Event): void {
  form.value.businessDictionary = renameNamespaceRow(
    form.value.businessDictionary,
    key,
    (event.target as HTMLInputElement).value,
  );
}

function move(key: string, direction: -1 | 1): void {
  form.value.businessDictionary = moveNamespaceRow(
    form.value.businessDictionary,
    'tourOption',
    key,
    direction,
  );
}

function remove(key: string): void {
  form.value.businessDictionary = removeNamespaceRow(form.value.businessDictionary, key);
}

function add(): void {
  form.value.businessDictionary = addNamespaceRow(form.value.businessDictionary, 'tourOption');
}
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-tour-options">
    <div class="card-header d-flex flex-wrap align-items-center gap-2">
      <span class="fw-medium">{{ $t('settings-pages.tourOptions.title') }}</span>
      <button type="button" class="btn btn-sm btn-outline-primary ms-auto" :disabled="readOnly" @click="add">
        {{ $t('settings-pages.tourOptions.add') }}
      </button>
    </div>
    <div class="card-body p-0">
      <table class="table table-sm align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">{{ $t('settings-pages.tourOptions.name') }}</th>
            <th scope="col" style="width: 200px" class="text-end">{{ $t('settings-pages.tourOptions.actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.key">
            <td>
              <Input
                :value="row.label"
                :disabled="readOnly"
                :placeholder="$t('settings-pages.tourOptions.namePlaceholder')"
                @change="(event) => rename(row.key, event)"
              />
            </td>
            <td class="text-end">
              <div class="btn-group btn-group-sm">
                <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || row.sort === 1" @click="move(row.key, -1)">
                  {{ $t('settings-pages.common.moveUp') }}
                </button>
                <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || row.sort === rows.length" @click="move(row.key, 1)">
                  {{ $t('settings-pages.common.moveDown') }}
                </button>
                <button type="button" class="btn btn-outline-danger" :disabled="readOnly" @click="remove(row.key)">
                  {{ $t('settings-pages.common.delete') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="rows.length === 0">
            <td colspan="2" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="card-footer d-flex flex-wrap align-items-center gap-2">
      <span class="small text-muted">{{ $t('settings-pages.tourOptions.gapNote') }}</span>
      <button
        type="button"
        class="btn btn-primary ms-auto"
        :disabled="readOnly || saving"
        data-testid="settings-tour-options-save"
        @click="emit('save')"
      >
        {{ $t('settings-pages.common.save') }}
      </button>
    </div>
  </div>
</template>
