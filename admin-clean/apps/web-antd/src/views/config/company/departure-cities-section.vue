<script lang="ts" setup>
import { computed } from 'vue';

import { Input } from 'ant-design-vue';

import { $t } from '#/locales';

import {
  addNamespaceRow,
  moveNamespaceRow,
  namespaceRows,
  namespaceStatusDerived,
  removeNamespaceRow,
  renameNamespaceRow,
} from './dictionary-namespaces';
import type { SettingsForm } from './settings-form';

/** 出发城市：businessDictionary 的 departureCity: 前缀分组。 */
defineOptions({ name: 'SettingsDepartureCitiesSection' });

const props = defineProps<{
  form: SettingsForm;
  readOnly: boolean;
  saving: boolean;
}>();

const emit = defineEmits<{ save: [] }>();

const rows = computed(() => namespaceRows(props.form.businessDictionary, 'departureCity'));
const statusDerived = namespaceStatusDerived();

function rename(key: string, event: Event): void {
  props.form.businessDictionary = renameNamespaceRow(
    props.form.businessDictionary,
    key,
    (event.target as HTMLInputElement).value,
  );
}

function move(key: string, direction: -1 | 1): void {
  props.form.businessDictionary = moveNamespaceRow(
    props.form.businessDictionary,
    'departureCity',
    key,
    direction,
  );
}

function remove(key: string): void {
  props.form.businessDictionary = removeNamespaceRow(props.form.businessDictionary, key);
}

function add(): void {
  props.form.businessDictionary = addNamespaceRow(props.form.businessDictionary, 'departureCity');
}
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-departure-cities">
    <div class="card-header d-flex flex-wrap align-items-center gap-2">
      <span class="fw-medium">{{ $t('settings-pages.departureCities.title') }}</span>
      <button type="button" class="btn btn-sm btn-outline-primary ms-auto" :disabled="readOnly" @click="add">
        {{ $t('settings-pages.departureCities.add') }}
      </button>
    </div>
    <div class="card-body p-0">
      <table class="table table-sm align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">{{ $t('settings-pages.departureCities.name') }}</th>
            <th scope="col" style="width: 80px">{{ $t('settings-pages.departureCities.sort') }}</th>
            <th scope="col" style="width: 96px">{{ $t('settings-pages.departureCities.status') }}</th>
            <th scope="col" style="width: 200px" class="text-end">{{ $t('settings-pages.departureCities.actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.key">
            <td>
              <Input
                :value="row.label"
                :disabled="readOnly"
                :placeholder="$t('settings-pages.departureCities.namePlaceholder')"
                @change="(event) => rename(row.key, event)"
              />
            </td>
            <td class="text-muted">{{ row.sort }}</td>
            <td>
              <span v-if="statusDerived" class="badge bg-success">
                {{ $t('settings-pages.departureCities.statusEnabled') }}
              </span>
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
            <td colspan="4" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="card-footer d-flex flex-wrap align-items-center gap-2">
      <span class="small text-muted">{{ $t('settings-pages.departureCities.gapNote') }}</span>
      <button
        type="button"
        class="btn btn-primary ms-auto"
        :disabled="readOnly || saving"
        data-testid="settings-departure-cities-save"
        @click="emit('save')"
      >
        {{ $t('settings-pages.common.save') }}
      </button>
    </div>
  </div>
</template>
