<script lang="ts" setup>
import type { CompanySettings, CompanySettingsData, Permission } from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { Page } from '@vben/common-ui';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Alert,
  Button,
  Card,
  Checkbox,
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
  clearColumns,
  describeOrderSettings,
  mergeOrderSettings,
  moveColumn,
  ORDER_COLUMN_LABELS,
  orderSettingsOf,
  selectAllColumns,
  STANDARD_ORDER_COLUMN_KEYS,
  TOUR_ORDER_COLUMN_KEYS,
  toggleColumn,
  type ColumnDirection,
  type OrderSettings,
  versionConflictMessage,
} from './order-settings-display';

/**
 * 订单设置：默认订单类型、定金、订单使用方式、满额自动锁团、两组列表列配置。
 * 保存走 updateCompanySettings：body 是 { data, expectedVersion, confirmed }，
 * 整份 data 覆盖，所以必须先读现有 data、只改 orderRules 再整体提交。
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
const autoLockRunning = ref(false);
const errorText = ref('');
const version = ref(0);
const settingsData = ref<CompanySettingsData>({});

const form = reactive<OrderSettings>({
  defaultOrderType: 'active',
  requireDeposit: false,
  businessMode: 'both',
  autoLockOnComplete: false,
  standardColumns: [...STANDARD_ORDER_COLUMN_KEYS],
  tourColumns: [...TOUR_ORDER_COLUMN_KEYS],
});

const summary = computed(() => describeOrderSettings(form));

function columnLabel(key: string): string {
  return ORDER_COLUMN_LABELS[key] ?? key;
}

function fill(settings: CompanySettings): void {
  version.value = settings.version;
  settingsData.value = { ...settings.data };
  const rules = orderSettingsOf(settings.data);
  form.defaultOrderType = rules.defaultOrderType;
  form.requireDeposit = rules.requireDeposit;
  form.businessMode = rules.businessMode;
  form.autoLockOnComplete = rules.autoLockOnComplete;
  form.standardColumns = [...rules.standardColumns];
  form.tourColumns = [...rules.tourColumns];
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
    const data = mergeOrderSettings(settingsData.value, {
      defaultOrderType: form.defaultOrderType,
      requireDeposit: form.requireDeposit,
      businessMode: form.businessMode,
      autoLockOnComplete: form.autoLockOnComplete,
      standardColumns: form.standardColumns,
      tourColumns: form.tourColumns,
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

async function runAutoLock(): Promise<void> {
  if (autoLockRunning.value) return;
  autoLockRunning.value = true;
  errorText.value = '';
  try {
    const result = await authStore.api.call('autoLockOrders', { body: {} });
    message.success($t('settings-pages.order.autoLockRunDone', { count: result.lockedCount }));
  } catch (error_) {
    errorText.value =
      error_ instanceof ApiClientError ? error_.message : $t('settings-pages.order.saveFailed');
  } finally {
    autoLockRunning.value = false;
  }
}

function toggleStandard(key: string): void {
  form.standardColumns = toggleColumn(form.standardColumns, key);
}

function toggleTour(key: string): void {
  form.tourColumns = toggleColumn(form.tourColumns, key);
}

function moveStandard(key: string, direction: ColumnDirection): void {
  form.standardColumns = moveColumn(form.standardColumns, key, direction);
}

function moveTour(key: string, direction: ColumnDirection): void {
  form.tourColumns = moveColumn(form.tourColumns, key, direction);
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

        <div class="mb-4 flex items-center gap-3">
          <Switch v-model:checked="form.requireDeposit" :disabled="!canManage" />
          <span>{{ $t('settings-pages.order.requireDeposit') }}</span>
        </div>

        <div class="mb-4 flex items-center gap-3">
          <span class="w-40">{{ $t('settings-pages.order.businessMode') }}</span>
          <Select v-model:value="form.businessMode" class="w-56" :disabled="!canManage">
            <SelectOption value="standard">{{ $t('settings-pages.order.businessModeStandard') }}</SelectOption>
            <SelectOption value="local_tour">{{ $t('settings-pages.order.businessModeLocalTour') }}</SelectOption>
            <SelectOption value="both">{{ $t('settings-pages.order.businessModeBoth') }}</SelectOption>
          </Select>
        </div>

        <div class="mb-2 flex items-center gap-3">
          <Switch v-model:checked="form.autoLockOnComplete" :disabled="!canManage" />
          <span>{{ $t('settings-pages.order.autoLockOnComplete') }}</span>
        </div>
        <p class="mb-4 text-xs text-muted-foreground">
          {{ $t('settings-pages.order.autoLockHint') }}
        </p>

        <div class="mb-6 grid gap-4 md:grid-cols-2">
          <div data-testid="order-settings-standard-columns">
            <div class="mb-2 flex items-center justify-between gap-2">
              <span class="font-medium">{{ $t('settings-pages.order.standardColumns') }}</span>
              <span class="flex gap-2">
                <Button
                  size="small"
                  :disabled="!canManage"
                  @click="form.standardColumns = selectAllColumns(STANDARD_ORDER_COLUMN_KEYS)"
                >
                  {{ $t('settings-pages.order.selectAllColumns') }}
                </Button>
                <Button
                  size="small"
                  :disabled="!canManage"
                  @click="form.standardColumns = clearColumns()"
                >
                  {{ $t('settings-pages.order.clearColumns') }}
                </Button>
              </span>
            </div>
            <p class="mb-2 text-xs text-muted-foreground">
              {{ $t('settings-pages.order.columnsHint') }}
            </p>
            <div
              v-for="column in STANDARD_ORDER_COLUMN_KEYS"
              :key="column"
              class="mb-1 flex items-center justify-between gap-2 rounded border border-border px-2 py-1"
            >
              <Checkbox
                :checked="form.standardColumns.includes(column)"
                :disabled="!canManage"
                @change="toggleStandard(column)"
              >
                {{ columnLabel(column) }}
              </Checkbox>
              <span class="flex gap-1">
                <Button
                  size="small"
                  :disabled="!canManage"
                  :title="$t('settings-pages.order.moveUp')"
                  @click="moveStandard(column, 'up')"
                >
                  ↑
                </Button>
                <Button
                  size="small"
                  :disabled="!canManage"
                  :title="$t('settings-pages.order.moveDown')"
                  @click="moveStandard(column, 'down')"
                >
                  ↓
                </Button>
              </span>
            </div>
          </div>

          <div data-testid="order-settings-tour-columns">
            <div class="mb-2 flex items-center justify-between gap-2">
              <span class="font-medium">{{ $t('settings-pages.order.tourColumns') }}</span>
              <span class="flex gap-2">
                <Button
                  size="small"
                  :disabled="!canManage"
                  @click="form.tourColumns = selectAllColumns(TOUR_ORDER_COLUMN_KEYS)"
                >
                  {{ $t('settings-pages.order.selectAllColumns') }}
                </Button>
                <Button
                  size="small"
                  :disabled="!canManage"
                  @click="form.tourColumns = clearColumns()"
                >
                  {{ $t('settings-pages.order.clearColumns') }}
                </Button>
              </span>
            </div>
            <p class="mb-2 text-xs text-muted-foreground">
              {{ $t('settings-pages.order.columnsHint') }}
            </p>
            <div
              v-for="column in TOUR_ORDER_COLUMN_KEYS"
              :key="column"
              class="mb-1 flex items-center justify-between gap-2 rounded border border-border px-2 py-1"
            >
              <Checkbox
                :checked="form.tourColumns.includes(column)"
                :disabled="!canManage"
                @change="toggleTour(column)"
              >
                {{ columnLabel(column) }}
              </Checkbox>
              <span class="flex gap-1">
                <Button
                  size="small"
                  :disabled="!canManage"
                  :title="$t('settings-pages.order.moveUp')"
                  @click="moveTour(column, 'up')"
                >
                  ↑
                </Button>
                <Button
                  size="small"
                  :disabled="!canManage"
                  :title="$t('settings-pages.order.moveDown')"
                  @click="moveTour(column, 'down')"
                >
                  ↓
                </Button>
              </span>
            </div>
          </div>
        </div>

        <div class="mb-4 flex flex-wrap items-center gap-3">
          <Button
            data-testid="order-settings-save"
            type="primary"
            :disabled="!canManage"
            :loading="saving"
            @click="askSave"
          >
            {{ $t('settings-pages.order.save') }}
          </Button>
          <Button
            data-testid="order-settings-auto-lock-run"
            :disabled="!canManage"
            :loading="autoLockRunning"
            @click="runAutoLock"
          >
            {{ autoLockRunning ? $t('settings-pages.order.autoLockRunning') : $t('settings-pages.order.autoLockRun') }}
          </Button>
        </div>
      </Spin>
    </Card>
  </Page>
</template>
