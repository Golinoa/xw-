<script lang="ts" setup>
import type { OrderAiProvider } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Alert, Button, Input, message, Switch } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

/**
 * AI 智能填写 · 模型接入配置。
 *
 * 三件事必须说清楚，否则用户会以为「AI 很笨」其实是从没接上模型：
 * 1. key 只写不读——保存后只回末四位，页面永远拿不到明文；
 * 2. 没 key 不许启用——否则解析永远走本地规则，还显示得像个模型；
 * 3. 保存前可以先测——测试用的是表单里这一组参数，不是库里那份。
 */
defineOptions({ name: 'OrderAiProviderCard' });

const props = defineProps<{ canManage: boolean }>();

const authStore = useAuthStore();

const loading = ref(true);
const saving = ref(false);
const testing = ref(false);
const errorText = ref('');
const saved = ref<null | OrderAiProvider>(null);

const form = reactive({
  enabled: false,
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: '',
  clearKey: false,
});

const testResult = ref<null | { message: string; model: string; ok: boolean }>(null);

const hasKey = computed(() => Boolean(saved.value?.hasKey) && !form.clearKey);
const keyPlaceholder = computed(() =>
  saved.value?.hasKey && !form.clearKey
    ? $t('settings-pages.order.aiKeyKeep', { hint: saved.value.apiKeyHint })
    : $t('settings-pages.order.aiKeyPlaceholder'),
);

function fill(provider: OrderAiProvider): void {
  saved.value = provider;
  form.enabled = provider.enabled;
  form.baseUrl = provider.baseUrl;
  form.model = provider.model;
  form.apiKey = '';
  form.clearKey = false;
}

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    fill(await authStore.api.call('getOrderAiProvider'));
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError ? error_.message : $t('settings-pages.order.aiLoadFailed');
  } finally {
    loading.value = false;
  }
}

function payload() {
  return {
    baseUrl: form.baseUrl.trim(),
    clearKey: form.clearKey,
    enabled: form.enabled,
    model: form.model.trim(),
    ...(form.apiKey.trim() === '' ? {} : { apiKey: form.apiKey.trim() }),
  };
}

async function submit(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  errorText.value = '';
  try {
    fill(await authStore.api.call('updateOrderAiProvider', { body: payload() }));
    testResult.value = null;
    message.success($t('settings-pages.order.aiSaved'));
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError ? error_.message : $t('settings-pages.order.aiSaveFailed');
  } finally {
    saving.value = false;
  }
}

async function test(): Promise<void> {
  if (testing.value) return;
  testing.value = true;
  testResult.value = null;
  try {
    const result = await authStore.api.call('testOrderAiProvider', { body: payload() });
    testResult.value = { message: result.message, model: result.model, ok: result.ok };
  } catch (error_) {
    testResult.value = {
      message:
        error_ instanceof ApiClientError ? error_.message : $t('settings-pages.order.aiTestFailed'),
      model: '',
      ok: false,
    };
  } finally {
    testing.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="card oms-card mt-3" data-testid="order-ai-provider-card">
    <div class="card-body">
      <div class="d-flex flex-wrap align-items-center gap-2 mb-1">
        <span class="fw-medium">{{ $t('settings-pages.order.aiProviderTitle') }}</span>
        <span class="badge" :class="saved?.enabled ? 'bg-success' : 'bg-secondary'">
          {{
            saved?.enabled
              ? $t('settings-pages.order.aiProviderOn')
              : $t('settings-pages.order.aiProviderOff')
          }}
        </span>
      </div>
      <p class="text-muted small mb-3">{{ $t('settings-pages.order.aiProviderHint') }}</p>

      <div v-if="errorText" class="alert alert-danger py-2 small" role="alert">
        {{ errorText }}
      </div>

      <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <Switch
          v-model:checked="form.enabled"
          :disabled="!props.canManage"
          data-testid="order-ai-enabled"
        />
        <span>{{ $t('settings-pages.order.aiProviderEnable') }}</span>
      </div>

      <div class="row g-3">
        <div class="col-12 col-xl-8">
          <label class="form-label small text-muted mb-1" for="order-ai-base-url">
            {{ $t('settings-pages.order.aiBaseUrl') }}
          </label>
          <Input
            id="order-ai-base-url"
            v-model:value="form.baseUrl"
            :disabled="!props.canManage"
            data-testid="order-ai-base-url"
            :placeholder="$t('settings-pages.order.aiBaseUrlPlaceholder')"
          />
        </div>
        <div class="col-12 col-xl-4">
          <label class="form-label small text-muted mb-1" for="order-ai-model">
            {{ $t('settings-pages.order.aiModel') }}
          </label>
          <Input
            id="order-ai-model"
            v-model:value="form.model"
            :disabled="!props.canManage"
            data-testid="order-ai-model"
            :placeholder="$t('settings-pages.order.aiModelPlaceholder')"
          />
        </div>
        <div class="col-12">
          <label class="form-label small text-muted mb-1" for="order-ai-api-key">
            {{ $t('settings-pages.order.aiApiKey') }}
          </label>
          <Input.Password
            id="order-ai-api-key"
            v-model:value="form.apiKey"
            autocomplete="new-password"
            :disabled="!props.canManage || form.clearKey"
            data-testid="order-ai-api-key"
            :placeholder="keyPlaceholder"
          />
          <div class="d-flex flex-wrap align-items-center gap-3 mt-2">
            <span v-if="saved?.hasKey && !form.clearKey" class="small text-muted">
              {{ $t('settings-pages.order.aiKeySaved', { hint: saved.apiKeyHint }) }}
            </span>
            <Button
              v-if="saved?.hasKey && !form.clearKey"
              size="small"
              type="link"
              class="p-0"
              data-testid="order-ai-clear-key"
              @click="form.clearKey = true"
            >
              {{ $t('settings-pages.order.aiKeyClear') }}
            </Button>
            <Button
              v-if="form.clearKey"
              size="small"
              type="link"
              class="p-0"
              @click="form.clearKey = false"
            >
              {{ $t('settings-pages.order.aiKeyUndoClear') }}
            </Button>
          </div>
          <p v-if="hasKey" class="text-muted small mt-1 mb-0">
            {{ $t('settings-pages.order.aiKeyNeverRead') }}
          </p>
        </div>
      </div>

      <Alert
        v-if="testResult"
        class="mt-3"
        data-testid="order-ai-test-result"
        show-icon
        :type="testResult.ok ? 'success' : 'error'"
        :message="
          testResult.ok
            ? $t('settings-pages.order.aiTestOk', { model: testResult.model, message: testResult.message })
            : testResult.message
        "
      />

      <div class="d-flex flex-wrap align-items-center gap-2 mt-3">
        <Button
          data-testid="order-ai-save"
          type="primary"
          :disabled="!props.canManage"
          :loading="saving"
          @click="submit"
        >
          {{ $t('settings-pages.order.aiSave') }}
        </Button>
        <Button
          data-testid="order-ai-test"
          :disabled="!props.canManage"
          :loading="testing"
          @click="test"
        >
          {{ $t('settings-pages.order.aiTest') }}
        </Button>
      </div>
    </div>
  </div>
</template>
