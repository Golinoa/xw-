<script lang="ts" setup>
import type { CompanySettings, CompanySettingsData, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  message,
  Modal,
  Select,
  SelectOption,
  Spin,
  Switch,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  describeOrderRules,
  mergeOrderRules,
  type OrderType,
  orderRulesOf,
  versionConflictMessage,
} from './order-settings-display';

/**
 * 订单设置。
 *
 * 契约里 orderRules 只有 defaultOrderType 与 requireDeposit 两项，本页只编辑这两项；
 * 目标站的「自动锁团」「提成率」在复刻契约里没有位置，页面顶部如实说明，不做假功能。
 *
 * 保存走 updateCompanySettings：body 是 { data, expectedVersion, confirmed }，
 * **整份 data 覆盖**，所以必须先读现有 data、只改 orderRules 再整体提交，
 * 否则公司名称、附件策略等配置会被一起抹掉。
 */
defineOptions({ name: 'OrderSettings' });

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canManage = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));

const loading = ref(true);
const saving = ref(false);
const errorText = ref('');
const version = ref(0);
const settingsData = ref<CompanySettingsData>({});

const form = reactive<{ defaultOrderType: OrderType; requireDeposit: boolean }>({
  defaultOrderType: 'active',
  requireDeposit: false,
});

const summary = computed(() =>
  describeOrderRules({ defaultOrderType: form.defaultOrderType, requireDeposit: form.requireDeposit }),
);

function fill(settings: CompanySettings): void {
  version.value = settings.version;
  settingsData.value = { ...settings.data };
  const rules = orderRulesOf(settings.data);
  form.defaultOrderType = rules.defaultOrderType;
  form.requireDeposit = rules.requireDeposit;
}

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    fill(await authStore.api.call('getCompanySettings'));
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError ? error_.message : $t('settings-pages.order.loadFailed');
  } finally {
    loading.value = false;
  }
}

function askSave(): void {
  errorText.value = '';
  Modal.confirm({
    cancelText: $t('settings-pages.order.cancel'),
    content: $t('settings-pages.order.confirmBody'),
    okText: $t('settings-pages.order.confirmOk'),
    onOk: () => submit(),
    title: $t('settings-pages.order.confirmTitle'),
  });
}

async function submit(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  errorText.value = '';
  try {
    const data = mergeOrderRules(settingsData.value, {
      defaultOrderType: form.defaultOrderType,
      requireDeposit: form.requireDeposit,
    });
    const saved = await authStore.api.call('updateCompanySettings', {
      body: { confirmed: true, data, expectedVersion: version.value },
    });
    // 服务端返回的是保存后的整份配置：以响应回填，版本号也跟着前进。
    fill(saved);
    message.success($t('settings-pages.order.saved'));
  } catch (error_) {
    const conflict = error_ instanceof ApiClientError ? versionConflictMessage(error_) : null;
    errorText.value =
      conflict ??
      (error_ instanceof ApiClientError ? error_.message : $t('settings-pages.order.saveFailed'));
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <Page
    :description="$t('settings-pages.order.description')"
    :title="$t('shell.menu.orderSettings')"
  >
    <Card>
      <Alert
        v-if="!canManage"
        class="mb-4"
        data-testid="order-settings-read-only"
        show-icon
        type="warning"
        :message="$t('settings-pages.order.readOnly')"
      />

      <Alert
        class="mb-4"
        data-testid="order-settings-scope"
        show-icon
        type="info"
        :message="$t('settings-pages.order.outOfScope')"
      />

      <Alert
        v-if="errorText"
        class="mb-4"
        data-testid="order-settings-error"
        show-icon
        type="error"
        :message="errorText"
      >
        <template #action>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </template>
      </Alert>

      <Spin :spinning="loading">
        <div class="mb-4 text-sm text-muted-foreground" data-testid="order-settings-summary">
          {{ $t('settings-pages.order.summary') }}：{{ summary }}
        </div>
        <p class="mb-4 text-xs text-muted-foreground">
          {{ $t('settings-pages.order.versionNote', { version }) }}
        </p>

        <div class="mb-4 flex items-center gap-3">
          <span class="w-40">{{ $t('settings-pages.order.defaultOrderType') }}</span>
          <Select v-model:value="form.defaultOrderType" class="w-56" :disabled="!canManage">
            <SelectOption value="active">{{ $t('settings-pages.order.orderTypeActive') }}</SelectOption>
            <SelectOption value="booking">{{ $t('settings-pages.order.orderTypeBooking') }}</SelectOption>
          </Select>
        </div>

        <div class="mb-6 flex items-center gap-3">
          <Switch v-model:checked="form.requireDeposit" :disabled="!canManage" />
          <span>{{ $t('settings-pages.order.requireDeposit') }}</span>
        </div>

        <Button type="primary" :disabled="!canManage" :loading="saving" @click="askSave">
          {{ $t('settings-pages.order.save') }}
        </Button>
      </Spin>
    </Card>
  </Page>
</template>
