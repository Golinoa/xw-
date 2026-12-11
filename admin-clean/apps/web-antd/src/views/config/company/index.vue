<script lang="ts" setup>
import type {
  ApprovalFlow,
  ApprovalStepPermission,
  CompanySettings,
  CompanySettingsData,
  Permission,
} from '@erp/contracts';

import { computed, onMounted, reactive, ref } from 'vue';

import { APPROVAL_STEP_PERMISSIONS, authorizationForRole, PERMISSIONS } from '@erp/contracts';
import {
  Button,
  Checkbox,
  Input,
  InputNumber,
  message,
  Modal,
  Select,
  SelectOption,
  Spin,
} from 'ant-design-vue';

import { ApiClientError } from '#/lib/api-client';
import { $t } from '#/locales';
import { useAuthStore } from '#/store';

import {
  BUSINESS_DICTIONARY_PREFIXES,
  type BusinessDictionaryGroup,
  createDictionaryGroup,
  dictionaryGroups,
  flattenDictionaryGroups,
  groupBusinessDictionary,
  type GroupedDictionary,
  updateDictionaryGroup,
} from './company-settings-display';

defineOptions({ name: 'ConfigCompany' });

/** 表单自己的形状：契约里每个字段都是可选的，界面上一律按「已填」处理，避免到处判空。 */
interface SettingsForm {
  address: string;
  attachmentPolicy: {
    allowedTypes: ('application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp')[];
    maxBytes: number;
    maxPerEntity: number;
  };
  approvalRules: { minApprovalSteps: number; selfApproval: boolean };
  /** 分组后的业务字典；保存时经 flattenDictionaryGroups 还原成契约的扁平数组。 */
  businessDictionary: GroupedDictionary[];
  companyName: string;
  contactPhone: string;
  fontSize: 'large' | 'medium' | 'small';
  orderRules: { defaultOrderType: 'active' | 'booking'; requireDeposit: boolean };
  paymentMethods: {
    customFields: { key: string; label: string; value: string }[];
    key: string;
    label: string;
  }[];
  supplierTypes: { key: string; label: string }[];
  theme: 'dark' | 'light' | 'system';
}

const authStore = useAuthStore();

const permissions = computed<readonly Permission[]>(() => {
  const role = authStore.currentOrganization?.role;
  return role ? authorizationForRole(role).permissions : [];
});
const canManage = computed(() => permissions.value.includes(PERMISSIONS.SETTINGS_MANAGE));
const canManagePayments = computed(
  () => canManage.value || permissions.value.includes(PERMISSIONS.FINANCE_WRITE),
);

const loading = ref(true);
const errorText = ref('');
const saving = ref(false);
const version = ref(0);
const confirmOpen = ref(false);
const pendingSensitiveKey = ref('');

const form = reactive<SettingsForm>({
  address: '',
  attachmentPolicy: {
    allowedTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
    maxBytes: 10 * 1024 * 1024,
    maxPerEntity: 10,
  },
  approvalRules: { minApprovalSteps: 2, selfApproval: false },
  businessDictionary: [],
  companyName: '',
  contactPhone: '',
  fontSize: 'medium',
  orderRules: { defaultOrderType: 'active', requireDeposit: false },
  paymentMethods: [],
  supplierTypes: [],
  theme: 'light',
});

