<script lang="ts" setup>
import type { Guide } from '@erp/contracts';

import type { GuideFormErrors, GuideFormValues } from './guide-display';

import { reactive, ref, watch } from 'vue';

import { GUIDE_STATUSES } from '@erp/contracts';
import { Alert, Form, FormItem, Input, Modal, Select } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  EMPTY_GUIDE_FORM,
  formFromGuide,
  GUIDE_LIMITS,
  GUIDE_STATUS_LABEL_KEYS,
  parseLanguages,
  toCreateGuideBody,
  toUpdateGuideBody,
  validateGuideForm,
} from './guide-display';

/**
 * 新增 / 编辑导游。证件号只收掩码，提交前不做任何补全或还原。
 *
 * 编辑时只发改过的字段：契约的空 PATCH 会 400，所以 toUpdateGuideBody 返回 null
 * 表示「没改」，这里直接关窗不发请求。
 */
const props = defineProps<{
  guide: Guide | null;
  open: boolean;
}>();

const emit = defineEmits<{
  saved: [guide: Guide];
  'update:open': [value: boolean];
}>();

const authStore = useAuthStore();
const saving = ref(false);
const error = ref('');
const form = reactive<GuideFormValues>({ ...EMPTY_GUIDE_FORM });
const errors = ref<GuideFormErrors>({});

const statusOptions = GUIDE_STATUSES.map((value) => ({
  label: $t(GUIDE_STATUS_LABEL_KEYS[value]),
  value,
}));

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    error.value = '';
    errors.value = {};
    Object.assign(form, props.guide ? formFromGuide(props.guide) : EMPTY_GUIDE_FORM);
  },
);

/** 语种是逗号分隔的自由文本，输入时就地归一，避免「中文，英文」和「中文,英文」被当成两种。 */
function onLanguagesBlur() {
  form.languages = parseLanguages(form.languages).join(',');
}

async function save() {
  if (saving.value) return;
  const nextErrors = validateGuideForm(form);
  errors.value = nextErrors;
  if (nextErrors.name || nextErrors.phone) return;

  error.value = '';
  saving.value = true;
  try {
    if (props.guide) {
      const body = toUpdateGuideBody(form, props.guide);
      if (!body) {
        emit('update:open', false);
        return;
      }
      const result = await authStore.api.call('updateGuide', {
        body,
        params: { guideId: props.guide.id },
      });
      emit('saved', result.guide);
    } else {
      const result = await authStore.api.call('createGuide', {
        body: toCreateGuideBody(form),
      });
      emit('saved', result.guide);
    }
    emit('update:open', false);
  } catch (error_) {
    if (error_ instanceof ApiClientError && error_.code === 'GUIDE_NAME_CONFLICT') {
      errors.value = { name: 'business-resources.guides.nameConflict' };
    } else {
      error.value =
        error_ instanceof ApiClientError
          ? error_.message
          : $t('business-resources.guides.saveFailed');
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    :open="open"
    :title="
      guide ? $t('business-resources.guides.editTitle') : $t('business-resources.guides.createTitle')
    "
    :confirm-loading="saving"
    @update:open="emit('update:open', $event)"
    @ok="save"
  >
    <div class="space-y-3">
      <Form layout="vertical">
        <FormItem :label="$t('business-resources.guides.formName')" required>
          <Input
            v-model:value="form.name"
            :maxlength="GUIDE_LIMITS.name"
            :placeholder="$t('business-resources.guides.formName')"
          />
          <p v-if="errors.name" class="text-danger small mb-0 mt-1">{{ $t(errors.name) }}</p>
        </FormItem>
        <FormItem :label="$t('business-resources.guides.formPhone')">
          <Input
            v-model:value="form.phone"
            :maxlength="GUIDE_LIMITS.phone"
            :placeholder="$t('business-resources.guides.formPhone')"
          />
          <p v-if="errors.phone" class="text-danger small mb-0 mt-1">{{ $t(errors.phone) }}</p>
        </FormItem>
        <FormItem :label="$t('business-resources.guides.formIdCard')">
          <Input
            v-model:value="form.idCardMasked"
            :maxlength="GUIDE_LIMITS.idCardMasked"
            :placeholder="$t('business-resources.guides.formIdCardHint')"
          />
          <p class="text-muted small mb-0 mt-1">
            {{ $t('business-resources.guides.formIdCardHint') }}
          </p>
        </FormItem>
        <FormItem :label="$t('business-resources.guides.formLanguages')">
          <Input
            v-model:value="form.languages"
            :placeholder="$t('business-resources.guides.formLanguagesPlaceholder')"
            @blur="onLanguagesBlur"
          />
          <p class="text-muted small mb-0 mt-1">
            {{ $t('business-resources.guides.formLanguagesHint') }}
          </p>
        </FormItem>
        <FormItem :label="$t('business-resources.guides.formStatus')">
          <Select v-model:value="form.status" :options="statusOptions" />
        </FormItem>
        <FormItem :label="$t('business-resources.guides.formRemark')">
          <Input.TextArea
            v-model:value="form.remark"
            :maxlength="GUIDE_LIMITS.remark"
            :rows="2"
          />
        </FormItem>
      </Form>
      <Alert v-if="error" type="error" :message="error" />
    </div>
  </Modal>
</template>
