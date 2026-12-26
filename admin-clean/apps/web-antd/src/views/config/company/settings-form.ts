import {
  type CompanySettings,
  type CompanySettingsData,
  DEFAULT_ATTACHMENT_POLICY,
  DEFAULT_FONT_SIZE,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_STORAGE_QUOTA_BYTES,
  DEFAULT_SUPPLIER_TYPES,
  FONT_SIZE_VALUES,
} from '@erp/contracts';

import {
  type BusinessDictionaryGroup,
  createDictionaryGroup,
  flattenDictionaryGroups,
  groupBusinessDictionary,
  type GroupedDictionary,
} from './company-settings-display';
import { SETTLEMENT_TYPE_PREFIX, TOUR_OPTION_PREFIX } from './dictionary-namespaces';
import { OPERATION_POLICY_KEY, readOperationPolicy } from './operation-security';

/**
 * 设置页的表单状态（无 Vue、无 IO）。
 *
 * 契约事实：保存只有一个写入口 updateCompanySettings(data, expectedVersion, confirmed)，
 * 整份 data 覆盖写入。所以表单必须把「服务端已有的、本页不编辑的字段」原样带上，
 * 否则保存公司名会把订单规则/附件策略冲成空。本页不编辑、但必须原样带回的字段：
 * orderRules（/settings/order 负责编辑），含 standardColumns/tourColumns。
 *
 * 派生字段（storageUsedBytes / routeTypeCounts）由 get_company_settings() 现算，
 * 只进表单、不回写：settingsPayloadOf 不会把它们放进 data，否则下一次保存会把
 * 真实用量冻成当时的数字。
 */
export type AttachmentAllowedType =
  | 'application/msword'
  | 'application/pdf'
  | 'application/vnd.ms-excel'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp';

/** 目标站的 12–18px 六档，取值就是像素数字的字符串。 */
export type SettingsFontSize = (typeof FONT_SIZE_VALUES)[number];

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

/**
 * 操作校验规则。
 *
 * operationPasswordRequired 是总开关；三个节点开关在总开关关闭时不生效——
 * 后端写敏感配置时按这里的要求校验密码（见 apps/api/src/modules/company-settings/routes.ts）。
 */
export interface SettingsOperationRules {
  operationPasswordRequired: boolean;
  /** 密码摘要（SHA-256 hex）。空串表示还没设置过。 */
  passwordDigest: string;
  requirePasswordOnApprove: boolean;
  requirePasswordOnCancel: boolean;
  requirePasswordOnConfirm: boolean;
}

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

/** 带启用状态的列表项：结算类型、地接选项共用。 */
export interface SettingsToggleItem {
  enabled: boolean;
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
  /** 公司 Logo 图片地址（先传附件拿 URL，再存这里）。 */
  logoUrl: string;
  operationRules: SettingsOperationRules;
  /**
   * 本次保存随请求带上的一次性明文密码，只存在于内存里：
   * 后端在「操作密码已启用」时校验敏感写入必须带它。不进 payload、不落库。
   */
  operationPassword: string;
  /** 本页不编辑，但保存时必须原样带回（整份覆盖写入）。 */
  orderRules: SettingsOrderRules | undefined;
  paymentMethods: SettingsPaymentMethod[];
  /** 只读派生字段：线路数按线路类型分组，键是字典里去掉前缀后的值。 */
  routeTypeCounts: Record<string, number>;
  settlementTypes: SettingsToggleItem[];
  shortName: string;
  /** 存储配额（字节），可编辑。 */
  storageQuotaBytes: number;
  /** 只读派生字段：附件字节数合计，由后端现算。 */
  storageUsedBytes: number;
  supplierTypes: SettingsSupplierType[];
  theme: SettingsTheme;
  tourOptions: SettingsToggleItem[];
}

