import { companySettingsSchema, DEFAULT_FONT_SIZE, DEFAULT_STORAGE_QUOTA_BYTES } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  appendDictionaryRow,
  dictionaryRowsOf,
  emptySettingsForm,
  fontSizeOptions,
  formatBytes,
  removeDictionaryRow,
  settingsFormOf,
  settingsPayloadOf,
  storageUsageOf,
  themeChoiceOf,
} from './settings-form';

const DIGEST = 'a'.repeat(64);

const fixture = companySettingsSchema.parse({
  data: {
    address: '  上海市黄浦区  ',
    approvalRules: { minApprovalSteps: 2, selfApproval: false },
    attachmentPolicy: { allowedTypes: ['image/png'], maxBytes: 2048, maxPerEntity: 2 },
    businessDictionary: [
      { enabled: false, key: 'routeType:outbound-group', label: '出境包团' },
      { key: 'departureCity:beijing', label: '北京' },
      { key: 'settlementType:monthly', label: '月结' },
      { key: 'tourOption:pickup', label: '含接送机' },
      { key: 'operation:security', label: '1|' + DIGEST },
      { key: 'legacy', label: '历史项' },
    ],
    companyName: '  Alpha Travel  ',
    contactPhone: '',
    fontSize: '16',
    logoUrl: '  https://cdn.example.com/logo.png  ',
    orderRules: {
      defaultOrderType: 'booking',
      requireDeposit: true,
      standardColumns: ['remark'],
    },
    paymentMethods: [
      {
        customFields: [{ key: 'account', label: '账号', value: '6222' }],
        key: 'bank',
        label: '银行转账',
      },
    ],
    shortName: '  有单国旅  ',
    storageQuotaBytes: 2 * 1024 * 1024 * 1024,
    supplierTypes: [{ key: 'driver', label: '司导' }],
    theme: 'dark',
  },
  organizationId: 'a0000000-0000-4000-8000-000000000001',
  routeTypeCounts: { 'outbound-group': 12 },
  storageUsedBytes: 3 * 1024 * 1024,
  updatedAt: '2026-12-07T02:00:00.000Z',
  updatedBy: 'a1000000-0000-4000-8000-000000000001',
  version: 7,
});

