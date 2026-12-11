<script lang="ts" setup>
import type { CompanySettings, CompanySettingsData, Permission } from '@erp/contracts';

import { computed, onMounted, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, Spin, Tag } from 'ant-design-vue';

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
const settings = ref<CompanySettings | null>(null);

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
  <div class="target-page lead-settings-page">
    <div class="ov-page-title">
      <h5 class="mb-1">{{ $t('shell.menu.leadsSettings') }}</h5>
      <p class="mb-0">{{ $t('leadSettings.description') }}</p>
    </div>

    <div
      v-if="!canRead"
      class="alert alert-warning"
      data-testid="settings-no-permission"
      role="alert"
    >
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadSettings.noPermission') }}
    </div>

    <template v-else>
      <div class="alert alert-info" data-testid="settings-no-lead-dict" role="status">
        <i class="bi bi-info-circle me-2"></i>{{ $t('leadSettings.noLeadDict') }}
      </div>

      <div
        v-if="errorText"
        class="alert alert-danger d-flex align-items-center gap-2"
        data-testid="settings-error"
        role="alert"
      >
        <i class="bi bi-x-circle"></i>
        <span class="flex-grow-1">{{ errorText }}</span>
        <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
      </div>

      <Spin :spinning="loading">
        <div class="card oms-card">
          <div class="card-body">
            <h6 class="mb-3">{{ $t('leadSettings.companyTitle') }}</h6>
            <div class="row g-3">
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.companyName') }}</div>
                <div class="fw-semibold">{{ displayText(data?.companyName) }}</div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.contactPhone') }}</div>
                <div class="fw-semibold">{{ displayText(data?.contactPhone) }}</div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.address') }}</div>
                <div class="fw-semibold">{{ displayText(data?.address) }}</div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.version') }}</div>
                <div class="fw-semibold">{{ settingsVersionText(settings) }}</div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.updatedAt') }}</div>
                <div class="fw-semibold">
                  {{ settings?.updatedAt ? formatDateTime(settings.updatedAt) : '—' }}
                </div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.selfApproval') }}</div>
                <div class="fw-semibold">
                  <Tag :color="approval.selfApproval ? 'green' : 'default'">
                    {{
                      approval.selfApproval
                        ? $t('leadSettings.enabled')
                        : $t('leadSettings.disabled')
                    }}
                  </Tag>
                </div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.minApprovalSteps') }}</div>
                <div class="fw-semibold">{{ approval.minApprovalSteps }}</div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.attachmentTitle') }}</div>
                <div class="fw-semibold">
                  {{ $t('leadSettings.attachmentMaxEntity', { count: attachment.maxPerEntity }) }}
                </div>
              </div>
              <div class="col-12 col-md-4">
                <div class="text-muted small">{{ $t('leadSettings.attachmentMaxBytes') }}</div>
                <div class="fw-semibold">{{ formatBytes(attachment.maxBytes) }}</div>
              </div>
              <div class="col-12">
                <div class="text-muted small">{{ $t('leadSettings.attachmentAllowedTypes') }}</div>
                <div class="fw-semibold">
                  {{ attachment.allowedTypes.join(', ') }}
                  <Tag v-if="attachment.isDefault" class="ms-2">
{{
                    $t('leadSettings.isDefault')
                  }}
</Tag>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="row g-3 mt-1">
          <div class="col-12 col-xl-4">
            <div class="card oms-card h-100">
              <div class="card-body">
                <h6 class="mb-3">{{ $t('leadSettings.supplierTypesTitle') }}</h6>
                <div v-if="supplierRows.length === 0" class="text-muted small">
                  {{ $t('leadSettings.empty') }}
                </div>
                <div v-else class="d-flex flex-wrap gap-2">
                  <Tag v-for="row in supplierRows" :key="row.key">{{ row.label }}</Tag>
                </div>
              </div>
            </div>
          </div>
          <div class="col-12 col-xl-4">
            <div class="card oms-card h-100">
              <div class="card-body">
                <h6 class="mb-3">{{ $t('leadSettings.paymentMethodsTitle') }}</h6>
                <div v-if="paymentRows.length === 0" class="text-muted small">
                  {{ $t('leadSettings.empty') }}
                </div>
                <div v-else class="d-flex flex-wrap gap-2">
                  <Tag v-for="row in paymentRows" :key="row.key">{{ row.label }}</Tag>
                </div>
              </div>
            </div>
          </div>
          <div class="col-12 col-xl-4">
            <div class="card oms-card h-100">
              <div class="card-body">
                <h6 class="mb-3">{{ $t('leadSettings.businessDictTitle') }}</h6>
                <div v-if="dictRows.length === 0" class="text-muted small">
                  {{ $t('leadSettings.empty') }}
                </div>
                <div v-else class="d-flex flex-wrap gap-2">
                  <Tag v-for="row in dictRows" :key="row.key">{{ row.label }}（{{ row.key }}）</Tag>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Spin>
    </template>
  </div>
</template>
