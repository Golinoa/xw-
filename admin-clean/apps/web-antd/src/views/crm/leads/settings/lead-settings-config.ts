import type {
  LeadRecycleRule,
  LeadSettings,
  LeadStage,
  UpdateLeadSettingsRequest,
} from '@erp/contracts';

import { LEAD_RECYCLE_RULES } from '@erp/contracts';

import { LEAD_STAGE_TAG_COLORS, LEAD_STAGES_ORDER, stageLabelKey } from '../lead-display';

/**
 * 线索设置页的表单层（无 Vue、无 IO）。
 *
 * 真实链路：GET /api/leads/settings → rpc/get_lead_settings，PUT /api/leads/settings
 * → rpc/update_lead_settings，落表 public.lead_settings
 * （udone/supabase/migrations/20261216000009_lead_settings.sql）。
 * 服务端 recycle_stale_leads 每次跑批前读这张表：auto_recycle_days 是回收阈值
 * （0 = 当次跑批就回收），recycle_rule = 'manual' 时整批跳过。所以页面上的每个控件
 * 都对应一条真正生效的规则。
 *
 * 阶段是 lead_stage 封闭枚举（数据库 CHECK + @erp/contracts 的 LEAD_STAGES），
 * 服务端没有任何增删阶段的端点，这页只展示顺序，不给假按钮。
 */

export interface LeadSettingsForm {
  allowDuplicatePhone: boolean;
  assignLimit: number;
  autoRecycleDays: number;
  recycleRule: LeadRecycleRule;
}

/** 与服务端 CHECK 同区间：assign_limit 0..1000、auto_recycle_days 0..365。 */
export const LEAD_SETTINGS_LIMITS = {
  assignLimit: { max: 1000, min: 0 },
  autoRecycleDays: { max: 365, min: 0 },
} as const;

/** get_lead_settings() 在没有配置行时返回的同一组默认值（assoc 见迁移 20261216000009）。 */
export const LEAD_SETTINGS_DEFAULTS: LeadSettingsForm = {
  allowDuplicatePhone: false,
  assignLimit: 20,
  autoRecycleDays: 7,
  recycleRule: 'auto',
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function toRule(value: unknown): LeadRecycleRule {
  const text = typeof value === 'string' ? value : '';
  return (LEAD_RECYCLE_RULES as readonly string[]).includes(text)
    ? (text as LeadRecycleRule)
    : LEAD_SETTINGS_DEFAULTS.recycleRule;
}

/**
 * 服务端响应 → 表单：越界数字夹回合法区间，未知枚举退回默认。
 * 本地不把非法的东西摆到用户面前再让 400 去解释——服务端已经写坏了数据时，
 * 用户看到的是「能存的那个值」，不会点保存就报错。
 */
export function leadSettingsForm(settings: LeadSettings | null | undefined): LeadSettingsForm {
  if (!settings) return { ...LEAD_SETTINGS_DEFAULTS };
  const { assignLimit, autoRecycleDays } = LEAD_SETTINGS_LIMITS;
  return {
    allowDuplicatePhone: settings.allowDuplicatePhone === true,
    assignLimit: clampInt(settings.assignLimit, assignLimit.min, assignLimit.max, LEAD_SETTINGS_DEFAULTS.assignLimit),
    autoRecycleDays: clampInt(
      settings.autoRecycleDays,
      autoRecycleDays.min,
      autoRecycleDays.max,
      LEAD_SETTINGS_DEFAULTS.autoRecycleDays,
    ),
    recycleRule: toRule(settings.recycleRule),
  };
}

/** 表单 → PUT 请求体：只发四个可改字段，updatedAt/updatedByName 由服务端回填。 */
export function leadSettingsPayload(form: LeadSettingsForm): UpdateLeadSettingsRequest {
  const { assignLimit, autoRecycleDays } = LEAD_SETTINGS_LIMITS;
  return {
    allowDuplicatePhone: form.allowDuplicatePhone === true,
    assignLimit: clampInt(form.assignLimit, assignLimit.min, assignLimit.max, LEAD_SETTINGS_DEFAULTS.assignLimit),
    autoRecycleDays: clampInt(
      form.autoRecycleDays,
      autoRecycleDays.min,
      autoRecycleDays.max,
      LEAD_SETTINGS_DEFAULTS.autoRecycleDays,
    ),
    recycleRule: toRule(form.recycleRule),
  };
}

/** 「保存后回读是否一致」与「是否有未保存改动」共用一套比较，避免两处口径分叉。 */
export function sameLeadSettings(a: LeadSettingsForm, b: LeadSettingsForm): boolean {
  return (
    a.allowDuplicatePhone === b.allowDuplicatePhone &&
    a.assignLimit === b.assignLimit &&
    a.autoRecycleDays === b.autoRecycleDays &&
    a.recycleRule === b.recycleRule
  );
}

export interface RecycleRuleRow {
  labelKey: string;
  rule: LeadRecycleRule;
}

/** 回收规则选项：值与契约枚举一一对应，文案走 i18n。 */
export function recycleRuleRows(): RecycleRuleRow[] {
  return [
    { labelKey: 'leadSettings.recycleRuleAuto', rule: 'auto' },
    { labelKey: 'leadSettings.recycleRuleManual', rule: 'manual' },
  ];
}

export interface StageConfigRow {
  color: string;
  index: number;
  isLost: boolean;
  isWon: boolean;
  labelKey: string;
  stage: LeadStage;
}

/** 六行阶段：顺序即契约枚举顺序，第一个是默认阶段，won/lost 是终态。 */
export function stageConfigRows(): StageConfigRow[] {
  return LEAD_STAGES_ORDER.map((stage, index) => ({
    color: LEAD_STAGE_TAG_COLORS[stage],
    index: index + 1,
    isLost: stage === 'lost',
    isWon: stage === 'won',
    labelKey: stageLabelKey(stage),
    stage,
  }));
}
