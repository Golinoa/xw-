import { describe, expect, it } from 'vitest';

import { resolveSettingsSection, SETTINGS_SECTIONS, settingsSectionKeys } from './settings-sections';

describe('settings sections 注册表', () => {
  it('八条设置路由各自对应一个分组，顺序与目标站左侧 tab 一致', () => {
    expect(settingsSectionKeys()).toEqual([
      'company',
      'attachments',
      'operation',
      'payment-methods',
      'route-types',
      'supplier-types',
      'departure-cities',
      'tour-options',
    ]);
    expect(SETTINGS_SECTIONS.map((section) => section.path)).toEqual([
      '/settings/company',
      '/settings/attachments',
      '/settings/operation',
      '/settings/payment-methods',
      '/settings/route-types',
      '/settings/supplier-types',
      '/settings/departure-cities',
      '/settings/tour-options',
    ]);
  });

  it('每个分组都有标题键与图标，标题键复用 shell.menu 命名空间', () => {
    for (const section of SETTINGS_SECTIONS) {
      expect(section.titleKey.startsWith('shell.menu.')).toBe(true);
      expect(section.icon.length).toBeGreaterThan(0);
    }
  });

  it('按当前路径解析分组，容忍查询串、hash 与结尾斜杠', () => {
    expect(resolveSettingsSection('/settings/company').key).toBe('company');
    expect(resolveSettingsSection('/settings/payment-methods').key).toBe('payment-methods');
    expect(resolveSettingsSection('/settings/payment-methods/').key).toBe('payment-methods');
    expect(resolveSettingsSection('/settings/route-types?tab=1').key).toBe('route-types');
    expect(resolveSettingsSection('/settings/supplier-types#top').key).toBe('supplier-types');
    expect(resolveSettingsSection('/settings/departure-cities').key).toBe('departure-cities');
  });

  it('未知路径回落到公司设置，不抛错也不渲染空白页', () => {
    expect(resolveSettingsSection('/settings/unknown').key).toBe('company');
    expect(resolveSettingsSection('').key).toBe('company');
    expect(resolveSettingsSection('/settings').key).toBe('company');
  });

  it('线路类型/出发城市/旅游选项落到业务字典的不同分组，附件与操作安全不走字典', () => {
    expect(resolveSettingsSection('/settings/route-types').dictionaryGroup).toBe('routeType');
    expect(resolveSettingsSection('/settings/departure-cities').dictionaryGroup).toBe('departureCity');
    expect(resolveSettingsSection('/settings/tour-options').dictionaryGroup).toBe('other');
    expect(resolveSettingsSection('/settings/company').dictionaryGroup).toBeNull();
    expect(resolveSettingsSection('/settings/attachments').dictionaryGroup).toBeNull();
    expect(resolveSettingsSection('/settings/payment-methods').dictionaryGroup).toBeNull();
    expect(resolveSettingsSection('/settings/supplier-types').dictionaryGroup).toBeNull();
    expect(resolveSettingsSection('/settings/operation').dictionaryGroup).toBeNull();
  });

  it('已打通的字段从缺口清单里消失，未打通的仍保留', () => {
    const company = resolveSettingsSection('/settings/company');
    expect(company.missing).not.toContain('companyShort');
    expect(company.missing).not.toContain('companyLogo');
    expect(company.missing).not.toContain('storageUsage');
    expect(company.missing).toContain('contactEmail');

    const operation = resolveSettingsSection('/settings/operation');
    expect(operation.missing).not.toContain('operationPassword');
    expect(operation.missing).not.toContain('operationCheckpoints');
    expect(operation.missing).toContain('operationLogRetention');

    const routeTypes = resolveSettingsSection('/settings/route-types');
    expect(routeTypes.missing).not.toContain('routeCount');
    expect(routeTypes.missing).toContain('routeIcon');

    const supplierTypes = resolveSettingsSection('/settings/supplier-types');
    expect(supplierTypes.missing).not.toContain('settlementTypes');
    expect(supplierTypes.missing).toContain('supplierCount');

    const paymentMethods = resolveSettingsSection('/settings/payment-methods');
    expect(paymentMethods.missing).toContain('bankIcon');
    expect(paymentMethods.missing).toContain('methodType');
    expect(paymentMethods.missing).toContain('isActive');
  });
});
