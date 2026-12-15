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
 * 地接设置选项。
 *
 * 契约事实：从「业务字典 tourOption: 前缀」搬成了正式字段 tourOptions[{key,label,enabled}]，
 * 启用状态真落库；停用项不进地接表单的下拉，但数据保留。老数据（前缀行）在
 * settingsFormOf 里读一次，保存后写成正式数组。
 */
defineOptions({ name: 'SettingsTourOptionsSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

function rename(key: string, event: Event): void {
  form.value.tourOptions = renameToggleItem(
    form.value.tourOptions,
    key,
    (event.target as HTMLInputElement).value,
  );
}

function setEnabled(key: string, checked: boolean): void {
  form.value.tourOptions = toggleItemEnabled(form.value.tourOptions, key, checked);
}

function move(key: string, direction: -1 | 1): void {
  form.value.tourOptions = moveToggleItem(form.value.tourOptions, key, direction);
}

function remove(key: string): void {
  form.value.tourOptions = removeToggleItem(form.value.tourOptions, key);
}

function add(): void {
  form.value.tourOptions = addToggleItem(form.value.tourOptions, 'tour-option-');
}
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-tour-options">
    <div class="card-header d-flex flex-wrap align-items-center gap-2">
      <span class="fw-medium">{{ $t('settings-pages.tourOptions.title') }}</span>
      <span class="small text-muted">
        {{ $t('settings-pages.tourOptions.enabledCount', { count: enabledCount(form.tourOptions), total: form.tourOptions.length }) }}
      </span>
      <button type="button" class="btn btn-sm btn-outline-primary ms-auto" :disabled="readOnly" @click="add">
        {{ $t('settings-pages.tourOptions.add') }}
      </button>
    </div>
    <div class="card-body p-0">
      <table class="table table-sm align-middle mb-0">
        <thead>
          <tr>
            <th scope="col">{{ $t('settings-pages.tourOptions.name') }}</th>
            <th scope="col" style="width: 110px">{{ $t('settings-pages.tourOptions.status') }}</th>
            <th scope="col" style="width: 200px" class="text-end">{{ $t('settings-pages.tourOptions.actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in form.tourOptions" :key="row.key" :data-testid="`settings-tour-option-${row.key}`">
            <td>
              <Input
                :value="row.label"
                :disabled="readOnly"
                :placeholder="$t('settings-pages.tourOptions.namePlaceholder')"
                @change="(event) => rename(row.key, event)"
              />
            </td>
            <td>
              <div class="d-flex align-items-center gap-2">
                <Switch
                  :checked="row.enabled"
                  :disabled="readOnly"
                  size="small"
                  @change="(checked) => setEnabled(row.key, checked === true)"
                />
                <span class="small" :class="row.enabled ? 'text-success' : 'text-muted'">
                  {{ row.enabled ? $t('settings-pages.common.statusEnabled') : $t('settings-pages.common.statusDisabled') }}
                </span>
              </div>
            </td>
            <td class="text-end">
              <div class="btn-group btn-group-sm">
                <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || index === 0" @click="move(row.key, -1)">
                  {{ $t('settings-pages.common.moveUp') }}
                </button>
                <button type="button" class="btn btn-outline-secondary" :disabled="readOnly || index === form.tourOptions.length - 1" @click="move(row.key, 1)">
                  {{ $t('settings-pages.common.moveDown') }}
                </button>
                <button type="button" class="btn btn-outline-danger" :disabled="readOnly" @click="remove(row.key)">
                  {{ $t('settings-pages.common.delete') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="form.tourOptions.length === 0">
            <td colspan="3" class="text-center text-muted py-3">{{ $t('common.empty') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="card-footer d-flex flex-wrap align-items-center gap-2">
      <span class="small text-muted">{{ $t('settings-pages.tourOptions.statusHint') }}</span>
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
