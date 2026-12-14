<script lang="ts" setup>
import type { LeadSettings, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, InputNumber, message, Select, SelectOption, Switch, Tag } from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { formatDateTime } from '#/lib/format';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import CrmPageHeader from '../crm-page-header.vue';
import {
  LEAD_SETTINGS_DEFAULTS,
  LEAD_SETTINGS_LIMITS,
  leadSettingsForm,
  leadSettingsPayload,
  recycleRuleRows,
  sameLeadSettings,
  stageConfigRows,
} from './lead-settings-config';

/**
 * CRM 设置（目标站 leads_settings 的内容区）：公海设置 + 阶段管理。
 *
 * 公海设置是真正的读写链路：GET /api/leads/settings（rpc/get_lead_settings）
 * 读 public.lead_settings，PUT /api/leads/settings（rpc/update_lead_settings）落库；
 * 服务端 recycle_stale_leads 按这张表的 auto_recycle_days / recycle_rule 跑批，
 * 所以「保存」之后回收行为真的会变。
 *
 * 保存流程是「写 → 回读 → 比对」：PUT 只说明服务端收下了，回读 GET 才证明落库的值
 * 与提交的一致；不一致就明确报出来，不用本地状态假装成功。
 */
defineOptions({ name: 'CrmLeadsSettings' });

const authStore = useAuthStore();

const loading = ref(true);
const saving = ref(false);
const errorText = ref('');

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORDER_READ));
const canWrite = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));

const limits = LEAD_SETTINGS_LIMITS;
const ruleRows = recycleRuleRows();
const stageRows = stageConfigRows();

const form = reactive({ ...LEAD_SETTINGS_DEFAULTS });
const saved = ref({ ...LEAD_SETTINGS_DEFAULTS });
const meta = ref<{ updatedAt: null | string; updatedByName: null | string }>({
  updatedAt: null,
  updatedByName: null,
});

const dirty = computed(() => !sameLeadSettings(form, saved.value));

function applySettings(settings: LeadSettings) {
  const next = leadSettingsForm(settings);
  Object.assign(form, next);
  saved.value = next;
  meta.value = {
    updatedAt: settings.updatedAt ?? null,
    updatedByName: settings.updatedByName ?? null,
  };
}

