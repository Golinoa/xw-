<script lang="ts" setup>
import type { Permission } from '@erp/contracts';

import { computed } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import { Button, InputNumber, Tag, Tooltip } from 'ant-design-vue';

import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import CrmPageHeader from '../crm-page-header.vue';
import { poolTimeoutView, stageConfigRows } from './lead-settings-config';

/**
 * CRM 设置（目标站 leads_settings 的内容区）：公海设置 + 阶段管理。
 *
 * 契约事实：后端没有 updateLeadSettings / createLeadStage / deleteLeadStage 端点，
 * 公海超时天数是服务端常量 LEAD_RECYCLE_DAYS，阶段表是 leadStageSchema 的封闭枚举。
 * 所以本页按真实值只读呈现（输入框、按钮按目标站布局摆好但禁用），
 * 不用假数据冒充「可保存」，缺口写在页面底部与 parity 文档里。
 */
defineOptions({ name: 'CrmLeadsSettings' });

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canRead = computed(() => permissions.value.includes(PERMISSIONS.ORGANIZATION_READ));

const poolTimeout = poolTimeoutView();
const stageRows = stageConfigRows();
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

    <div v-else class="row g-3">
      <div class="col-12 col-xl-4">
        <div class="card oms-card h-100" data-testid="crm-settings-pool">
          <div class="card-body">
            <div class="d-flex align-items-center mb-3">
              <h6 class="mb-0">{{ $t('leadSettings.poolTitle') }}</h6>
              <Tag class="ms-2" data-testid="settings-readonly-tag">
                {{ $t('leadSettings.readOnly') }}
              </Tag>
            </div>

            <label class="form-label small text-muted mb-1" for="pool-timeout-days">
              {{ $t('leadSettings.poolTimeoutLabel') }}
            </label>
            <div class="d-flex align-items-center gap-2">
              <InputNumber
                id="pool-timeout-days"
                :disabled="!poolTimeout.editable"
                :max="365"
                :min="1"
                :value="poolTimeout.days"
                style="width: 120px"
              />
              <span class="text-muted small">{{ $t('leadSettings.daysUnit') }}</span>
            </div>
            <div class="text-muted small mt-2">{{ $t('leadSettings.poolTimeoutHint') }}</div>
          </div>
        </div>
      </div>

      <div class="col-12 col-xl-8">
        <div class="card oms-card h-100" data-testid="crm-settings-stages">
          <div class="card-body">
            <div class="d-flex align-items-center mb-1">
              <h6 class="mb-0">{{ $t('leadSettings.stageTitle') }}</h6>
              <Tooltip :title="$t('leadSettings.gapNote')">
                <Button class="ms-auto" disabled size="small">
                  <i class="bi bi-plus-lg me-1"></i>{{ $t('leadSettings.addStage') }}
                </Button>
              </Tooltip>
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
                <Tooltip :title="$t('leadSettings.gapNote')">
                  <Button class="ms-auto" danger disabled size="small" type="text">
                    <i class="bi bi-trash"></i>
                  </Button>
                </Tooltip>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="col-12">
        <div class="d-flex flex-wrap align-items-center gap-2">
          <Tooltip :title="$t('leadSettings.gapNote')">
            <Button disabled type="primary">{{ $t('leadSettings.save') }}</Button>
          </Tooltip>
          <span class="text-muted small" data-testid="settings-readonly-gap">
            {{ $t('leadSettings.gapNote') }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
