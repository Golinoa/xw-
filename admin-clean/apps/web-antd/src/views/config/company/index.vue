<script lang="ts" setup>
import type { SettingsSectionKey } from './settings-sections';
import type { SettingsSaveOutcome } from './use-company-settings';

import { computed, onMounted } from 'vue';
import { useRoute } from 'vue-router';

import { Button, message, Modal, Spin } from 'ant-design-vue';

import { $t } from '#/locales';

import AttachmentsSection from './attachments-section.vue';
import CompanySection from './company-section.vue';
import DepartureCitiesSection from './departure-cities-section.vue';
import OperationSection from './operation-section.vue';
import PaymentMethodsSection from './payment-methods-section.vue';
import RouteTypesSection from './route-types-section.vue';
import { resolveSettingsSection } from './settings-sections';
import SupplierTypesSection from './supplier-types-section.vue';
import TourOptionsSection from './tour-options-section.vue';
import { useCompanySettings } from './use-company-settings';

defineOptions({ name: 'ConfigCompany' });

/**
 * 系统设置壳体：八条 /settings/* 路由共用这一个组件，按当前路径渲染对应分屏。
 * 目标站是「左侧分组 + 右侧单屏」；这里路由本身就是分组，所以只留一块内容区。
 * 审批规则/订单规则/客户来源/修改密码各自有独立页面，不在本壳体内重复实现。
 */
const SECTION_HINT_KEYS: Record<SettingsSectionKey, string> = {
  attachments: 'settings-pages.sections.attachments',
  company: 'settings-pages.sections.company',
  'departure-cities': 'settings-pages.sections.departure-cities',
  operation: 'settings-pages.sections.operation',
  'payment-methods': 'settings-pages.sections.payment-methods',
  'route-types': 'settings-pages.sections.route-types',
  'supplier-types': 'settings-pages.sections.supplier-types',
  'tour-options': 'settings-pages.sections.tour-options',
};

function sectionHintKey(key: SettingsSectionKey): string {
  return SECTION_HINT_KEYS[key] ?? SECTION_HINT_KEYS.company;
}

const route = useRoute();
const settings = useCompanySettings();
const {
  canManage,
  canManagePayments,
  errorText,
  form,
  load,
  loading,
  savePaymentMethods,
  saveSettings,
  saving,
} = settings;

const section = computed(() => resolveSettingsSection(route.path));

const sectionComponents = {
  attachments: AttachmentsSection,
  company: CompanySection,
  'departure-cities': DepartureCitiesSection,
  operation: OperationSection,
  'payment-methods': PaymentMethodsSection,
  'route-types': RouteTypesSection,
  'supplier-types': SupplierTypesSection,
  'tour-options': TourOptionsSection,
} satisfies Record<SettingsSectionKey, unknown>;

const currentSection = computed(() => sectionComponents[section.value.key]);

const readOnly = computed(() =>
  section.value.key === 'payment-methods' ? !canManagePayments.value : !canManage.value,
);

onMounted(load);

async function settle(outcome: SettingsSaveOutcome): Promise<void> {
  if (outcome.kind === 'saved') {
    message.success($t('settings-pages.common.saved'));
    return;
  }
  if (outcome.kind === 'sensitive') {
    askSensitive();
    return;
  }
  if (outcome.kind === 'conflict') {
    message.error(outcome.message);
    await load();
    return;
  }
  if (outcome.message) message.error(outcome.message);
}

function askSensitive(): void {
  Modal.confirm({
    cancelText: $t('settings-pages.common.cancel'),
    content: $t('settings-pages.common.sensitiveBody'),
    okText: $t('settings-pages.common.confirmOk'),
    onOk: async () => settle(await saveSettings({ confirmed: true })),
    title: $t('settings-pages.common.sensitiveTitle'),
  });
}

async function onSave(): Promise<void> {
  const outcome =
    section.value.key === 'payment-methods' ? await savePaymentMethods() : await saveSettings();
  await settle(outcome);
}
</script>

<template>
  <div class="target-page config-company-page" :data-section="section.key">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i :class="section.icon"></i></span>
      <div>
        <h5>{{ $t(section.titleKey) }}</h5>
        <p>{{ $t(sectionHintKey(section.key)) }}</p>
      </div>
    </div>

    <div
      v-if="readOnly"
      class="alert alert-warning"
      data-testid="settings-read-only"
      role="alert"
    >
      {{ $t('settings-pages.common.readOnly') }}
    </div>

    <div
      v-if="errorText"
      class="alert alert-danger d-flex flex-wrap align-items-center gap-2"
      data-testid="settings-error"
      role="alert"
    >
      <span>{{ errorText }}</span>
      <Button class="ms-auto" size="small" @click="load">{{ $t('common.reload') }}</Button>
    </div>

    <Spin :spinning="loading">
      <CompanySection
        v-if="section.key === 'company'"
        v-model:form="form"
        :missing="section.missing"
        :read-only="readOnly"
        :saving="saving"
        @save="onSave"
      />
      <component
        :is="currentSection"
        v-else
        v-model:form="form"
        :read-only="readOnly"
        :saving="saving"
        @save="onSave"
      />
    </Spin>
  </div>
</template>