function fill(settings: CompanySettings) {
  version.value = settings.version;
  const data = settings.data;
  form.companyName = data.companyName ?? '';
  form.contactPhone = data.contactPhone ?? '';
  form.address = data.address ?? '';
  form.theme = data.theme ?? 'light';
  form.fontSize = data.fontSize ?? 'medium';
  form.businessDictionary = groupBusinessDictionary(data);
  form.attachmentPolicy = {
    allowedTypes: data.attachmentPolicy?.allowedTypes
      ? [...data.attachmentPolicy.allowedTypes]
      : ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
    maxBytes: data.attachmentPolicy?.maxBytes ?? 10 * 1024 * 1024,
    maxPerEntity: data.attachmentPolicy?.maxPerEntity ?? 10,
  };
  form.supplierTypes = data.supplierTypes
    ? data.supplierTypes.map((item) => ({ ...item }))
    : [
        { key: 'driver', label: '司导' },
        { key: 'hotel', label: '酒店' },
        { key: 'ticket', label: '门票' },
        { key: 'other', label: '其他' },
      ];
  form.paymentMethods = data.paymentMethods
    ? data.paymentMethods.map((item) => ({
        ...item,
        customFields: item.customFields.map((field) => ({ ...field })),
      }))
    : [];
  form.approvalRules = {
    minApprovalSteps: data.approvalRules?.minApprovalSteps ?? 2,
    selfApproval: data.approvalRules?.selfApproval ?? false,
  };
  form.orderRules = {
    defaultOrderType: data.orderRules?.defaultOrderType ?? 'active',
    requireDeposit: data.orderRules?.requireDeposit ?? false,
  };
}

async function load() {
  loading.value = true;
  errorText.value = '';
  try {
    fill(await authStore.api.call('getCompanySettings'));
  } catch (error) {
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('shell.companySettings.loadFailed');
  } finally {
    loading.value = false;
  }
}

function payload(): CompanySettingsData {
  // 空字典项在契约里非法（key/label 都必须非空），提交前就地剔掉，不让用户先删空行才能保存。
  const dictionary = flattenDictionaryGroups(form.businessDictionary);
  return {
    address: form.address.trim() || undefined,
    approvalRules: form.approvalRules,
    attachmentPolicy: form.attachmentPolicy,
    businessDictionary: dictionary.length > 0 ? dictionary : undefined,
    companyName: form.companyName.trim() || undefined,
    contactPhone: form.contactPhone.trim() || undefined,
    fontSize: form.fontSize,
    orderRules: form.orderRules,
    paymentMethods: form.paymentMethods.filter((item) => item.key && item.label),
    supplierTypes: form.supplierTypes.filter((item) => item.key && item.label),
    theme: form.theme,
  };
}

async function savePaymentMethods() {
  saving.value = true;
  errorText.value = '';
  try {
    fill(
      await authStore.api.call('updatePaymentMethods', {
        body: {
          expectedVersion: version.value,
          paymentMethods: form.paymentMethods.filter((item) => item.key && item.label),
        },
      }),
    );
    message.success($t('shell.companySettings.saved'));
  } catch (error) {
    errorText.value = isVersionConflict(error)
      ? $t('shell.companySettings.versionConflict')
      : (error instanceof ApiClientError
        ? error.message
        : $t('shell.companySettings.saveFailed'));
  } finally {
    saving.value = false;
  }
}

/** 与后端 details.reason 对齐；错误文案被 ErrorCode 映射后只剩通用中文，必须读 details。 */
function isVersionConflict(error: unknown): boolean {
  if (!(error instanceof ApiClientError) || error.status !== 409) return false;
  const details = error.details as null | undefined | { reason?: string };
  return details?.reason === 'VERSION_MISMATCH';
}

async function save(confirmed = false) {
  saving.value = true;
  errorText.value = '';
  try {
    fill(
      await authStore.api.call('updateCompanySettings', {
        body: { confirmed, data: payload(), expectedVersion: version.value },
      }),
    );
    message.success($t('shell.companySettings.saved'));
  } catch (error) {
    /**
     * 改审批/订单规则要求二次确认，服务端回 400 + `details.field === 'confirmed'`。
     * 只能靠 `details` 判定：`message` 已被错误码映射成通用中文文案，
     * 按文案匹配永远不命中（旧前端就是这么写的，于是这个改法从来存不进去）。
     */
    const details = (error instanceof ApiClientError ? error.details : null) as
      null | undefined | { field?: string };
    if (error instanceof ApiClientError && error.status === 400 && details?.field === 'confirmed') {
      pendingSensitiveKey.value = $t('shell.companySettings.sensitiveKeys');
      confirmOpen.value = true;
      return;
    }
    if (isVersionConflict(error)) {
      errorText.value = $t('shell.companySettings.versionConflict');
      return;
    }
    errorText.value =
      error instanceof ApiClientError ? error.message : $t('shell.companySettings.saveFailed');
  } finally {
    saving.value = false;
  }
}

