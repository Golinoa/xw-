<script lang="ts" setup>
import { computed } from 'vue';

import { Input, InputNumber, Select, SelectOption } from 'ant-design-vue';

import { $t } from '#/locales';

import { fontSizeOptions, formatBytes, type SettingsForm, storageUsageOf } from './settings-form';

/**
 * 公司信息：目标站的第一屏。
 *
 * 契约事实（20261216100005_settings_fields.sql 之后）：shortName、logoUrl、
 * fontSize 六档、storageQuotaBytes 都已是正式字段，真落库；storageUsedBytes
 * 由 get_company_settings() 汇总 tenant_attachments.byte_size 现算，只读。
 */
defineOptions({ name: 'SettingsCompanySection' });

defineProps<{
  readOnly: boolean;
  saving: boolean;
}>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const sizes = fontSizeOptions();

const usage = computed(() => storageUsageOf(form.value));

/** 配额以 MB 编辑，落库仍是字节（1 MB = 1048576 字节，与附件大小上限同口径）。 */
const quotaMegabytes = computed<number>({
  get: () => Math.round((form.value.storageQuotaBytes / 1_048_576) * 10) / 10,
  set: (value) => {
    const mb = typeof value === 'number' && Number.isFinite(value) ? value : 0;
    form.value.storageQuotaBytes = Math.max(0, Math.round(mb * 1_048_576));
  },
});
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

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-short">
            {{ $t('settings-pages.company.companyShort') }}
          </label>
          <Input
            id="settings-company-short"
            v-model:value="form.shortName"
            :disabled="readOnly"
            :maxlength="40"
            :placeholder="$t('settings-pages.company.companyShortPlaceholder')"
            data-testid="settings-company-short"
          />
          <p class="form-text text-muted mb-0">{{ $t('settings-pages.company.companyShortHint') }}</p>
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

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-logo">
            {{ $t('settings-pages.company.logo') }}
          </label>
          <Input
            id="settings-company-logo"
            v-model:value="form.logoUrl"
            :disabled="readOnly"
            :maxlength="500"
            :placeholder="$t('settings-pages.company.logoPlaceholder')"
            data-testid="settings-company-logo"
          />
          <p class="form-text text-muted mb-0">{{ $t('settings-pages.company.logoHint') }}</p>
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
            data-testid="settings-company-font-size"
          >
            <SelectOption v-for="size in sizes" :key="size.value" :value="size.value">
              {{ $t(size.labelKey) }}
            </SelectOption>
          </Select>
          <p class="form-text text-muted mb-0">{{ $t('settings-pages.company.fontSizeHint') }}</p>
        </div>

        <div class="col-12">
          <label class="form-label small text-muted mb-1" for="settings-company-storage">
            {{ $t('settings-pages.company.storageUsage') }}
          </label>
          <div class="d-flex flex-wrap align-items-center gap-2 mb-1" data-testid="settings-company-storage">
            <span class="small">
              {{ $t('settings-pages.company.storageUsedOf', { quota: usage.quotaText, used: usage.usedText }) }}
            </span>
            <span class="badge" :class="usage.percent >= 90 ? 'bg-danger' : 'bg-secondary'">
              {{ usage.percent }}%
            </span>
          </div>
          <div class="progress" role="progressbar" :aria-valuenow="usage.percent" aria-valuemin="0" aria-valuemax="100" style="height: 6px">
            <div
              class="progress-bar"
              :class="usage.percent >= 90 ? 'bg-danger' : 'bg-primary'"
              :style="{ width: `${usage.percent}%` }"
            ></div>
          </div>
          <p class="form-text text-muted mb-0">
            {{ $t('settings-pages.company.storageUsageHint') }}
          </p>
        </div>

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-company-quota">
            {{ $t('settings-pages.company.storageQuota') }}
          </label>
          <InputNumber
            id="settings-company-quota"
            v-model:value="quotaMegabytes"
            class="w-100"
            :disabled="readOnly"
            :min="0"
            :step="1"
            :precision="1"
            addon-after="MB"
            data-testid="settings-company-quota"
          />
          <p class="form-text text-muted mb-0">
            {{ $t('settings-pages.company.storageQuotaHint', { bytes: formatBytes(form.storageQuotaBytes) }) }}
          </p>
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