export const ATTACHMENT_TYPE_OPTIONS: readonly {
  labelKey: string;
  value: AttachmentAllowedType;
}[] = [
  { labelKey: 'settings-pages.attachments.typePdf', value: 'application/pdf' },
  { labelKey: 'settings-pages.attachments.typeJpeg', value: 'image/jpeg' },
  { labelKey: 'settings-pages.attachments.typePng', value: 'image/png' },
  { labelKey: 'settings-pages.attachments.typeWebp', value: 'image/webp' },
  // 契约的 allowedTypes 已扩到 8 种（补 Word / Excel）：选项列表跟着走，
  // 否则管理员在设置页里勾不出这两类，而租户策略里又会被 schema 挡住。
  { labelKey: 'settings-pages.attachments.typeDoc', value: 'application/msword' },
  {
    labelKey: 'settings-pages.attachments.typeDoc',
    value: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  { labelKey: 'settings-pages.attachments.typeXls', value: 'application/vnd.ms-excel' },
  {
    labelKey: 'settings-pages.attachments.typeXls',
    value: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
];

const FONT_SIZES: readonly SettingsFontSize[] = FONT_SIZE_VALUES;

function isFontSize(value: string | undefined): value is SettingsFontSize {
  return value !== undefined && (FONT_SIZE_VALUES as readonly string[]).includes(value);
}

function stepsOf(value: number | undefined): 1 | 2 | 3 {
  // 不用嵌套三元：prettier 会去掉括号、eslint 的 unicorn/no-nested-ternary
  // 又要求加括号，两边对不上；用 if 直接避开。
  if (value === 2) return 2;
  if (value === 3) return 3;
  return 1;
}

function clonePaymentMethods(
  source: readonly { customFields: readonly SettingsCustomField[]; key: string; label: string }[]
): SettingsPaymentMethod[] {
  return source.map((method) => ({
    customFields: method.customFields.map((field) => ({ ...field })),
    key: method.key,
    label: method.label,
  }));
}

function attachmentPolicyOf(
  data: CompanySettingsData | null | undefined
): SettingsAttachmentPolicy {
  const policy = data?.attachmentPolicy;
  const allowedTypes = (policy?.allowedTypes ?? DEFAULT_ATTACHMENT_POLICY.allowedTypes).filter(
    (value, index, all) => all.indexOf(value) === index
  );
  return {
    allowedTypes:
      allowedTypes.length > 0 ? [...allowedTypes] : [...DEFAULT_ATTACHMENT_POLICY.allowedTypes],
    maxBytes: policy?.maxBytes ?? DEFAULT_ATTACHMENT_POLICY.maxBytes,
    maxPerEntity: policy?.maxPerEntity ?? DEFAULT_ATTACHMENT_POLICY.maxPerEntity,
  };
}

/** 老数据把结算类型/地接选项塞在 businessDictionary 的前缀行里；没正式字段时从这里读一次。 */
function legacyPrefixItems(
  data: CompanySettingsData | null | undefined,
  prefix: string
): SettingsToggleItem[] {
  return (data?.businessDictionary ?? [])
    .filter((item) => item.key.startsWith(prefix))
    .map((item) => ({
      enabled: item.enabled !== false,
      key: item.key.slice(prefix.length),
      label: item.label,
    }));
}

function toggleItemsOf(
  items: readonly { enabled?: boolean; key: string; label: string }[] | undefined
): SettingsToggleItem[] {
  return (items ?? []).map((item) => ({
    enabled: item.enabled !== false,
    key: item.key,
    label: item.label,
  }));
}

/**
 * 操作校验规则。
 *
 * 正式字段是 data.operationRules；老数据把策略塞在 businessDictionary 的
 * operation:security 行里（label = `1|<sha256>`），这里读一次迁移，
 * 保存后写成正式字段并丢掉那一行。
 */
function operationRulesOf(
  data: CompanySettingsData | null | undefined,
  groups: readonly GroupedDictionary[]
): SettingsOperationRules {
  const rules = data?.operationRules;
  if (!rules) {
    const legacy = readOperationPolicy(groups);
    return {
      operationPasswordRequired: legacy.enabled,
      passwordDigest: legacy.digest,
      requirePasswordOnApprove: true,
      requirePasswordOnCancel: false,
      requirePasswordOnConfirm: true,
    };
  }
  return {
    operationPasswordRequired: rules?.operationPasswordRequired === true,
    passwordDigest: rules?.passwordDigest ?? '',
    requirePasswordOnApprove: rules?.requirePasswordOnApprove !== false,
    requirePasswordOnCancel: rules?.requirePasswordOnCancel === true,
    requirePasswordOnConfirm: rules?.requirePasswordOnConfirm !== false,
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
    fontSize: DEFAULT_FONT_SIZE,
    logoUrl: '',
    operationPassword: '',
    operationRules: operationRulesOf(null, []),
    orderRules: undefined,
    paymentMethods: clonePaymentMethods(DEFAULT_PAYMENT_METHODS),
    routeTypeCounts: {},
    settlementTypes: [],
    shortName: '',
    storageQuotaBytes: DEFAULT_STORAGE_QUOTA_BYTES,
    storageUsedBytes: 0,
    supplierTypes: DEFAULT_SUPPLIER_TYPES.map((item) => ({ ...item })),
    theme: 'light',
    tourOptions: [],
  };
}

/** 服务端配置 → 表单。收款方式/字典深拷贝，避免编辑表单时改到响应对象。 */
export function settingsFormOf(settings: CompanySettings | null | undefined): SettingsForm {
  const data = settings?.data;
  const base = emptySettingsForm();
  if (!data) return base;
  const fontSize = data.fontSize;
  const businessDictionary = groupBusinessDictionary(data);
  return {
    address: data.address?.trim() ?? '',
    approvalRules: {
      minApprovalSteps: stepsOf(data.approvalRules?.minApprovalSteps),
      selfApproval: data.approvalRules?.selfApproval ?? false,
    },
    attachmentPolicy: attachmentPolicyOf(data),
    businessDictionary,
    companyName: data.companyName?.trim() ?? '',
    contactPhone: data.contactPhone?.trim() ?? '',
    fontSize: isFontSize(fontSize) ? fontSize : base.fontSize,
    logoUrl: data.logoUrl?.trim() ?? '',
    operationPassword: '',
    operationRules: operationRulesOf(data, businessDictionary),
    orderRules: data.orderRules ? { ...data.orderRules } : undefined,
    paymentMethods: clonePaymentMethods(data.paymentMethods ?? DEFAULT_PAYMENT_METHODS),
    routeTypeCounts: { ...settings?.routeTypeCounts },
    settlementTypes: data.settlementTypes
      ? toggleItemsOf(data.settlementTypes)
      : legacyPrefixItems(data, SETTLEMENT_TYPE_PREFIX),
    shortName: data.shortName?.trim() ?? '',
    storageQuotaBytes: data.storageQuotaBytes ?? base.storageQuotaBytes,
    storageUsedBytes: settings?.storageUsedBytes ?? 0,
    supplierTypes: (data.supplierTypes ?? DEFAULT_SUPPLIER_TYPES).map((item) => ({ ...item })),
    theme: data.theme ?? base.theme,
    tourOptions: data.tourOptions
      ? toggleItemsOf(data.tourOptions)
      : legacyPrefixItems(data, TOUR_OPTION_PREFIX),
  };
}

export function trimmedOrUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed || undefined;
}

function toggleItemsPayload(items: readonly SettingsToggleItem[]): {
  enabled: boolean;
  key: string;
  label: string;
}[] {
  return items
    .map((item) => ({
      enabled: item.enabled,
      key: item.key.trim(),
      label: item.label.trim(),
    }))
    .filter((item) => item.key && item.label);
}

/**
 * 表单 → 契约 data。空串按契约的 optional 语义变成 undefined（不写空字符串）；
 * 字典丢空行、收款方式丢空 key/label，供应商类型留空时回落到默认项（契约 min(1)）。
 *
 * 派生字段一律不写回 data：storageUsedBytes / routeTypeCounts 是后端现算的，
 * 写进配置只会在下一次保存时把当时的数字冻住。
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
  // 结算类型/地接选项已经是正式字段：字典里不再保留这两种前缀行，避免两份数据打架。
  const businessDictionary = flattenDictionaryGroups(form.businessDictionary).filter(
    (item) =>
      !item.key.startsWith(SETTLEMENT_TYPE_PREFIX) &&
      !item.key.startsWith(TOUR_OPTION_PREFIX) &&
      item.key !== OPERATION_POLICY_KEY
  );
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
    businessDictionary,
    companyName: trimmedOrUndefined(form.companyName),
    contactPhone: trimmedOrUndefined(form.contactPhone),
    fontSize: form.fontSize,
    logoUrl: trimmedOrUndefined(form.logoUrl),
    operationRules: {
      operationPasswordRequired: form.operationRules.operationPasswordRequired,
      ...(form.operationRules.passwordDigest
        ? { passwordDigest: form.operationRules.passwordDigest }
        : {}),
      requirePasswordOnApprove: form.operationRules.requirePasswordOnApprove,
      requirePasswordOnCancel: form.operationRules.requirePasswordOnCancel,
      requirePasswordOnConfirm: form.operationRules.requirePasswordOnConfirm,
    },
    ...(form.orderRules ? { orderRules: { ...form.orderRules } } : {}),
    paymentMethods,
    settlementTypes: toggleItemsPayload(form.settlementTypes),
    shortName: trimmedOrUndefined(form.shortName),
    storageQuotaBytes: Math.max(0, Math.trunc(form.storageQuotaBytes)),
    supplierTypes:
      supplierTypes.length > 0
        ? supplierTypes
        : DEFAULT_SUPPLIER_TYPES.map((item) => ({ ...item })),
    theme: form.theme,
    tourOptions: toggleItemsPayload(form.tourOptions),
  };
}

/** 字节数的人类可读形式：1024 进制，保留一位小数（不足 1 KB 直接给 B）。 */
export function formatBytes(value: number): string {
  const bytes = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return (Math.round(size * 10) / 10).toLocaleString('en-US') + ' ' + units[unit];
}

/** 存储用量条：已用/配额与百分比；配额为 0 时百分比按 0 处理，不产生 NaN/Infinity。 */
export function storageUsageOf(form: { storageQuotaBytes: number; storageUsedBytes: number }): {
  percent: number;
  quotaText: string;
  usedText: string;
} {
  const quota = Number.isFinite(form.storageQuotaBytes) ? Math.max(0, form.storageQuotaBytes) : 0;
  const used = Number.isFinite(form.storageUsedBytes) ? Math.max(0, form.storageUsedBytes) : 0;
  const percent = quota > 0 ? Math.min(100, Math.round((used / quota) * 1000) / 10) : 0;
  return { percent, quotaText: formatBytes(quota), usedText: formatBytes(used) };
}

/** 某个分组在表单里的行（按后端原始顺序）。 */
export function dictionaryRowsOf(
  groups: readonly GroupedDictionary[],
  group: BusinessDictionaryGroup
): GroupedDictionary[] {
  return groups.filter((item) => item.group === group);
}

/** 在该分组最后一行之后插入空行，保持左侧分组视觉连续。 */
export function appendDictionaryRow(
  groups: readonly GroupedDictionary[],
  group: BusinessDictionaryGroup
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
  index: number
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

/** 字体六档：labelKey 就是 fontSize 加像素值，i18n 里一一对应。 */
export function fontSizeOptions(): { labelKey: string; value: SettingsFontSize }[] {
  return FONT_SIZES.map((value) => ({
    labelKey: 'settings-pages.company.fontSize' + value,
    value,
  }));
}
