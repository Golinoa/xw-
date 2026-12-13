<script lang="ts" setup>
import { Checkbox, InputNumber } from 'ant-design-vue';

import { $t } from '#/locales';

import {
  ATTACHMENT_TYPE_OPTIONS,
  type AttachmentAllowedType,
  type SettingsForm,
} from './settings-form';

/** 附件策略：允许的类型、单文件上限、单实体上限。 */
defineOptions({ name: 'SettingsAttachmentsSection' });

defineProps<{ readOnly: boolean; saving: boolean }>();

const emit = defineEmits<{ save: [] }>();

const form = defineModel<SettingsForm>('form', { required: true });

const types = ATTACHMENT_TYPE_OPTIONS;

function toggleType(type: AttachmentAllowedType, checked: boolean): void {
  const current = form.value.attachmentPolicy.allowedTypes;
  form.value.attachmentPolicy.allowedTypes = checked
    ? [...current.filter((item) => item !== type), type]
    : current.filter((item) => item !== type);
}
</script>

<template>
  <div class="card oms-card" data-testid="settings-section-attachments">
    <div class="card-body">
      <div class="row g-3">
        <div class="col-12">
          <span class="form-label small text-muted d-block mb-1">
            {{ $t('settings-pages.attachments.types') }}
          </span>
          <div class="d-flex flex-wrap gap-3">
            <Checkbox
              v-for="type in types"
              :key="type.value"
              :checked="form.attachmentPolicy.allowedTypes.includes(type.value)"
              :disabled="readOnly"
              @change="(event) => toggleType(type.value, (event.target as HTMLInputElement).checked)"
            >
              {{ $t(type.labelKey) }}
            </Checkbox>
          </div>
        </div>

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-attachment-max-bytes">
            {{ $t('settings-pages.attachments.maxBytes') }}
          </label>
          <InputNumber
            id="settings-attachment-max-bytes"
            v-model:value="form.attachmentPolicy.maxBytes"
            class="w-100"
            :disabled="readOnly"
            :min="1024"
            :max="104857600"
            :step="1048576"
          />
          <p class="form-text text-muted mb-0">
            {{ $t('settings-pages.attachments.maxBytesHint', {
              megabytes: Math.round(form.attachmentPolicy.maxBytes / 1048576),
            }) }}
          </p>
        </div>

        <div class="col-12 col-xl-6">
          <label class="form-label small text-muted mb-1" for="settings-attachment-max-per-entity">
            {{ $t('settings-pages.attachments.maxPerEntity') }}
          </label>
          <InputNumber
            id="settings-attachment-max-per-entity"
            v-model:value="form.attachmentPolicy.maxPerEntity"
            class="w-100"
            :disabled="readOnly"
            :min="1"
            :max="100"
          />
        </div>
      </div>

      <div class="d-flex justify-content-end mt-4">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="readOnly || saving"
          data-testid="settings-attachments-save"
          @click="emit('save')"
        >
          {{ $t('settings-pages.common.save') }}
        </button>
      </div>
    </div>
  </div>
</template>