describe('设置表单状态', () => {
  it('空表单给出契约默认值：六档字号默认 14、配额默认 1GB、派生字段从零开始', () => {
    const form = emptySettingsForm();
    expect(form.theme).toBe('light');
    expect(form.fontSize).toBe(DEFAULT_FONT_SIZE);
    expect(form.fontSize).toBe('14');
    expect(form.shortName).toBe('');
    expect(form.logoUrl).toBe('');
    expect(form.storageQuotaBytes).toBe(DEFAULT_STORAGE_QUOTA_BYTES);
    expect(form.storageUsedBytes).toBe(0);
    expect(form.routeTypeCounts).toStrictEqual({});
    expect(form.settlementTypes).toStrictEqual([]);
    expect(form.tourOptions).toStrictEqual([]);
    expect(form.operationRules).toStrictEqual({
      operationPasswordRequired: false,
      passwordDigest: '',
      requirePasswordOnApprove: true,
      requirePasswordOnCancel: false,
      requirePasswordOnConfirm: true,
    });
    expect(form.attachmentPolicy).toStrictEqual({
      allowedTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      maxBytes: 10 * 1024 * 1024,
      maxPerEntity: 10,
    });
    expect(form.businessDictionary).toStrictEqual([]);
  });

  it('服务端新字段灌进表单：简称/Logo/六档字号/配额 + 后端现算的用量与线路数', () => {
    const form = settingsFormOf(fixture);
    expect(form.shortName).toBe('有单国旅');
    expect(form.logoUrl).toBe('https://cdn.example.com/logo.png');
    expect(form.fontSize).toBe('16');
    expect(form.storageQuotaBytes).toBe(2 * 1024 * 1024 * 1024);
    expect(form.storageUsedBytes).toBe(3 * 1024 * 1024);
    expect(form.routeTypeCounts).toStrictEqual({ 'outbound-group': 12 });
    expect(form.companyName).toBe('Alpha Travel');
    expect(form.operationPassword).toBe('');
  });

  it('老数据里的 settlementType/tourOption 前缀行与 operation:security 行被读成正式字段', () => {
    const form = settingsFormOf(fixture);
    expect(form.settlementTypes).toStrictEqual([{ enabled: true, key: 'monthly', label: '月结' }]);
    expect(form.tourOptions).toStrictEqual([{ enabled: true, key: 'pickup', label: '含接送机' }]);
    expect(form.operationRules.operationPasswordRequired).toBe(true);
    expect(form.operationRules.passwordDigest).toBe(DIGEST);
  });

  it('保存体写正式字段，同时剔掉三种前缀行，且不把派生字段写回配置', () => {
    const payload = settingsPayloadOf(settingsFormOf(fixture));
    expect(payload.shortName).toBe('有单国旅');
    expect(payload.logoUrl).toBe('https://cdn.example.com/logo.png');
    expect(payload.fontSize).toBe('16');
    expect(payload.storageQuotaBytes).toBe(2 * 1024 * 1024 * 1024);
    expect(payload.settlementTypes).toStrictEqual([{ enabled: true, key: 'monthly', label: '月结' }]);
    expect(payload.tourOptions).toStrictEqual([{ enabled: true, key: 'pickup', label: '含接送机' }]);
    expect(payload.operationRules).toStrictEqual({
      operationPasswordRequired: true,
      passwordDigest: DIGEST,
      requirePasswordOnApprove: true,
      requirePasswordOnCancel: false,
      requirePasswordOnConfirm: true,
    });
    expect(payload.businessDictionary?.map((item) => item.key)).toStrictEqual([
      'routeType:outbound-group',
      'departureCity:beijing',
      'legacy',
    ]);
    expect(payload.businessDictionary?.[0]?.enabled).toBe(false);
    expect('storageUsedBytes' in payload).toBe(false);
    expect('routeTypeCounts' in payload).toBe(false);
  });

  it('保存体保留未在本页编辑的字段，并剔掉空字典项与空收款方式', () => {
    const form = settingsFormOf(fixture);
    form.businessDictionary = appendDictionaryRow(form.businessDictionary, 'other');
    form.paymentMethods.push({ customFields: [], key: '', label: '空' });
    const payload = settingsPayloadOf(form);
    expect(payload.contactPhone).toBeUndefined();
    expect(payload.address).toBe('上海市黄浦区');
    expect(payload.paymentMethods).toStrictEqual([
      {
        customFields: [{ key: 'account', label: '账号', value: '6222' }],
        key: 'bank',
        label: '银行转账',
      },
    ]);
    expect(payload.attachmentPolicy).toStrictEqual({
      allowedTypes: ['image/png'],
      maxBytes: 2048,
      maxPerEntity: 2,
    });
    expect(payload.orderRules).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: true,
      standardColumns: ['remark'],
    });
  });

  it('正式操作规则字段优先于老字典行，节点开关原样带回', () => {
    const withRules = companySettingsSchema.parse({
      data: {
        companyName: 'Beta',
        operationRules: {
          operationPasswordRequired: true,
          passwordDigest: DIGEST,
          requirePasswordOnApprove: false,
          requirePasswordOnCancel: true,
          requirePasswordOnConfirm: false,
        },
      },
      organizationId: 'a0000000-0000-4000-8000-000000000002',
      updatedAt: null,
      updatedBy: null,
      version: 3,
    });
    const form = settingsFormOf(withRules);
    expect(form.operationRules).toStrictEqual({
      operationPasswordRequired: true,
      passwordDigest: DIGEST,
      requirePasswordOnApprove: false,
      requirePasswordOnCancel: true,
      requirePasswordOnConfirm: false,
    });
    expect(settingsPayloadOf(form).operationRules).toStrictEqual({
      operationPasswordRequired: true,
      passwordDigest: DIGEST,
      requirePasswordOnApprove: false,
      requirePasswordOnCancel: true,
      requirePasswordOnConfirm: false,
    });
  });

  it('没设过密码时不往契约里塞空 passwordDigest', () => {
    const form = emptySettingsForm();
    expect(settingsPayloadOf(form).operationRules?.passwordDigest).toBeUndefined();
  });

  it('存储用量条：配额为 0 时百分比按 0，不产生 NaN；字节格式化走 1024 进制', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024 * 3)).toBe('3 MB');
    expect(storageUsageOf({ storageQuotaBytes: 0, storageUsedBytes: 2048 })).toStrictEqual({
      percent: 0,
      quotaText: '0 B',
      usedText: '2 KB',
    });
    expect(storageUsageOf({ storageQuotaBytes: 1024, storageUsedBytes: 512 }).percent).toBe(50);
    expect(storageUsageOf({ storageQuotaBytes: 1024, storageUsedBytes: 4096 }).percent).toBe(100);
  });

  it('字号六档与 i18n 键一一对应', () => {
    const options = fontSizeOptions();
    expect(options.map((option) => option.value)).toStrictEqual(['12', '13', '14', '15', '16', '18']);
    expect(options.map((option) => option.labelKey)).toStrictEqual([
      'settings-pages.company.fontSize12',
      'settings-pages.company.fontSize13',
      'settings-pages.company.fontSize14',
      'settings-pages.company.fontSize15',
      'settings-pages.company.fontSize16',
      'settings-pages.company.fontSize18',
    ]);
  });

  it('字典行按分组增删，互不影响其它分组', () => {
    const rows = settingsFormOf(fixture).businessDictionary;
    expect(dictionaryRowsOf(rows, 'routeType')).toHaveLength(1);
    const added = appendDictionaryRow(rows, 'routeType');
    expect(dictionaryRowsOf(added, 'routeType')).toHaveLength(2);
    expect(dictionaryRowsOf(added, 'departureCity')).toHaveLength(1);
    const removed = removeDictionaryRow(added, 'routeType', 0);
    expect(dictionaryRowsOf(removed, 'routeType').map((row) => row.value)).toEqual(['']);
    expect(dictionaryRowsOf(removed, 'departureCity')).toHaveLength(1);
  });

  it('主题只有深色/浅色两档；system 未改动时按浅色展示', () => {
    expect(themeChoiceOf('dark')).toBe('dark');
    expect(themeChoiceOf('light')).toBe('light');
    expect(themeChoiceOf('system')).toBe('light');
    expect(themeChoiceOf(undefined)).toBe('light');
  });

  it('服务端没有订单规则时不凭空造一个，避免给契约塞空对象', () => {
    const noOrderRules = companySettingsSchema.parse({
      data: { companyName: 'Beta Travel' },
      organizationId: 'a0000000-0000-4000-8000-000000000003',
      updatedAt: null,
      updatedBy: null,
      version: 1,
    });
    const form = settingsFormOf(noOrderRules);
    expect(form.approvalRules).toStrictEqual({ minApprovalSteps: 1, selfApproval: false });
    expect(form.orderRules).toBeUndefined();
    expect(settingsPayloadOf(form).orderRules).toBeUndefined();
  });
});
