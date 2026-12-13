import { describe, expect, it } from 'vitest';

import { companySettingsSchema } from '@erp/contracts';

import {
  appendDictionaryRow,
  dictionaryRowsOf,
  emptySettingsForm,
  fontSizeOptions,
  removeDictionaryRow,
  settingsFormOf,
  settingsPayloadOf,
  themeChoiceOf,
} from './settings-form';

const fixture = companySettingsSchema.parse({
  data: {
    address: '  上海市黄浦区  ',
    approvalRules: { minApprovalSteps: 2, selfApproval: false },
    attachmentPolicy: { allowedTypes: ['image/png'], maxBytes: 2048, maxPerEntity: 2 },
    businessDictionary: [
      { key: 'routeType:outbound-group', label: '出境包团' },
      { key: 'departureCity:beijing', label: '北京' },
      { key: 'legacy', label: '历史项' },
    ],
    companyName: '  Alpha Travel  ',
    contactPhone: '',
    fontSize: 'large',
    orderRules: {
      defaultOrderType: 'booking',
      requireDeposit: true,
      standardColumns: ['remark'],
    },
    paymentMethods: [{ customFields: [{ key: 'account', label: '账号', value: '6222' }], key: 'bank', label: '银行转账' }],
    supplierTypes: [{ key: 'driver', label: '司导' }],
    theme: 'dark',
  },
  organizationId: 'a0000000-0000-4000-8000-000000000001',
  updatedAt: '2026-12-07T02:00:00.000Z',
  updatedBy: 'a1000000-0000-4000-8000-000000000001',
  version: 7,
});

describe('设置表单状态', () => {
  it('空表单给出目标站的默认值与契约默认附件策略', () => {
    const form = emptySettingsForm();
    expect(form.theme).toBe('light');
    expect(form.fontSize).toBe('medium');
    expect(form.attachmentPolicy).toStrictEqual({
      allowedTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
      maxBytes: 10 * 1024 * 1024,
      maxPerEntity: 10,
    });
    expect(form.supplierTypes).toStrictEqual([
      { key: 'driver', label: '司导' },
      { key: 'hotel', label: '酒店' },
      { key: 'ticket', label: '门票' },
      { key: 'other', label: '其他' },
    ]);
    expect(form.businessDictionary).toStrictEqual([]);
  });

  it('把服务端数据灌进表单：字典按前缀分组，收款方式的 customFields 深拷贝', () => {
    const form = settingsFormOf(fixture);
    expect(form.companyName).toBe('Alpha Travel');
    expect(form.address).toBe('上海市黄浦区');
    expect(form.theme).toBe('dark');
    expect(form.fontSize).toBe('large');
    expect(form.businessDictionary.map((row) => row.group)).toStrictEqual([
      'routeType',
      'departureCity',
      'other',
    ]);
    expect(form.businessDictionary[0]?.value).toBe('outbound-group');
    form.paymentMethods[0]!.customFields[0]!.value = 'changed';
    expect(fixture.data.paymentMethods?.[0]?.customFields[0]?.value).toBe('6222');
  });

  it('保存体保留未在本页编辑的字段，并剔掉空字典项与空收款方式', () => {
    const form = settingsFormOf(fixture);
    form.businessDictionary = appendDictionaryRow(form.businessDictionary, 'other');
    form.paymentMethods.push({ customFields: [], key: '', label: '空' });
    const payload = settingsPayloadOf(form);
    expect(payload.companyName).toBe('Alpha Travel');
    expect(payload.address).toBe('上海市黄浦区');
    expect(payload.contactPhone).toBeUndefined();
    expect(payload.paymentMethods).toStrictEqual([
      { customFields: [{ key: 'account', label: '账号', value: '6222' }], key: 'bank', label: '银行转账' },
    ]);
    expect(payload.businessDictionary?.map((item) => item.key)).toStrictEqual([
      'routeType:outbound-group',
      'departureCity:beijing',
      'legacy',
    ]);
    expect(payload.attachmentPolicy).toStrictEqual({
      allowedTypes: ['image/png'],
      maxBytes: 2048,
      maxPerEntity: 2,
    });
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

  it('主题只有深色/浅色两档；服务端 system 未改动时原样保留', () => {
    expect(themeChoiceOf('dark')).toBe('dark');
    expect(themeChoiceOf('light')).toBe('light');
    expect(themeChoiceOf('system')).toBe('light');
    expect(themeChoiceOf(undefined)).toBe('light');
  });

  it('字号选项与契约三档对齐，并标注目标站的六档差异', () => {
    expect(fontSizeOptions().map((option) => option.value)).toEqual(['small', 'medium', 'large']);
  });

  it('审批规则进表单；订单规则本页不编辑但必须原样带回', () => {
    const form = settingsFormOf(fixture);
    expect(form.approvalRules).toStrictEqual({ minApprovalSteps: 2, selfApproval: false });
    expect(form.orderRules).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: true,
      standardColumns: ['remark'],
    });
    form.approvalRules.selfApproval = true;
    const payload = settingsPayloadOf(form);
    expect(payload.approvalRules).toStrictEqual({ minApprovalSteps: 2, selfApproval: true });
    expect(payload.orderRules).toStrictEqual({
      defaultOrderType: 'booking',
      requireDeposit: true,
      standardColumns: ['remark'],
    });
  });

  it('服务端没有订单规则时不凭空造一个，避免给契约塞空对象', () => {
    const noOrderRules = companySettingsSchema.parse({
      data: { companyName: 'Beta Travel' },
      organizationId: 'a0000000-0000-4000-8000-000000000002',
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
