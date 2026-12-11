import type { CompanySettings, CompanySettingsData } from '@erp/contracts';

import {
  attachmentPolicyOf,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_SUPPLIER_TYPES,
} from '@erp/contracts';

/**
 * 线索设置页的纯逻辑层（无 Vue、无 IO）。
 *
 * 契约事实：companySettingsDataSchema 里没有任何线索字典字段——线索来源 source、
 * 出行类型 tripType、意向等级 intentLevel 都是 leads 表上的自由文本列。所以本页
 * 只展示真实存在的配置，并如实说明线索侧没有独立字典，不编一份假字典充数。
 */

export interface DictionaryRow {
  key: string;
  label: string;
}

export interface AttachmentView {
  allowedTypes: string[];
  /** 是否仍在用契约默认值（租户没配过）。 */
  isDefault: boolean;
  maxBytes: number;
  maxPerEntity: number;
}

export interface ApprovalView {
  minApprovalSteps: number;
  selfApproval: boolean;
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** 字节数转人读：10 MB 比 10485760 有用。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${rounded} ${BYTE_UNITS[unit]}`;
}

/** 附件策略：未配置时回落契约默认值，并标出 isDefault（页面据此提示「默认策略」）。 */
export function attachmentView(data: CompanySettingsData | null | undefined): AttachmentView {
  const policy = attachmentPolicyOf(data);
  return {
    allowedTypes: [...policy.allowedTypes],
    isDefault: !data?.attachmentPolicy,
    maxBytes: policy.maxBytes,
    maxPerEntity: policy.maxPerEntity,
  };
}

/** 审批规则默认「不允许自审、最少 1 级」，与 schema 下界一致。 */
export function approvalView(data: CompanySettingsData | null | undefined): ApprovalView {
  const rules = data?.approvalRules;
  return {
    minApprovalSteps: rules?.minApprovalSteps ?? 1,
    selfApproval: rules?.selfApproval ?? false,
  };
}

/** 供应商类型：未配置时用契约默认四项（含司导）。 */
export function supplierTypeRows(data: CompanySettingsData | null | undefined): DictionaryRow[] {
  const rows = data?.supplierTypes;
  if (!rows || rows.length === 0) return DEFAULT_SUPPLIER_TYPES.map((item) => ({ ...item }));
  return rows.map((item) => ({ key: item.key, label: item.label }));
}

/** 收款方式：未配置时用契约默认四项。 */
export function paymentMethodRows(data: CompanySettingsData | null | undefined): DictionaryRow[] {
  const rows = data?.paymentMethods;
  if (!rows || rows.length === 0) {
    return DEFAULT_PAYMENT_METHODS.map((item) => ({ key: item.key, label: item.label }));
  }
  return rows.map((item) => ({ key: item.key, label: item.label }));
}

/** 业务字典：租户自定义键值，原样展示；空数组就是没配。 */
export function businessDictionaryRows(
  data: CompanySettingsData | null | undefined,
): DictionaryRow[] {
  return (data?.businessDictionary ?? []).map((item) => ({ key: item.key, label: item.label }));
}

/** 契约里没有线索字典——页面顶部的事实说明由此判断是否渲染。 */
export function hasLeadDictionary(): boolean {
  return false;
}

export function settingsVersionText(settings: CompanySettings | null): string {
  return settings ? `v${settings.version}` : '—';
}
