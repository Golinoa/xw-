import {
  DEFAULT_ATTACHMENT_POLICY,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_SUPPLIER_TYPES,
  type CompanySettings,
  type CompanySettingsData,
} from '@erp/contracts';

import {
  createDictionaryGroup,
  flattenDictionaryGroups,
  groupBusinessDictionary,
  type BusinessDictionaryGroup,
  type GroupedDictionary,
} from './company-settings-display';

/**
 * 设置页的表单状态（无 Vue、无 IO）。
 *
 * 契约事实：保存只有一个写入口 updateCompanySettings(data, expectedVersion, confirmed)，
 * 整份 data 覆盖写入。所以表单必须把「服务端已有的、本页不编辑的字段」原样带上，
 * 否则保存公司名会把订单规则/附件策略冲成空。本页不编辑、但必须原样带回的字段：
 * orderRules（/settings/order 负责编辑），含 standardColumns/tourColumns。
 *
 * 目标站有、契约没有的字段（公司简称、logo 等）不进表单，见 settings-sections.ts 的
 * missing，界面渲染成禁用控件 + 缺口说明，不静默消失。
 */
export type AttachmentAllowedType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';

export type SettingsFontSize = 'large' | 'medium' | 'small';

export type SettingsTheme = 'dark' | 'light' | 'system';

export interface SettingsAttachmentPolicy {
  allowedTypes: AttachmentAllowedType[];
  maxBytes: number;
  maxPerEntity: number;
}

export interface SettingsApprovalRules {
  minApprovalSteps: 1 | 2 | 3;
  selfApproval: boolean;
}

export type SettingsOrderRules = NonNullable<CompanySettingsData['orderRules']>;

export interface SettingsCustomField {
  key: string;
  label: string;
  value: string;
}

export interface SettingsPaymentMethod {
  customFields: SettingsCustomField[];
  key: string;
  label: string;
}

export interface SettingsSupplierType {
  key: string;
  label: string;
}

export interface SettingsForm {
  address: string;
  approvalRules: SettingsApprovalRules;
  attachmentPolicy: SettingsAttachmentPolicy;
  businessDictionary: GroupedDictionary[];
  companyName: string;
  contactPhone: string;
  fontSize: SettingsFontSize;
  /** 本页不编辑，但保存时必须原样带回（整份覆盖写入）。 */
  orderRules: SettingsOrderRules | undefined;
  paymentMethods: SettingsPaymentMethod[];
  supplierTypes: SettingsSupplierType[];
  theme: SettingsTheme;
}

export const ATTACHMENT_TYPE_OPTIONS: readonly {
  labelKey: string;
  value: AttachmentAllowedType;
}[] = [
  { labelKey: 'settings-pages.attachments.typePdf', value: 'application/pdf' },
  { labelKey: 'settings-pages.attachments.typeJpeg', value: 'image/jpeg' },
  { labelKey: 'settings-pages.attachments.typePng', value: 'image/png' },
  { labelKey: 'settings-pages.attachments.typeWebp', value: 'image/webp' },
];

const FONT_SIZES: SettingsFontSize[] = ['small', 'medium', 'large'];

function stepsOf(value: number | undefined): 1 | 2 | 3 {
  return value === 2 ? 2 : value === 3 ? 3 : 1;
}

function clonePaymentMethods(
  source: readonly { customFields: readonly SettingsCustomField[]; key: string; label: string }[],
): SettingsPaymentMethod[] {
  return source.map((method) => ({
    customFields: method.customFields.map((field) => ({ ...field })),
    key: method.key,
    label: method.label,
  }));
}

function attachmentPolicyOf(data: CompanySettingsData | null | undefined): SettingsAttachmentPolicy {
  const policy = data?.attachmentPolicy;
  const allowedTypes = (policy?.allowedTypes ?? DEFAULT_ATTACHMENT_POLICY.allowedTypes).filter(
    (value, index, all) => all.indexOf(value) === index,
  );
  return {
    allowedTypes: allowedTypes.length > 0 ? [...allowedTypes] : [...DEFAULT_ATTACHMENT_POLICY.allowedTypes],
    maxBytes: policy?.maxBytes ?? DEFAULT_ATTACHMENT_POLICY.maxBytes,
    maxPerEntity: policy?.maxPerEntity ?? DEFAULT_ATTACHMENT_POLICY.maxPerEntity,
  };
}

/** 首次进入（或还没配过）时的空表单：默认值全部取契约常量，不自己编。 */
export function emptySettingsForm(): SettingsForm {
  return {
    address: '',
    approvalRules: { minApprovalSteps: 1, selfApproval: false },
    attachmentPolicy: attachmentPolicyOf(null),
    businessDictionary: [],
    companyName: '',
    contactPhone: '',
    fontSize: 'medium',
    orderRules: undefined,
    paymentMethods: clonePaymentMethods(DEFAULT_PAYMENT_METHODS),
    supplierTypes: DEFAULT_SUPPLIER_TYPES.map((item) => ({ ...item })),
    theme: 'light',
  };
}

