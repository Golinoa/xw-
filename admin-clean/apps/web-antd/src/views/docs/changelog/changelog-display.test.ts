import { describe, expect, it } from 'vitest';

import {
  buildEnvLabelKey,
  CHANGELOG_ENTRIES,
  entriesByScope,
  entryCount,
  KNOWN_LIMITS,
  resolveVersion,
  scopeLabelKey,
  versionLabelKey,
} from './changelog-display';

describe('CHANGELOG_ENTRIES', () => {
  it('每条条目都有唯一的页面路径', () => {
    const paths = CHANGELOG_ENTRIES.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('每条条目只出现一次，条目数即页面数', () => {
    expect(entryCount()).toBe(CHANGELOG_ENTRIES.length);
    expect(entryCount()).toBe(7);
  });

  it('本批交付页面的路径都在条目里', () => {
    const paths = CHANGELOG_ENTRIES.map((entry) => entry.path);
    for (const path of [
      '/regions',
      '/statistics',
      '/users',
      '/roles',
      '/settings/password',
      '/docs',
      '/docs/changelog',
    ]) {
      expect(paths).toContain(path);
    }
  });

  it('条目文案键都在 basic-system.changelog 命名空间内', () => {
    for (const entry of CHANGELOG_ENTRIES) {
      expect(entry.itemKey.startsWith('basic-system.changelog.item')).toBe(true);
    }
  });
});

describe('entriesByScope', () => {
  it('按基础数据、业务、系统三段分组且顺序固定', () => {
    const groups = entriesByScope();
    expect(groups.map((group) => group.scope)).toEqual(['basic', 'business', 'system']);
  });

  it('分组不丢条目，总数守恒', () => {
    const groups = entriesByScope();
    const total = groups.reduce((sum, group) => sum + group.entries.length, 0);
    expect(total).toBe(CHANGELOG_ENTRIES.length);
  });

  it('空分组不出现', () => {
    const groups = entriesByScope([
      { itemKey: 'basic-system.changelog.itemDocs', path: '/docs', scope: 'system' },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.scope).toBe('system');
  });

  it('每个分组都带可用的语言包键', () => {
    for (const group of entriesByScope()) {
      expect(group.labelKey).toMatch(/^basic-system\.changelog\.scope[A-Z]/);
    }
  });
});

describe('scopeLabelKey', () => {
  it('三种范围各有独立文案键', () => {
    const keys = new Set([
      scopeLabelKey('basic'),
      scopeLabelKey('business'),
      scopeLabelKey('system'),
    ]);
    expect(keys.size).toBe(3);
  });
});

describe('resolveVersion', () => {
  it('去掉首尾空白', () => {
    expect(resolveVersion('  5.7.0 ')).toBe('5.7.0');
  });

  it('未注入版本号时返回空串而不编造默认值', () => {
    expect(resolveVersion(undefined)).toBe('');
    expect(resolveVersion(null)).toBe('');
    expect(resolveVersion('   ')).toBe('');
  });

  it('空版本号走「未知」文案键，有版本号走正常键', () => {
    expect(versionLabelKey('')).toBe('basic-system.changelog.versionUnknown');
    expect(versionLabelKey('5.7.0')).toBe('basic-system.changelog.version');
  });
});

describe('buildEnvLabelKey', () => {
  it('生产与开发用不同文案键', () => {
    expect(buildEnvLabelKey(true)).toBe('basic-system.changelog.envProd');
    expect(buildEnvLabelKey(false)).toBe('basic-system.changelog.envDev');
  });
});

describe('KNOWN_LIMITS', () => {
  it('每条已知限制都指向真实页面并有说明键', () => {
    for (const limit of KNOWN_LIMITS) {
      expect(limit.path.startsWith('/')).toBe(true);
      expect(limit.detailKey.startsWith('basic-system.changelog.limit')).toBe(true);
    }
  });

  it('已知限制覆盖地区、角色、成员三处契约缺口', () => {
    expect(KNOWN_LIMITS.map((limit) => limit.path)).toEqual([
      '/regions',
      '/roles',
      '/users',
    ]);
  });
});
