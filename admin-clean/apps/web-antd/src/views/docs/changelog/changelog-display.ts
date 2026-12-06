import type { Permission } from '@erp/contracts';

import { PERMISSIONS } from '@erp/contracts';

/**
 * 更新记录页的纯逻辑。
 *
 * 这里的条目必须是仓库里能核验的事实：每一条都对应本批实际交付、并已在
 * src/router/routes/modules/system.ts 与 basic.ts 里注册的页面路径。没有发生过
 * 的发布不进这个表，也不编造日期——版本号来自构建变量，页面不猜。
 */

export type ChangelogScope = 'basic' | 'business' | 'system';

export interface ChangelogEntry {
  /** 表格 row-key，同时是可点击的页面入口。 */
  path: string;
  /** 条目文案的语言包键。 */
  itemKey: string;
  scope: ChangelogScope;
}

/** 本批交付的页面条目：与路由模块里的 path 一一对应。 */
export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  { itemKey: 'basic-system.changelog.itemRegions', path: '/regions', scope: 'basic' },
  { itemKey: 'basic-system.changelog.itemStatistics', path: '/statistics', scope: 'business' },
  { itemKey: 'basic-system.changelog.itemUsers', path: '/users', scope: 'system' },
  { itemKey: 'basic-system.changelog.itemRoles', path: '/roles', scope: 'system' },
  { itemKey: 'basic-system.changelog.itemPassword', path: '/settings/password', scope: 'system' },
  { itemKey: 'basic-system.changelog.itemDocs', path: '/docs', scope: 'system' },
  { itemKey: 'basic-system.changelog.itemChangelog', path: '/docs/changelog', scope: 'system' },
];

const SCOPE_LABEL_KEYS: Record<ChangelogScope, string> = {
  basic: 'basic-system.changelog.scopeBasic',
  business: 'basic-system.changelog.scopeBusiness',
  system: 'basic-system.changelog.scopeSystem',
};

export function scopeLabelKey(scope: ChangelogScope): string {
  return SCOPE_LABEL_KEYS[scope];
}

export function buildEnvLabelKey(isProduction: boolean): string {
  return isProduction
    ? 'basic-system.changelog.envProd'
    : 'basic-system.changelog.envDev';
}

/**
 * 构建变量里读到的版本号。
 *
 * 开发态常常没有注入 VITE_APP_VERSION，这时返回空串，由页面显示「未知」，
 * 而不是回填一个看起来像真版本的默认值。
 */
export function resolveVersion(raw?: null | string): string {
  return (raw ?? '').trim();
}

export function versionLabelKey(version: string): string {
  return version === ''
    ? 'basic-system.changelog.versionUnknown'
    : 'basic-system.changelog.version';
}

export interface ChangelogGroup {
  entries: ChangelogEntry[];
  labelKey: string;
  scope: ChangelogScope;
}

/** 按范围分组，顺序固定：基础数据、业务、系统。 */
export function entriesByScope(
  entries: readonly ChangelogEntry[] = CHANGELOG_ENTRIES,
): ChangelogGroup[] {
  const order: ChangelogScope[] = ['basic', 'business', 'system'];
  return order
    .map((scope) => ({
      entries: entries.filter((entry) => entry.scope === scope),
      labelKey: scopeLabelKey(scope),
      scope,
    }))
    .filter((group) => group.entries.length > 0);
}

/** 已知契约缺口：全部是读契约源码就能确认的事实，不是推测。 */
export interface KnownLimit {
  detailKey: string;
  path: string;
  permission?: Permission;
}

export const KNOWN_LIMITS: readonly KnownLimit[] = [
  {
    detailKey: 'basic-system.changelog.limitRegions',
    path: '/regions',
    permission: PERMISSIONS.ROUTE_READ,
  },
  {
    detailKey: 'basic-system.changelog.limitRoles',
    path: '/roles',
    permission: PERMISSIONS.ORGANIZATION_READ,
  },
  {
    detailKey: 'basic-system.changelog.limitMembers',
    path: '/users',
    permission: PERMISSIONS.ORGANIZATION_READ,
  },
];

export function entryCount(entries: readonly ChangelogEntry[] = CHANGELOG_ENTRIES): number {
  return entries.length;
}
