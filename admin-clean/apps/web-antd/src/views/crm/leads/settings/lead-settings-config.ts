import type { LeadStage } from '@erp/contracts';

import {
  LEAD_RECYCLE_DAYS,
  LEAD_STAGE_TAG_COLORS,
  LEAD_STAGES_ORDER,
  stageLabelKey,
} from '../lead-display';

/**
 * 线索设置页的配置视图（无 Vue、无 IO）。
 *
 * 目标站 /leads/settings 是两块：公海设置（超时天数 + 说明）、阶段管理（六行阶段，
 * 每行带成交/放弃标记，底部「添加阶段」「保存设置」）。本仓的真实能力：
 * - 超时天数：写死在数据库函数 public.recycle_stale_leads（
 *   udone/supabase/migrations/20261119000007_crm_lead_pool.sql:96，条件
 *   last_follow_up_at < now() - interval '7 days'），没有任何读写端点；
 * - 阶段：@erp/contracts 的 LEAD_STAGES 是六态枚举，不能增删（数据库有 CHECK 约束）。
 * 所以这页只读展示真实配置，编辑入口置灰，缺口写进报告，不伪造一份能保存的假配置。
 */

export interface PoolTimeoutView {
  days: number;
  /** 服务端没有写接口：输入框只读，保存按钮置灰。 */
  editable: boolean;
}

export function poolTimeoutView(): PoolTimeoutView {
  return { days: LEAD_RECYCLE_DAYS, editable: false };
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