/** 服务端配置 → 表单。收款方式/字典深拷贝，避免编辑表单时改到响应对象。 */
export function settingsFormOf(settings: CompanySettings | null | undefined): SettingsForm {
  const data = settings?.data;
  const base = emptySettingsForm();
  if (!data) return base;
  return {
    address: data.address?.trim() ?? '',
    approvalRules: {
      minApprovalSteps: stepsOf(data.approvalRules?.minApprovalSteps),
      selfApproval: data.approvalRules?.selfApproval ?? false,
    },
    attachmentPolicy: attachmentPolicyOf(data),
    businessDictionary: groupBusinessDictionary(data),
    companyName: data.companyName?.trim() ?? '',
    contactPhone: data.contactPhone?.trim() ?? '',
    fontSize: data.fontSize ?? base.fontSize,
    orderRules: data.orderRules ? { ...data.orderRules } : undefined,
    paymentMethods: clonePaymentMethods(data.paymentMethods ?? DEFAULT_PAYMENT_METHODS),
    supplierTypes: (data.supplierTypes ?? DEFAULT_SUPPLIER_TYPES).map((item) => ({ ...item })),
    theme: data.theme ?? base.theme,
  };
}

export function trimmedOrUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 表单 → 契约 data。空串按契约的 optional 语义变成 undefined（不写空字符串）；
 * 字典丢空行、收款方式丢空 key/label，供应商类型留空时回落到默认项（契约 min(1)）。
 */
export function settingsPayloadOf(form: SettingsForm): CompanySettingsData {
  const supplierTypes = form.supplierTypes
    .map((item) => ({ key: item.key.trim(), label: item.label.trim() }))
    .filter((item) => item.key && item.label);
  const paymentMethods = form.paymentMethods
    .map((method) => ({
      customFields: method.customFields
        .map((field) => ({
          key: field.key.trim(),
          label: field.label.trim(),
          value: field.value.trim(),
        }))
        .filter((field) => field.key && field.label),
      key: method.key.trim(),
      label: method.label.trim(),
    }))
    .filter((method) => method.key && method.label);
  return {
    address: trimmedOrUndefined(form.address),
    approvalRules: { ...form.approvalRules },
    attachmentPolicy: {
      allowedTypes:
        form.attachmentPolicy.allowedTypes.length > 0
          ? [...form.attachmentPolicy.allowedTypes]
          : [...DEFAULT_ATTACHMENT_POLICY.allowedTypes],
      maxBytes: form.attachmentPolicy.maxBytes,
      maxPerEntity: form.attachmentPolicy.maxPerEntity,
    },
    businessDictionary: flattenDictionaryGroups(form.businessDictionary),
    companyName: trimmedOrUndefined(form.companyName),
    contactPhone: trimmedOrUndefined(form.contactPhone),
    fontSize: form.fontSize,
    ...(form.orderRules ? { orderRules: { ...form.orderRules } } : {}),
    paymentMethods,
    supplierTypes:
      supplierTypes.length > 0 ? supplierTypes : DEFAULT_SUPPLIER_TYPES.map((item) => ({ ...item })),
    theme: form.theme,
  };
}

/** 某个分组在表单里的行（按后端原始顺序）。 */
export function dictionaryRowsOf(
  groups: readonly GroupedDictionary[],
  group: BusinessDictionaryGroup,
): GroupedDictionary[] {
  return groups.filter((item) => item.group === group);
}

/** 在该分组最后一行之后插入空行，保持左侧分组视觉连续。 */
export function appendDictionaryRow(
  groups: readonly GroupedDictionary[],
  group: BusinessDictionaryGroup,
): GroupedDictionary[] {
  const lastIndex = groups.map((item) => item.group).lastIndexOf(group);
  const next = [...groups];
  if (lastIndex === -1) {
    next.push(createDictionaryGroup(group));
    return next;
  }
  next.splice(lastIndex + 1, 0, createDictionaryGroup(group));
  return next;
}

/** 删掉该分组内第 index 行；越界时原样返回。 */
export function removeDictionaryRow(
  groups: readonly GroupedDictionary[],
  group: BusinessDictionaryGroup,
  index: number,
): GroupedDictionary[] {
  const target = dictionaryRowsOf(groups, group)[index];
  if (!target) return [...groups];
  const position = groups.indexOf(target);
  const next = [...groups];
  next.splice(position, 1);
  return next;
}

/** 主题在目标站只有浅色/深色两档；system 是契约里的历史值，未改动时原样保留。 */
export function themeChoiceOf(theme: SettingsTheme | undefined): 'dark' | 'light' {
  return theme === 'dark' ? 'dark' : 'light';
}

export function fontSizeOptions(): { labelKey: string; value: SettingsFontSize }[] {
  return FONT_SIZES.map((value) => ({
    labelKey: 'settings-pages.company.fontSize' + value.charAt(0).toUpperCase() + value.slice(1),
    value,
  }));
}
