import type { CompanySettings, Permission } from '@erp/contracts';

import type { ComputedRef, Ref } from 'vue';

import { computed, reactive, ref } from 'vue';

import { authorizationForRole, PERMISSIONS } from '@erp/contracts';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  emptySettingsForm,
  type SettingsForm,
  settingsFormOf,
  settingsPayloadOf,
} from './settings-form';

/**
 * 设置页的读写组合式：八个设置路由共用一份配置、一个版本号。
 *
 * 契约事实：整份配置只有 updateCompanySettings({ confirmed, data, expectedVersion }) 一个写入口，
 * 整份 data 覆盖写入；收款方式另有 updatePaymentMethods({ expectedVersion, paymentMethods })。
 * confirmed=false 时后端会对「关闭操作密码」这类敏感变更返回 400 + details.field=confirmed，
 * 界面据此弹二次确认，确认后以 confirmed=true 重放同一个请求。
 */
export type SettingsSaveOutcome =
  | { kind: 'conflict'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'saved' }
  | { kind: 'sensitive' };

export function isSensitiveChange(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  const details = error.details as null | undefined | { field?: string };
  return error.status === 400 && details?.field === 'confirmed';
}

/**
 * 操作密码不对/没带：后端在「操作密码已启用」时校验敏感写入，返回
 * 400 + details.field=operationPassword。要单独给文案，否则用户只看到一句泛化的保存失败。
 */
export function isOperationPasswordRejected(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  const details = error.details as null | undefined | { field?: string };
  return error.status === 400 && details?.field === 'operationPassword';
}

export function isVersionConflict(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  const details = error.details as null | undefined | { reason?: string };
  return error.status === 409 && details?.reason === 'VERSION_MISMATCH';
}

export interface CompanySettingsApi {
  canManage: ComputedRef<boolean>;
  canManagePayments: ComputedRef<boolean>;
  errorText: Ref<string>;
  form: SettingsForm;
  load: () => Promise<void>;
  loading: Ref<boolean>;
  savePaymentMethods: () => Promise<SettingsSaveOutcome>;
  saveSettings: (options?: { confirmed?: boolean }) => Promise<SettingsSaveOutcome>;
  saving: Ref<boolean>;
  version: Ref<number>;
}

export function useCompanySettings(): CompanySettingsApi {
  const authStore = useAuthStore();

  const permissions = computed<readonly Permission[]>(() => {
    const role = authStore.currentOrganization?.role;
    return role ? authorizationForRole(role).permissions : [];
  });
  const canManage = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));
  const canManagePayments = computed(
    () => canManage.value || permissions.value.includes(PERMISSIONS.FINANCE_WRITE),
  );

  const form = reactive<SettingsForm>(emptySettingsForm());
  const loading = ref(true);
  const saving = ref(false);
  const version = ref(0);
  const errorText = ref('');

  /** 服务端响应 → 表单；保存成功后同样回填，版本号跟着前进。 */
  function fill(settings: CompanySettings | null | undefined): void {
    Object.assign(form, settingsFormOf(settings));
    version.value = settings?.version ?? 0;
  }

  async function load(): Promise<void> {
    loading.value = true;
    errorText.value = '';
    try {
      fill(await authStore.api.call('getCompanySettings'));
    } catch (error_) {
      errorText.value =
        error_ instanceof ApiClientError ? error_.message : $t('settings-pages.common.loadFailed');
    } finally {
      loading.value = false;
    }
  }

  /** 统一把失败分成敏感变更 / 版本冲突 / 普通失败，调用方只处理结论。 */
  async function run(request: () => Promise<void>): Promise<SettingsSaveOutcome> {
    if (saving.value) return { kind: 'error', message: '' };
    saving.value = true;
    errorText.value = '';
    try {
      await request();
      return { kind: 'saved' };
    } catch (error_) {
      if (isSensitiveChange(error_)) return { kind: 'sensitive' };
      if (isOperationPasswordRejected(error_)) {
        return { kind: 'error', message: $t('settings-pages.operation.passwordRequired') };
      }
      if (isVersionConflict(error_)) {
        return { kind: 'conflict', message: $t('settings-pages.common.versionConflict') };
      }
      return {
        kind: 'error',
        message:
          error_ instanceof ApiClientError ? error_.message : $t('settings-pages.common.saveFailed'),
      };
    } finally {
      saving.value = false;
    }
  }

  async function saveSettings(options: { confirmed?: boolean } = {}): Promise<SettingsSaveOutcome> {
    return run(async () => {
      const operationPassword = form.operationPassword.trim();
      const saved = await authStore.api.call('updateCompanySettings', {
        body: {
          confirmed: options.confirmed ?? false,
          data: settingsPayloadOf(form),
          expectedVersion: version.value,
          // 只在本次请求里出现一次：后端用它校验敏感写入，不落库。
          ...(operationPassword ? { operationPassword } : {}),
        },
      });
      fill(saved);
      form.operationPassword = '';
    });
  }

  async function savePaymentMethods(): Promise<SettingsSaveOutcome> {
    return run(async () => {
      const saved = await authStore.api.call('updatePaymentMethods', {
        body: {
          expectedVersion: version.value,
          paymentMethods: settingsPayloadOf(form).paymentMethods,
        },
      });
      fill(saved);
    });
  }

  return {
    canManage,
    canManagePayments,
    errorText,
    form,
    load,
    loading,
    savePaymentMethods,
    saveSettings,
    saving,
    version,
  };
}
