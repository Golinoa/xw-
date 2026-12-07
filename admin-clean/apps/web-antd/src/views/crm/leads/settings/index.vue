<script lang="ts" setup>
import type { CompanySettings, CompanySettingsData, Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Alert, Button, Card, Descriptions, DescriptionsItem, Spin, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { displayText, formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  approvalView,
  attachmentView,
  businessDictionaryRows,
  formatBytes,
  paymentMethodRows,
  settingsVersionText,
  supplierTypeRows,
} from './lead-settings-display';

/**
 * 线索设置（只读）。
 *
 * 契约事实：companySettingsDataSchema 没有线索专属字典，线索的来源/出行类型/意向等级
 * 都是 leads 表自由文本。本页只读展示租户 CompanySettings 里真实存在的配置，
 * 并明确写出线索侧没有独立字典；写配置属于 /settings/company 页，这里不重复造轮子。
 */
defineOptions({ name: 'CrmLeadsSettings' });

const authStore = useAuthStore();

const loading = ref(true);
const errorText = ref('');
const settings = ref<null | CompanySettings>(null);

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORGANIZATION_READ));

const data = computed<CompanySettingsData | null>(() => settings.value?.data ?? null);
const attachment = computed(() => attachmentView(data.value));
const approval = computed(() => approvalView(data.value));
const supplierRows = computed(() => supplierTypeRows(data.value));
const paymentRows = computed(() => paymentMethodRows(data.value));
const dictRows = computed(() => businessDictionaryRows(data.value));

let requestSeq = 0;

async function load() {
  if (!canRead.value) {
    settings.value = null;
    loading.value = false;
    return;
  }
  const seq = ++requestSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('getCompanySettings');
    if (seq !== requestSeq) return;
    settings.value = result;
  } catch (error) {
    if (seq !== requestSeq) return;
    settings.value = null;
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('leadSettings.loadFailed');
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <Page :description="$t('leadSettings.description')" :title="$t('shell.menu.leadsSettings')">
    <Card>
      <Alert
        v-if="!canRead"
        class="mb-4"
        data-testid="settings-no-permission"
        show-icon
        type="warning"
        :message="$t('leadSettings.noPermission')"
      />

      <template v-else>
        <Alert
          class="mb-4"
          data-testid="settings-no-lead-dict"
          show-icon
          type="info"
          :message="$t('leadSettings.noLeadDict')"
        />

        <Alert
          v-if="errorText"
          class="mb-4"
          data-testid="settings-error"
          show-icon
          type="error"
          :message="errorText"
        >
          <template #action>
            <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
          </template>
        </Alert>

        <Spin :spinning="loading">
          <Descriptions bordered :column="2" size="small">
            <DescriptionsItem :label="$t('leadSettings.companyTitle')">
              {{ displayText(data?.companyName) }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.contactPhone')">
              {{ displayText(data?.contactPhone) }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.address')">
              {{ displayText(data?.address) }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.version')">
              {{ settingsVersionText(settings) }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.updatedAt')">
              {{ settings?.updatedAt ? formatDateTime(settings.updatedAt) : '—' }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.selfApproval')">
              <Tag :color="approval.selfApproval ? 'green' : 'default'">
                {{ approval.selfApproval ? $t('leadSettings.enabled') : $t('leadSettings.disabled') }}
              </Tag>
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.minApprovalSteps')">
              {{ approval.minApprovalSteps }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.attachmentTitle')">
              {{ $t('leadSettings.attachmentMaxEntity', { count: attachment.maxPerEntity }) }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.attachmentMaxBytes')">
              {{ formatBytes(attachment.maxBytes) }}
            </DescriptionsItem>
            <DescriptionsItem :label="$t('leadSettings.attachmentAllowedTypes')">
              {{ attachment.allowedTypes.join(', ') }}
              <Tag v-if="attachment.isDefault" class="ml-2">{{ $t('leadSettings.isDefault') }}</Tag>
            </DescriptionsItem>
          </Descriptions>

          <div class="mt-6">
            <div class="mb-2 font-semibold">{{ $t('leadSettings.supplierTypesTitle') }}</div>
            <div v-if="supplierRows.length === 0" class="text-sm text-muted-foreground">
              {{ $t('leadSettings.empty') }}
            </div>
            <div v-else class="flex flex-wrap gap-2">
              <Tag v-for="row in supplierRows" :key="row.key">{{ row.label }}</Tag>
            </div>
          </div>

          <div class="mt-6">
            <div class="mb-2 font-semibold">{{ $t('leadSettings.paymentMethodsTitle') }}</div>
            <div v-if="paymentRows.length === 0" class="text-sm text-muted-foreground">
              {{ $t('leadSettings.empty') }}
            </div>
            <div v-else class="flex flex-wrap gap-2">
              <Tag v-for="row in paymentRows" :key="row.key">{{ row.label }}</Tag>
            </div>
          </div>

          <div class="mt-6">
            <div class="mb-2 font-semibold">{{ $t('leadSettings.businessDictTitle') }}</div>
            <div v-if="dictRows.length === 0" class="text-sm text-muted-foreground">
              {{ $t('leadSettings.empty') }}
            </div>
            <div v-else class="flex flex-wrap gap-2">
              <Tag v-for="row in dictRows" :key="row.key">{{ row.label }}（{{ row.key }}）</Tag>
            </div>
          </div>
        </Spin>
      </template>
    </Card>
  </Page>
</template>