async function load() {
  if (!canRead.value) {
    loading.value = false;
    return;
  }
  loading.value = true;
  errorText.value = '';
  try {
    const settings = await authStore.api.call('getLeadSettings');
    applySettings(settings);
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('leadSettings.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (!canWrite.value) {
    message.warning($t('leadSettings.saveNoPermission'));
    return;
  }
  saving.value = true;
  try {
    const payload = leadSettingsPayload(form);
    await authStore.api.call('updateLeadSettings', { body: payload });
    const reread = await authStore.api.call('getLeadSettings');
    applySettings(reread);
    if (!sameLeadSettings(leadSettingsForm(reread), payload)) {
      message.warning($t('leadSettings.readBackMismatch'));
      return;
    }
    message.success($t('leadSettings.saved'));
  } catch (error) {
    message.error(error instanceof ApiClientError ? error.message : $t('leadSettings.saveFailed'));
  } finally {
    saving.value = false;
  }
}

function resetForm() {
  Object.assign(form, saved.value);
}

function onRuleChange(value: unknown) {
  form.recycleRule = value === 'manual' ? 'manual' : 'auto';
}

onMounted(load);
</script>

<template>
  <div class="target-page lead-settings-page">
    <CrmPageHeader
      :subtitle="$t('leadSettings.settingsSubtitle')"
      :title="$t('shell.menu.leadsSettings')"
    />

    <div
      v-if="!canRead"
      class="alert alert-warning"
      data-testid="settings-no-permission"
      role="alert"
    >
      <i class="bi bi-exclamation-triangle me-2"></i>{{ $t('leadSettings.noPermission') }}
    </div>

    <template v-else>
      <div v-if="errorText" class="alert alert-danger" data-testid="settings-error" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-x-circle"></i>
          <span class="flex-grow-1">{{ errorText }}</span>
          <Button size="small" @click="load">{{ $t('common.reload') }}</Button>
        </div>
      </div>

      <div class="row g-3">
        <div class="col-12 col-xl-4">
          <div class="card oms-card h-100" data-testid="crm-settings-pool">
            <div class="card-body">
              <div class="d-flex align-items-center mb-3">
                <h6 class="mb-0">{{ $t('leadSettings.poolTitle') }}</h6>
                <Tag v-if="!canWrite" class="ms-2" data-testid="settings-readonly-tag">
                  {{ $t('leadSettings.readOnly') }}
                </Tag>
              </div>

              <label class="form-label small text-muted mb-1" for="pool-timeout-days">
                {{ $t('leadSettings.poolTimeoutLabel') }}
              </label>
              <div class="d-flex align-items-center gap-2">
                <InputNumber
                  id="pool-timeout-days"
                  v-model:value="form.autoRecycleDays"
                  :disabled="!canWrite"
                  :max="limits.autoRecycleDays.max"
                  :min="limits.autoRecycleDays.min"
                  data-testid="settings-auto-recycle-days"
                  style="width: 120px"
                />
                <span class="text-muted small">{{ $t('leadSettings.daysUnit') }}</span>
              </div>
              <div class="text-muted small mt-2">{{ $t('leadSettings.poolTimeoutHint') }}</div>

              <label class="form-label small text-muted mb-1 mt-3" for="pool-recycle-rule">
                {{ $t('leadSettings.recycleRuleLabel') }}
              </label>
              <Select
                id="pool-recycle-rule"
                :disabled="!canWrite"
                :value="form.recycleRule"
                data-testid="settings-recycle-rule"
                style="width: 100%"
                @change="onRuleChange"
              >
                <SelectOption v-for="row in ruleRows" :key="row.rule" :value="row.rule">
                  {{ $t(row.labelKey) }}
                </SelectOption>
              </Select>
              <div class="text-muted small mt-2">{{ $t('leadSettings.recycleRuleHint') }}</div>

              <label class="form-label small text-muted mb-1 mt-3" for="lead-assign-limit">
                {{ $t('leadSettings.assignLimitLabel') }}
              </label>
              <div class="d-flex align-items-center gap-2">
                <InputNumber
                  id="lead-assign-limit"
                  v-model:value="form.assignLimit"
                  :disabled="!canWrite"
                  :max="limits.assignLimit.max"
                  :min="limits.assignLimit.min"
                  data-testid="settings-assign-limit"
                  style="width: 120px"
                />
                <span class="text-muted small">{{ $t('leadSettings.assignLimitUnit') }}</span>
              </div>
              <div class="text-muted small mt-2">{{ $t('leadSettings.assignLimitHint') }}</div>

              <div class="d-flex align-items-center gap-2 mt-3">
                <Switch
                  v-model:checked="form.allowDuplicatePhone"
                  :disabled="!canWrite"
                  data-testid="settings-allow-duplicate-phone"
                />
                <span class="small">{{ $t('leadSettings.allowDuplicatePhoneLabel') }}</span>
              </div>
              <div class="text-muted small mt-1">
                {{ $t('leadSettings.allowDuplicatePhoneHint') }}
              </div>

              <div
                v-if="meta.updatedAt || meta.updatedByName"
                class="text-muted small mt-3"
                data-testid="settings-updated-meta"
              >
                {{ $t('leadSettings.updatedAt') }}：{{ formatDateTime(meta.updatedAt ?? '') }}
                <span v-if="meta.updatedByName">
                  · {{ $t('leadSettings.updatedBy') }}：{{ meta.updatedByName }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div class="col-12 col-xl-8">
          <div class="card oms-card h-100" data-testid="crm-settings-stages">
            <div class="card-body">
              <div class="d-flex align-items-center mb-1">
                <h6 class="mb-0">{{ $t('leadSettings.stageTitle') }}</h6>
              </div>
              <div class="text-muted small mb-3">{{ $t('leadSettings.stageHint') }}</div>

              <div class="d-flex flex-column gap-2">
                <div
                  v-for="row in stageRows"
                  :key="row.stage"
                  class="d-flex align-items-center gap-2 border rounded px-3 py-2"
                  :data-testid="`crm-settings-stage-${row.stage}`"
                >
                  <span class="text-muted small" style="width: 18px">{{ row.index }}</span>
                  <span
                    class="d-inline-block rounded-circle"
                    :style="{ background: row.color, height: '10px', width: '10px' }"
                  ></span>
                  <span class="fw-semibold">{{ $t(row.labelKey) }}</span>
                  <Tag v-if="row.isWon" class="ms-1" color="green">
                    {{ $t('leadSettings.won') }}
                  </Tag>
                  <Tag v-if="row.isLost" class="ms-1" color="red">
                    {{ $t('leadSettings.lost') }}
                  </Tag>
                  <i class="bi bi-lock ms-auto text-muted small"></i>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="col-12">
          <div class="d-flex flex-wrap align-items-center gap-2">
            <Button
              :disabled="!canWrite || !dirty"
              :loading="saving"
              data-testid="settings-save"
              type="primary"
              @click="save"
            >
              {{ $t('leadSettings.save') }}
            </Button>
            <Button
              :disabled="!canWrite || !dirty"
              data-testid="settings-reset"
              @click="resetForm"
            >
              {{ $t('leadSettings.reset') }}
            </Button>
            <span v-if="loading" class="text-muted small">{{ $t('common.loading') }}</span>
            <span v-else-if="!canWrite" class="text-muted small" data-testid="settings-save-hint">
              {{ $t('leadSettings.saveNoPermission') }}
            </span>
            <span v-else-if="dirty" class="text-muted small">{{ $t('leadSettings.dirtyHint') }}</span>
            <span v-else class="text-muted small">{{ $t('leadSettings.savedHint') }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
