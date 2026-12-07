import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_SUPPLIER_TYPES,
} from '@erp/contracts';

import {
  approvalView,
  attachmentView,
  businessDictionaryRows,
  formatBytes,
  hasLeadDictionary,
  paymentMethodRows,
  settingsVersionText,
  supplierTypeRows,
} from './lead-settings-display';

describe('formatBytes', () => {
  it('小于 1KB 按字节显示', () => {
    expect(formatBytes(512)).toBe('512 B');
  });

  it('整 MB 去掉多余小数：10 MB 而不是 10.0 MB', () => {
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
  });

  it('带小数时保留一位', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('非法或负数给「—」', () => {
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });

  it('0 显示 0 B', () => {
    expect(formatBytes(0)).toBe('0 B');
  });
});

describe('attachmentView', () => {
  it('租户没配时回落契约默认值并标 isDefault', () => {
    const view = attachmentView(null);
    expect(view.isDefault).toBe(true);
    expect(view.maxBytes).toBe(10 * 1024 * 1024);
    expect(view.maxPerEntity).toBe(10);
    expect(view.allowedTypes).toContain('application/pdf');
  });

  it('配了就用租户值，不再标默认', () => {
    const view = attachmentView({
      attachmentPolicy: { allowedTypes: ['image/png'], maxBytes: 2048, maxPerEntity: 3 },
    });
    expect(view).toEqual({
      allowedTypes: ['image/png'],
      isDefault: false,
      maxBytes: 2048,
      maxPerEntity: 3,
    });
  });

  it('返回的是副本，改动不会污染契约常量', () => {
    const view = attachmentView(null);
    view.allowedTypes.push('video/mp4');
    expect(attachmentView(null).allowedTypes).not.toContain('video/mp4');
  });

  it('空对象等同未配置', () => {
    expect(attachmentView({}).isDefault).toBe(true);
  });
});

describe('approvalView', () => {
  it('未配置时不允许自审、最少一级', () => {
    expect(approvalView(null)).toEqual({ minApprovalSteps: 1, selfApproval: false });
  });

  it('只配了自审时级数取默认 1', () => {
    expect(approvalView({ approvalRules: { selfApproval: true } })).toEqual({
      minApprovalSteps: 1,
      selfApproval: true,
    });
  });

  it('原样透出配置的三级审批', () => {
    expect(approvalView({ approvalRules: { minApprovalSteps: 3, selfApproval: false } })).toEqual({
      minApprovalSteps: 3,
      selfApproval: false,
    });
  });
});

describe('supplierTypeRows', () => {
  it('未配置时用契约默认四项，含司导', () => {
    const rows = supplierTypeRows(null);
    expect(rows).toHaveLength(DEFAULT_SUPPLIER_TYPES.length);
    expect(rows.map((item) => item.label)).toContain('司导');
  });

  it('空数组也回落默认值', () => {
    expect(supplierTypeRows({ supplierTypes: [] })).toHaveLength(DEFAULT_SUPPLIER_TYPES.length);
  });

  it('配了就用租户值', () => {
    expect(supplierTypeRows({ supplierTypes: [{ key: 'car', label: '包车' }] })).toEqual([
      { key: 'car', label: '包车' },
    ]);
  });
});

describe('paymentMethodRows', () => {
  it('未配置时用契约默认四项', () => {
    expect(paymentMethodRows(null)).toHaveLength(DEFAULT_PAYMENT_METHODS.length);
  });

  it('租户自定义收款方式原样透出', () => {
    expect(paymentMethodRows({ paymentMethods: [{ customFields: [], key: 'pos', label: 'POS' }] })).toEqual([
      { key: 'pos', label: 'POS' },
    ]);
  });
});

describe('businessDictionaryRows', () => {
  it('未配置时是空数组，页面显示「未配置」', () => {
    expect(businessDictionaryRows(null)).toEqual([]);
  });

  it('租户键值原样映射', () => {
    expect(businessDictionaryRows({ businessDictionary: [{ key: 'a', label: '甲' }] })).toEqual([
      { key: 'a', label: '甲' },
    ]);
  });
});

describe('hasLeadDictionary', () => {
  it('契约没有线索字典字段，恒 false', () => {
    expect(hasLeadDictionary()).toBe(false);
  });
});

describe('settingsVersionText', () => {
  it('没有设置时给「—」', () => {
    expect(settingsVersionText(null)).toBe('—');
  });

  it('有设置时显示版本号', () => {
    expect(
      settingsVersionText({
        data: {},
        organizationId: 'org-1',
        updatedAt: null,
        updatedBy: null,
        version: 12,
      }),
    ).toBe('v12');
  });
});