const dictionaryLabels: Record<BusinessDictionaryGroup, string> = {
  routeType: $t('shell.companySettings.dictionaryRouteType'),
  customerSource: $t('shell.companySettings.dictionaryCustomerSource'),
  departureCity: $t('shell.companySettings.dictionaryDepartureCity'),
  other: $t('shell.companySettings.dictionaryOther'),
};

const DICTIONARY_GROUPS = dictionaryGroups();

function rowsForGroup(group: BusinessDictionaryGroup): GroupedDictionary[] {
  return form.businessDictionary.filter((row) => row.group === group);
}

function addDictionaryItem(group: BusinessDictionaryGroup) {
  form.businessDictionary = [...form.businessDictionary, createDictionaryGroup(group)];
}

function removeDictionaryItem(group: BusinessDictionaryGroup, index: number) {
  let groupIndex = -1;
  form.businessDictionary = form.businessDictionary.filter((row) => {
    if (row.group !== group) return true;
    groupIndex += 1;
    return groupIndex !== index;
  });
}

function updateDictionaryValue(target: GroupedDictionary, value: string) {
  form.businessDictionary = form.businessDictionary.map((row) =>
    row === target ? updateDictionaryGroup(row, { value }) : row,
  );
}

function updateDictionaryLabel(target: GroupedDictionary, label: string) {
  form.businessDictionary = form.businessDictionary.map((row) =>
    row === target ? updateDictionaryGroup(row, { label }) : row,
  );
}

/** 展示前缀常量，让运维知道输入框里填的是哪一类键。 */
function prefixOf(group: BusinessDictionaryGroup): string {
  return group === 'other' ? '' : BUSINESS_DICTIONARY_PREFIXES[group];
}

/**
 * 审批流（R-APPROVAL-01）单独一块：
 * 它没有版本号语义，走 `set_approval_flow` 覆盖写，跟配置的乐观锁不是一回事。
 */
const flow = reactive<ApprovalFlow>({
  allowSelfApproval: false,
  allowWithdraw: true,
  steps: [{ permission: 'finance.approve', step: 1 }],
});
const flowLoading = ref(true);
const flowSaving = ref(false);
const flowError = ref('');

const APPROVAL_PERMISSION_LABELS: Record<ApprovalStepPermission, string> = {
  'finance.approve': $t('shell.companySettings.permissionFinanceApprove'),
  'finance.write': $t('shell.companySettings.permissionFinanceWrite'),
  'settings.manage': $t('shell.companySettings.permissionSettingsManage'),
};

async function loadFlow() {
  flowLoading.value = true;
  flowError.value = '';
  try {
    const current = await authStore.api.call('getApprovalFlow');
    flow.steps = current.steps.map((step) => ({ ...step }));
    flow.allowSelfApproval = current.allowSelfApproval;
    flow.allowWithdraw = current.allowWithdraw;
  } catch (error) {
    flowError.value =
      error instanceof ApiClientError ? error.message : $t('shell.companySettings.flowLoadFailed');
  } finally {
    flowLoading.value = false;
  }
}

/** 级次必须从 1 连续编号，所以增删后统一重排，不让用户自己填数字。 */
function renumber() {
  flow.steps = flow.steps.map((step, index) => ({ ...step, step: index + 1 }));
}

function addFlowStep() {
  if (flow.steps.length >= 3) return;
  flow.steps = [...flow.steps, { permission: 'settings.manage', step: flow.steps.length + 1 }];
  renumber();
}

function removeFlowStep(index: number) {
  if (flow.steps.length <= 1) return;
  flow.steps = flow.steps.filter((_, position) => position !== index);
  renumber();
}

