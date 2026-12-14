import type { LeadSettings } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  LEAD_SETTINGS_DEFAULTS,
  LEAD_SETTINGS_LIMITS,
  leadSettingsForm,
  leadSettingsPayload,
  recycleRuleRows,
  sameLeadSettings,
  stageConfigRows,
} from './lead-settings-config';

/** 服务端 get_lead_settings() 的真实返回形状（jsonb 对象）。 */
function settings(overrides: Partial<LeadSettings> = {}): LeadSettings {
  return {
    allowDuplicatePhone: false,
    assignLimit: 20,
    autoRecycleDays: 7,
    recycleRule: 'auto',
    updatedAt: null,
    updatedByName: null,
    ...overrides,
  };
}

describe('leadSettingsForm', () => {
  it('服务端没有配置行时落到同一组默认值（20 / 7 / auto / false）', () => {
    expect(leadSettingsForm(null)).toEqual({
      allowDuplicatePhone: false,
      assignLimit: 20,
      autoRecycleDays: 7,
      recycleRule: 'auto',
    });
    expect(leadSettingsForm(null)).toEqual(LEAD_SETTINGS_DEFAULTS);
  });

  it('服务端已保存的值原样进表单', () => {
    const form = leadSettingsForm(
      settings({
        allowDuplicatePhone: true,
        assignLimit: 30,
        autoRecycleDays: 14,
        recycleRule: 'manual',
        updatedAt: '2026-12-16T00:00:00.000Z',
        updatedByName: '马总',
      }),
    );
    expect(form).toEqual({
      allowDuplicatePhone: true,
      assignLimit: 30,
      autoRecycleDays: 14,
      recycleRule: 'manual',
    });
    // updatedAt/updatedByName 是服务端回填的元数据，不进表单
    expect(form).not.toHaveProperty('updatedByName');
  });

  it('越界数字夹回 CHECK 区间，未知枚举与非法布尔退回默认', () => {
    const form = leadSettingsForm(
      {
        allowDuplicatePhone: null,
        assignLimit: 5000,
        autoRecycleDays: -3,
        recycleRule: 'weekly',
      } as never,
    );
    expect(form).toEqual({
      allowDuplicatePhone: false,
      assignLimit: LEAD_SETTINGS_LIMITS.assignLimit.max,
      autoRecycleDays: LEAD_SETTINGS_LIMITS.autoRecycleDays.min,
      recycleRule: 'auto',
    });
  });
});

describe('leadSettingsPayload', () => {
  it('只提交四个可改字段，且与迁移的 requested_* 语义一致', () => {
    expect(
      leadSettingsPayload({
        allowDuplicatePhone: true,
        assignLimit: 50,
        autoRecycleDays: 30,
        recycleRule: 'manual',
      }),
    ).toEqual({
      allowDuplicatePhone: true,
      assignLimit: 50,
      autoRecycleDays: 30,
      recycleRule: 'manual',
    });
  });

  it('输入框里的空值/小数/越界在提交前收敛，不把 400 留到服务端', () => {
    const payload = leadSettingsPayload({
      allowDuplicatePhone: false,
      assignLimit: 12.7,
      autoRecycleDays: 999,
      recycleRule: 'manual',
    });
    expect(payload.assignLimit).toBe(12);
    expect(payload.autoRecycleDays).toBe(365);
  });
});

describe('sameLeadSettings', () => {
  const saved = { allowDuplicatePhone: false, assignLimit: 20, autoRecycleDays: 7, recycleRule: 'auto' } as const;

  it('四个字段全等才算一致（保存后回读的判断口径）', () => {
    expect(sameLeadSettings({ ...saved }, { ...saved })).toBe(true);
  });

  it('任一字段变化都算不一致', () => {
    expect(sameLeadSettings({ ...saved, assignLimit: 21 }, { ...saved })).toBe(false);
    expect(sameLeadSettings({ ...saved, autoRecycleDays: 8 }, { ...saved })).toBe(false);
    expect(sameLeadSettings({ ...saved, allowDuplicatePhone: true }, { ...saved })).toBe(false);
    expect(sameLeadSettings({ ...saved, recycleRule: 'manual' }, { ...saved })).toBe(false);
  });
});

describe('recycleRuleRows', () => {
  it('两个选项对应契约枚举，文案走 i18n 键', () => {
    expect(recycleRuleRows()).toEqual([
      { labelKey: 'leadSettings.recycleRuleAuto', rule: 'auto' },
      { labelKey: 'leadSettings.recycleRuleManual', rule: 'manual' },
    ]);
  });
});

describe('stageConfigRows', () => {
  const rows = stageConfigRows();

  it('六个阶段按契约顺序排列，序号从 1 开始', () => {
    expect(rows.map((row) => row.stage)).toEqual([
      'new',
      'contacting',
      'quoting',
      'proposal',
      'won',
      'lost',
    ]);
    expect(rows.map((row) => row.index)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('每行给 i18n 键与颜色', () => {
    expect(rows[0]).toMatchObject({ color: 'blue', labelKey: 'leads.stageNew' });
  });

  it('只有成交/放弃是终态标记', () => {
    expect(rows.filter((row) => row.isWon).map((row) => row.stage)).toEqual(['won']);
    expect(rows.filter((row) => row.isLost).map((row) => row.stage)).toEqual(['lost']);
  });
});
