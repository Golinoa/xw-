import type { BusinessDictionaryGroup } from './company-settings-display';

/**
 * 设置与系统页的分组注册表（无 Vue、无 IO）。
 *
 * 契约事实：路由模块把 /settings/company、/settings/attachments、/settings/operation、
 * /settings/payment-methods、/settings/route-types、/settings/supplier-types、
 * /settings/departure-cities、/settings/tour-options 八条路由都指向同一个组件。
 * 目标站是「左侧分组 + 右侧内容」的单页设置，所以这一层只负责：路径 → 分组、
 * 分组 → 标题键/图标/字典分组，以及目标站有、契约没有的字段缺口清单。
 *
 * missing 里的名字是「目标站页面上真实存在、但 companySettingsDataSchema 里没有」的字段，
 * 界面据此渲染禁用控件与缺口说明，不允许静默丢掉这些位置。
 */
export type SettingsSectionKey =
  | 'attachments'
  | 'company'
  | 'departure-cities'
  | 'operation'
  | 'payment-methods'
  | 'route-types'
  | 'supplier-types'
  | 'tour-options';

export interface SettingsSectionDef {
  /** 该分组编辑的业务字典分组；不走字典的分组为 null。 */
  dictionaryGroup: BusinessDictionaryGroup | null;
  /** target：目标站有对应页面证据；derived：目标站无该页，按契约能力推导。 */
  evidence: 'derived' | 'target';
  icon: string;
  key: SettingsSectionKey;
  /** 目标站有、契约没有的字段名（供缺口提示与验收文档使用）。 */
  missing: string[];
  path: string;
  titleKey: string;
}

const COMPANY_SECTION: SettingsSectionDef = {
  dictionaryGroup: null,
  evidence: 'target',
  icon: 'bi bi-buildings',
  key: 'company',
  missing: ['companyShort', 'companyLogo', 'storageUsage', 'companyStatus', 'contactEmail'],
  path: '/settings/company',
  titleKey: 'shell.menu.companySettings',
};

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  COMPANY_SECTION,
  {
    dictionaryGroup: null,
    evidence: 'derived',
    icon: 'bi bi-paperclip',
    key: 'attachments',
    missing: ['attachmentQrCode', 'attachmentStorageQuota'],
    path: '/settings/attachments',
    titleKey: 'shell.menu.attachments',
  },
  {
    dictionaryGroup: null,
    evidence: 'target',
    icon: 'bi bi-shield-lock',
    key: 'operation',
    missing: ['operationPassword', 'operationCheckpoints', 'operationLogRetention'],
    path: '/settings/operation',
    titleKey: 'shell.menu.operationSecurity',
  },
  {
    dictionaryGroup: null,
    evidence: 'target',
    icon: 'bi bi-credit-card',
    key: 'payment-methods',
    missing: ['bankIcon', 'methodType', 'isActive', 'qrCodeUpload'],
    path: '/settings/payment-methods',
    titleKey: 'shell.menu.paymentMethods',
  },
  {
    dictionaryGroup: 'routeType',
    evidence: 'target',
    icon: 'bi bi-signpost-split',
    key: 'route-types',
    missing: ['sortOrder', 'routeCount', 'routeIcon'],
    path: '/settings/route-types',
    titleKey: 'shell.menu.routeTypes',
  },
  {
    dictionaryGroup: null,
    evidence: 'target',
    icon: 'bi bi-truck',
    key: 'supplier-types',
    missing: ['settlementTypes', 'supplierCount', 'sortOrder'],
    path: '/settings/supplier-types',
    titleKey: 'shell.menu.supplierTypes',
  },
  {
    dictionaryGroup: 'departureCity',
    evidence: 'target',
    icon: 'bi bi-geo-alt',
    key: 'departure-cities',
    missing: ['cityCode', 'sortOrder', 'isHot'],
    path: '/settings/departure-cities',
    titleKey: 'shell.menu.departureCities',
  },
  {
    dictionaryGroup: 'other',
    evidence: 'derived',
    icon: 'bi bi-bus-front',
    key: 'tour-options',
    missing: ['optionScope', 'optionSortOrder'],
    path: '/settings/tour-options',
    titleKey: 'shell.menu.tourOptions',
  },
];

/** 去掉查询串、hash 与结尾斜杠并转小写；不做兜底，兜底在 resolveSettingsSection。 */
export function normalizeSettingsPath(path: string): string {
  const withoutQuery = path.split(/[?#]/)[0] ?? '';
  const trimmed = withoutQuery.replace(/\/+$/, '');
  return trimmed.toLowerCase();
}

/** 当前路径属于哪个设置分组；未知路径回落到公司设置，避免空白页。 */
export function resolveSettingsSection(path: string): SettingsSectionDef {
  const normalized = normalizeSettingsPath(path);
  return SETTINGS_SECTIONS.find((section) => section.path === normalized) ?? COMPANY_SECTION;
}

/** 左侧分组渲染顺序，与目标站一致。 */
export function settingsSectionKeys(): SettingsSectionKey[] {
  return SETTINGS_SECTIONS.map((section) => section.key);
}