async function saveFlow() {
  flowSaving.value = true;
  flowError.value = '';
  try {
    const saved = await authStore.api.call('updateApprovalFlow', {
      body: {
        allowSelfApproval: flow.allowSelfApproval,
        allowWithdraw: flow.allowWithdraw,
        steps: flow.steps.map((step) => ({ ...step })),
      },
    });
    flow.steps = saved.steps.map((step) => ({ ...step }));
    flow.allowSelfApproval = saved.allowSelfApproval;
    flow.allowWithdraw = saved.allowWithdraw;
    message.success($t('shell.companySettings.flowSaved'));
  } catch (error) {
    flowError.value =
      error instanceof ApiClientError ? error.message : $t('shell.companySettings.flowSaveFailed');
  } finally {
    flowSaving.value = false;
  }
}

function confirmSave() {
  confirmOpen.value = false;
  void save(true);
}

onMounted(async () => {
  await Promise.all([load(), loadFlow()]);
});
</script>

<template>
  <div class="target-page company-settings-page">
    <div class="ov-page-title">
      <span class="ov-page-title-icon"><i class="bi bi-buildings"></i></span>
      <div>
        <h5>{{ $t('shell.menu.companySettings') }}</h5>
        <p>{{ $t('shell.companySettings.description') }}</p>
      </div>
    </div>

    <div class="card oms-card">
      <div class="card-body">
        <p class="text-muted small mb-1">
          {{ $t('shell.companySettings.versionNote', { version }) }}
        </p>
        <p v-if="errorText" class="text-danger small mb-3" role="alert">{{ errorText }}</p>

        <Spin :spinning="loading">
          <h6 class="mb-3">{{ $t('shell.companySettings.sectionTitle') }}</h6>

          <div class="row g-3">
            <div class="col-12 col-xl-6">
              <label class="form-label small text-muted mb-1" for="company-name">
                {{ $t('shell.companySettings.companyName') }}
              </label>
              <Input
                id="company-name"
                v-model:value="form.companyName"
                :disabled="!canManage"
                :maxlength="80"
              />
            </div>
            <div class="col-12 col-xl-6">
              <label class="form-label small text-muted mb-1" for="contact-phone">
                {{ $t('shell.companySettings.contactPhone') }}
              </label>
              <Input
                id="contact-phone"
                v-model:value="form.contactPhone"
                :disabled="!canManage"
                :maxlength="20"
              />
            </div>
            <div class="col-12">
              <label class="form-label small text-muted mb-1" for="company-address">
                {{ $t('shell.companySettings.address') }}
              </label>
              <Input
                id="company-address"
                v-model:value="form.address"
                :disabled="!canManage"
                :maxlength="200"
              />
            </div>
            <div class="col-12 col-xl-6">
              <label class="form-label small text-muted mb-1" for="company-theme">
                {{ $t('shell.companySettings.theme') }}
              </label>
              <Select
                id="company-theme"
                v-model:value="form.theme"
                class="w-100"
                :disabled="!canManage"
              >
                <SelectOption value="light">
                  {{ $t('shell.companySettings.themeLight') }}
                </SelectOption>
                <SelectOption value="dark">
                  {{ $t('shell.companySettings.themeDark') }}
                </SelectOption>
                <SelectOption value="system">
                  {{ $t('shell.companySettings.themeSystem') }}
                </SelectOption>
              </Select>
            </div>
            <div class="col-12 col-xl-6">
              <label class="form-label small text-muted mb-1" for="company-font-size">
                {{ $t('shell.companySettings.fontSize') }}
              </label>
              <Select
                id="company-font-size"
                v-model:value="form.fontSize"
                class="w-100"
                :disabled="!canManage"
              >
                <SelectOption value="small">
                  {{ $t('shell.companySettings.fontSmall') }}
                </SelectOption>
                <SelectOption value="medium">
                  {{ $t('shell.companySettings.fontMedium') }}
                </SelectOption>
                <SelectOption value="large">
                  {{ $t('shell.companySettings.fontLarge') }}
                </SelectOption>
              </Select>
            </div>
          </div>

          <hr class="my-4" />

          <h6 class="mb-2">{{ $t('shell.companySettings.dictionaryTitle') }}</h6>
          <p class="text-muted small mb-3">
            {{ $t('shell.companySettings.dictionaryHint') }}
          </p>
          <div v-for="group in DICTIONARY_GROUPS" :key="group" class="mb-3">
            <div class="d-flex align-items-center gap-2 mb-2">
              <span class="fw-medium">{{ dictionaryLabels[group] }}</span>
              <code v-if="prefixOf(group)" class="text-muted small">{{ prefixOf(group) }}</code>
            </div>
            <div
              v-for="(row, index) in rowsForGroup(group)"
              :key="row.entries[0]?.key || index"
              class="row g-2 align-items-center mb-2"
            >
              <div class="col-12 col-md-5">
                <Input
                  class="w-100"
                  :value="row.value"
                  :disabled="!canManage"
                  :placeholder="$t('shell.companySettings.dictKey')"
                  @update:value="updateDictionaryValue(row, $event)"
                />
              </div>
              <div class="col-12 col-md-5">
                <Input
                  class="w-100"
                  :value="row.entries[0]?.label ?? ''"
                  :disabled="!canManage"
                  :placeholder="$t('shell.companySettings.dictLabel')"
                  @update:value="updateDictionaryLabel(row, $event)"
                />
              </div>
              <div class="col-12 col-md-2">
                <Button v-if="canManage" danger block @click="removeDictionaryItem(group, index)">
                  {{ $t('shell.companySettings.remove') }}
                </Button>
              </div>
            </div>
            <p v-if="rowsForGroup(group).length === 0" class="text-muted small mb-2">
              {{ $t('shell.companySettings.dictionaryEmpty') }}
            </p>
            <Button v-if="canManage" size="small" @click="addDictionaryItem(group)">
              {{ $t('shell.companySettings.dictionaryAdd') }}
            </Button>
          </div>

          <hr class="my-4" />

          <h6 class="mb-3">{{ $t('shell.companySettings.attachmentPolicyTitle') }}</h6>
          <div class="row g-3">
            <div class="col-12 col-xl-6">
              <label class="form-label small text-muted mb-1">
                {{ $t('shell.companySettings.maxBytes') }}
              </label>
              <InputNumber
                v-model:value="form.attachmentPolicy.maxBytes"
                class="w-100"
                :disabled="!canManage"
                :max="26214400"
                :min="1024"
                :step="1048576"
              />
            </div>
            <div class="col-12 col-xl-6">
              <label class="form-label small text-muted mb-1">
                {{ $t('shell.companySettings.maxPerEntity') }}
              </label>
              <InputNumber
                v-model:value="form.attachmentPolicy.maxPerEntity"
                class="w-100"
                :disabled="!canManage"
                :max="50"
                :min="1"
              />
            </div>
            <div class="col-12">
              <label class="form-label small text-muted mb-1">
                {{ $t('shell.companySettings.allowedTypes') }}
              </label>
              <Select
                v-model:value="form.attachmentPolicy.allowedTypes"
                class="w-100"
                mode="multiple"
                :disabled="!canManage"
              >
                <SelectOption value="image/png">PNG</SelectOption>
                <SelectOption value="image/jpeg">JPEG</SelectOption>
                <SelectOption value="image/webp">WebP</SelectOption>
                <SelectOption value="application/pdf">PDF</SelectOption>
              </Select>
            </div>
          </div>

          <hr class="my-4" />

          <h6 class="mb-3">{{ $t('shell.companySettings.supplierTypesTitle') }}</h6>
          <div
            v-for="(item, index) in form.supplierTypes"
            :key="index"
            class="row g-2 align-items-center mb-2"
          >
            <div class="col-12 col-md-4">
              <Input
                v-model:value="item.key"
                class="w-100"
                :disabled="!canManage"
                :placeholder="$t('shell.companySettings.dictKey')"
              />
            </div>
            <div class="col-12 col-md-5">
              <Input
                v-model:value="item.label"
                class="w-100"
                :disabled="!canManage"
                :placeholder="$t('shell.companySettings.dictLabel')"
              />
            </div>
            <div class="col-12 col-md-3">
              <Button v-if="canManage" danger block @click="form.supplierTypes.splice(index, 1)">
                {{ $t('shell.companySettings.remove') }}
              </Button>
            </div>
          </div>
          <Button
            v-if="canManage"
            class="mb-2"
            size="small"
            @click="form.supplierTypes.push({ key: '', label: '' })"
          >
            {{ $t('shell.companySettings.addSupplierType') }}
          </Button>

          <hr class="my-4" />

          <h6 class="mb-3">{{ $t('shell.companySettings.paymentMethodsTitle') }}</h6>
          <div
            v-for="(method, methodIndex) in form.paymentMethods"
            :key="methodIndex"
            class="card oms-card mb-3"
          >
            <div class="card-body">
              <div class="row g-2 align-items-center mb-2">
                <div class="col-12 col-md-4">
                  <Input
                    v-model:value="method.key"
                    class="w-100"
                    :disabled="!canManagePayments"
                    :placeholder="$t('shell.companySettings.dictKey')"
                  />
                </div>
                <div class="col-12 col-md-5">
                  <Input
                    v-model:value="method.label"
                    class="w-100"
                    :disabled="!canManagePayments"
                    :placeholder="$t('shell.companySettings.dictLabel')"
                  />
                </div>
                <div class="col-12 col-md-3">
                  <Button
                    v-if="canManagePayments"
                    danger
                    block
                    @click="form.paymentMethods.splice(methodIndex, 1)"
                  >
                    {{ $t('shell.companySettings.remove') }}
                  </Button>
                </div>
              </div>
              <div
                v-for="(field, fieldIndex) in method.customFields"
                :key="fieldIndex"
                class="row g-2 align-items-center mb-2"
              >
                <div class="col-12 col-md-3">
                  <Input
                    v-model:value="field.key"
                    class="w-100"
                    :disabled="!canManagePayments"
                    :placeholder="$t('shell.companySettings.dictKey')"
                  />
                </div>
                <div class="col-12 col-md-3">
                  <Input
                    v-model:value="field.label"
                    class="w-100"
                    :disabled="!canManagePayments"
                    :placeholder="$t('shell.companySettings.dictLabel')"
                  />
                </div>
                <div class="col-12 col-md-4">
                  <Input
                    v-model:value="field.value"
                    class="w-100"
                    :disabled="!canManagePayments"
                    :placeholder="$t('shell.companySettings.fieldValue')"
                  />
                </div>
                <div class="col-12 col-md-2">
                  <Button
                    v-if="canManagePayments"
                    danger
                    block
                    @click="method.customFields.splice(fieldIndex, 1)"
                  >
                    {{ $t('shell.companySettings.remove') }}
                  </Button>
                </div>
              </div>
              <Button
                v-if="canManagePayments"
                size="small"
                @click="method.customFields.push({ key: '', label: '', value: '' })"
              >
                {{ $t('shell.companySettings.addCustomField') }}
              </Button>
            </div>
          </div>
          <Button
            v-if="canManagePayments"
            class="mb-2"
            size="small"
            @click="form.paymentMethods.push({ key: '', label: '', customFields: [] })"
          >
            {{ $t('shell.companySettings.addPaymentMethod') }}
          </Button>

          <hr class="my-4" />

          <h6 class="mb-3">{{ $t('shell.companySettings.approvalRulesTitle') }}</h6>
          <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
            <Checkbox v-model:checked="form.approvalRules.selfApproval" :disabled="!canManage">
              {{ $t('shell.companySettings.selfApproval') }}
            </Checkbox>
          </div>
          <div class="mb-3" style="max-width: 320px">
            <label class="form-label small text-muted mb-1" for="company-min-steps">
              {{ $t('shell.companySettings.minApprovalSteps') }}
            </label>
            <Select
              id="company-min-steps"
              v-model:value="form.approvalRules.minApprovalSteps"
              class="w-100"
              :disabled="!canManage"
            >
              <SelectOption :value="1">{{ $t('shell.companySettings.stepsOne') }}</SelectOption>
              <SelectOption :value="2">{{ $t('shell.companySettings.stepsTwo') }}</SelectOption>
              <SelectOption :value="3">{{ $t('shell.companySettings.stepsThree') }}</SelectOption>
            </Select>
          </div>

          <h6 class="mb-3">{{ $t('shell.companySettings.orderRulesTitle') }}</h6>
          <div class="mb-3" style="max-width: 320px">
            <label class="form-label small text-muted mb-1" for="company-order-type">
              {{ $t('shell.companySettings.defaultOrderType') }}
            </label>
            <Select
              id="company-order-type"
              v-model:value="form.orderRules.defaultOrderType"
              class="w-100"
              :disabled="!canManage"
            >
              <SelectOption value="active">
                {{ $t('shell.companySettings.orderTypeActive') }}
              </SelectOption>
              <SelectOption value="booking">
                {{ $t('shell.companySettings.orderTypeBooking') }}
              </SelectOption>
            </Select>
          </div>
          <div class="d-flex flex-wrap align-items-center gap-2 mb-4">
            <Checkbox v-model:checked="form.orderRules.requireDeposit" :disabled="!canManage">
              {{ $t('shell.companySettings.requireDeposit') }}
            </Checkbox>
          </div>

          <div class="d-flex flex-wrap align-items-center gap-2">
            <Button v-if="canManagePayments" :loading="saving" @click="savePaymentMethods()">
              {{ $t('shell.companySettings.savePaymentMethods') }}
            </Button>
            <Button v-if="canManage" type="primary" :loading="saving" @click="save()">
              {{ $t('shell.companySettings.save') }}
            </Button>
          </div>
        </Spin>
      </div>
    </div>

    <div class="card oms-card mt-3">
      <div class="card-body">
        <h6 class="mb-2">{{ $t('shell.companySettings.flowTitle') }}</h6>
        <p class="text-muted small mb-3">
          {{ $t('shell.companySettings.flowHint') }}
        </p>
        <p v-if="flowError" class="text-danger small mb-3" role="alert">{{ flowError }}</p>

        <Spin :spinning="flowLoading">
          <div
            v-for="(step, index) in flow.steps"
            :key="index"
            class="d-flex flex-wrap align-items-center gap-2 mb-2"
          >
            <span class="text-muted small" style="min-width: 56px">
              {{ $t('shell.companySettings.stepIndex', { index: index + 1 }) }}
            </span>
            <Select v-model:value="step.permission" class="w-56" :disabled="!canManage">
              <SelectOption
                v-for="permission in APPROVAL_STEP_PERMISSIONS"
                :key="permission"
                :value="permission"
              >
                {{ APPROVAL_PERMISSION_LABELS[permission] }}
              </SelectOption>
            </Select>
            <Button
              v-if="canManage && flow.steps.length > 1"
              danger
              size="small"
              @click="removeFlowStep(index)"
            >
              {{ $t('shell.companySettings.remove') }}
            </Button>
          </div>

          <Button
            v-if="canManage && flow.steps.length < 3"
            class="mb-3"
            size="small"
            @click="addFlowStep"
          >
            {{ $t('shell.companySettings.addStep') }}
          </Button>

          <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
            <Checkbox v-model:checked="flow.allowSelfApproval" :disabled="!canManage">
              {{ $t('shell.companySettings.flowSelfApproval') }}
            </Checkbox>
          </div>
          <div class="d-flex flex-wrap align-items-center gap-2 mb-4">
            <Checkbox v-model:checked="flow.allowWithdraw" :disabled="!canManage">
              {{ $t('shell.companySettings.flowWithdraw') }}
            </Checkbox>
          </div>

          <Button v-if="canManage" type="primary" :loading="flowSaving" @click="saveFlow">
            {{ $t('shell.companySettings.saveFlow') }}
          </Button>
        </Spin>
      </div>
    </div>

    <Modal
      v-model:open="confirmOpen"
      :cancel-text="$t('shell.companySettings.confirmBack')"
      :ok-text="$t('shell.companySettings.confirmOk')"
      :title="$t('shell.companySettings.confirmTitle')"
      @ok="confirmSave"
    >
      <p>{{ $t('shell.companySettings.confirmBody', { keys: pendingSensitiveKey }) }}</p>
    </Modal>
  </div>
</template>
