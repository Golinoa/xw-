<script lang="ts" setup>
import { Input, Select, SelectOption } from 'ant-design-vue';

import { $t } from '#/locales';

import { fontSizeOptions, type SettingsForm } from './settings-form';

/**
 * 公司信息：目标站的第一屏。公司简称、logo、存储用量三项契约里没有，
 * 按 settings-sections.ts 的 missing 渲染成禁用控件 + 缺口说明，不静默消失。
 */
defineOptions({ name: 'SettingsCompanySection' });

defineProps<{
  missing: readonly string[];
  readOnly: boolean;
  saving: boolean;
}>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const sizes = fontSizeOptions();
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-company">
    <div class="card-body">
      <div class="row g-3">
        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-name">
            {{ $t('settings-pages.company.companyName') }}
            <span class="text-danger">*</span>
          </label>
          <Input
            id="settings-company-name"
            v-model:value="form.companyName"
            :disabled="readOnly"
            :maxlength="120"
            :placeholder="$t('settings-pages.company.companyNamePlaceholder')"
          />
        </div>

        <div v-if="missing.includes('companyShort')" class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-short">
            {{ $t('settings-pages.company.companyShort') }}
          </label>
          <Input id="settings-company-short" disabled :placeholder="$t('settings-pages.common.unsupportedField')" />
          <p class="form-text text-warning mb-0">{{ $t('settings-pages.company.companyShortGap') }}</p>
        </div>

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-phone">
            {{ $t('settings-pages.company.contactPhone') }}
          </label>
          <Input
            id="settings-company-phone"
            v-model:value="form.contactPhone"
            :disabled="readOnly"
            :maxlength="40"
            :placeholder="$t('settings-pages.company.contactPhonePlaceholder')"
          />
        </div>

        <div v-if="missing.includes('storageUsage')" class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-storage">
            {{ $t('settings-pages.company.storageUsage') }}
          </label>
          <Input id="settings-company-storage" disabled value="0 MB / —" />
          <p class="form-text text-warning mb-0">{{ $t('settings-pages.company.storageUsageGap') }}</p>
        </div>

        <div class="col-12">
          <label class="form-label small text-muted mb-1" for="settings-company-address">
            {{ $t('settings-pages.company.address') }}
          </label>
          <Input
            id="settings-company-address"
            v-model:value="form.address"
            :disabled="readOnly"
            :maxlength="200"
            :placeholder="$t('settings-pages.company.addressPlaceholder')"
          />
        </div>

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-theme">
            {{ $t('settings-pages.company.theme') }}
          </label>
          <Select
            id="settings-company-theme"
            v-model:value="form.theme"
            class="w-100"
            :disabled="readOnly"
          >
            <SelectOption value="light">{{ $t('settings-pages.company.themeLight') }}</SelectOption>
            <SelectOption value="dark">{{ $t('settings-pages.company.themeDark') }}</SelectOption>
            <SelectOption value="system">{{ $t('settings-pages.company.themeSystem') }}</SelectOption>
          </Select>
        </div>

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-font-size">
            {{ $t('settings-pages.company.fontSize') }}
          </label>
          <Select
            id="settings-company-font-size"
            v-model:value="form.fontSize"
            class="w-100"
            :disabled="readOnly"
          >
            <SelectOption v-for="size in sizes" :key="size.value" :value="size.value">
              {{ $t(size.labelKey) }}
            </SelectOption>
          </Select>
          <p class="form-text text-muted mb-0">{{ $t('settings-pages.company.fontSizeGap') }}</p>
        </div>

        <div v-if="missing.includes('companyLogo')" class="col-12">
          <label class="form-label small text-muted mb-1" for="settings-company-logo">
            {{ $t('settings-pages.company.logo') }}
          </label>
          <Input id="settings-company-logo" disabled :placeholder="$t('settings-pages.common.unsupportedField')" />
          <p class="form-text text-warning mb-0">{{ $t('settings-pages.company.logoGap') }}</p>
        </div>
      </div>

      <div class="d-flex justify-content-end mt-4">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="readOnly || saving"
          data-testid="settings-company-save"
          @click="emit('save')"
        >
          {{ $t('settings-pages.common.save') }}
        </button>
      </div>
    </div>
  </div>
</template>
