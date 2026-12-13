import type { Lead, LeadStage } from '@erp/contracts';

import { isLeadStage, LEAD_STAGES_ORDER } from '../lead-display';

/**
 * 线索列表页的纯逻辑层：URL query ↔ 筛选状态（无 Vue、无 IO）。
 *
 * 目标站仪表盘把筛选作为深链写进地址栏（leads.html:1450-1490）：
 *   /leads/list?follow_up=today   （今日待跟进 / 查看全部 / 快速跟进）
 *   /leads/list?follow_up=overdue （超时客户 / 处理超时）
 *   /leads/list?stage=报价中      （待报价客户）
 *   /leads/list?stage=方案确认    （待成交客户）
 * 所以列表页必须能读懂这两种参数并在刷新后保持。stage 同时接受中文阶段名（目标站
 * 的写法）与机器值（本仓 URL 用机器值回写，避免中文被二次编码后不可读）。
 */

export const STAGE_TARGET_LABELS: Record<LeadStage, string> = {
  contacting: '需求沟通',
  lost: '已放弃',
  new: '新线索',
  proposal: '方案确认',
  quoting: '报价中',
  won: '已成单',
};

const TARGET_LABEL_TO_STAGE = new Map<string, LeadStage>(
  LEAD_STAGES_ORDER.map((stage) => [STAGE_TARGET_LABELS[stage], stage]),
);

export type FollowUpFilter = '' | 'overdue' | 'today';

export interface ListQueryState {
  followUp: FollowUpFilter;
  ownerId: string;
  page: number;
  pageSize: number;
  stage: '' | LeadStage;
}

/** query 值可能是 string、string[] 或不存在，先归一成单个字符串。 */
function firstValue(value: unknown): string {
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === 'string');
    return typeof first === 'string' ? first : '';
  }
  return typeof value === 'string' ? value : '';
}

/** 阶段参数：机器值直通，中文名按目标站的书写映射，未知值等于不筛选。 */
export function stageFromQuery(value: unknown): '' | LeadStage {
  const raw = firstValue(value).trim();
  if (raw === '') return '';
  if (isLeadStage(raw)) return raw;
  return TARGET_LABEL_TO_STAGE.get(raw) ?? '';
}

function positiveInt(value: unknown, fallback: number): number {
  const raw = firstValue(value).trim();
  if (raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return parsed;
}

export function parseListQuery(
  query: Record<string, unknown>,
  fallbackPageSize: number,
): ListQueryState {
  const followUpRaw = firstValue(query.follow_up).trim();
  const followUp: FollowUpFilter =
    followUpRaw === 'today' || followUpRaw === 'overdue' ? followUpRaw : '';
  return {
    followUp,
    ownerId: firstValue(query.owner).trim(),
    page: positiveInt(query.page, 1),
    pageSize: positiveInt(query.pageSize, fallbackPageSize),
    stage: stageFromQuery(query.stage),
  };
}

/** 反向：只写非默认项，地址栏保持干净；阶段写机器值，刷新后能解析回同一状态。 */
export function toListQuery(
  state: ListQueryState,
  defaultPageSize: number,
): Record<string, string> {
  const query: Record<string, string> = {};
  if (state.page > 1) query.page = String(state.page);
  if (state.pageSize !== defaultPageSize) query.pageSize = String(state.pageSize);
  if (state.stage) query.stage = state.stage;
  if (state.ownerId) query.owner = state.ownerId;
  if (state.followUp) query.follow_up = state.followUp;
  return query;
}

function isClosed(lead: Pick<Lead, 'stage'>): boolean {
  return lead.stage === 'won' || lead.stage === 'lost';
}

/**
 * 跟进时间筛选。
 *
 * 契约事实：leadListQuerySchema 只有 page/pageSize/sort/order/stage/ownerId/inPool，
 * 没有 follow_up / 日期区间字段，服务端无法按跟进时间过滤。所以这一档如实降级为
 * 「在本页结果里过滤」，并在页面上标出（见报告「需要后端补的字段」）。
 */
export function matchesFollowUp(
  lead: Pick<Lead, 'nextFollowUpAt' | 'stage'>,
  mode: FollowUpFilter,
  today: string,
  now: Date = new Date(),
): boolean {
  if (mode === '') return true;
  if (!lead.nextFollowUpAt || isClosed(lead)) return false;
  const due = new Date(lead.nextFollowUpAt);
  if (Number.isNaN(due.getTime())) return false;
  if (mode === 'today') return lead.nextFollowUpAt.slice(0, 10) === today;
  return due.getTime() < now.getTime();
}

export function applyFollowUp(
  leads: readonly Lead[],
  mode: FollowUpFilter,
  today: string,
  now: Date = new Date(),
): Lead[] {
  if (mode === '') return [...leads];
  return leads.filter((lead) => matchesFollowUp(lead, mode, today, now));
}

/** 分页窗口：目标站只给 « ‹ › »，中间的页码要限宽，20 页不能平铺 20 个按钮。 */
export function pageWindow(page: number, pages: number, span = 5): number[] {
  const total = Math.max(1, Math.trunc(pages) || 1);
  const width = Math.max(1, Math.min(span, total));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), total);
  const half = Math.floor(width / 2);
  let start = current - half;
  if (start < 1) start = 1;
  if (start + width - 1 > total) start = total - width + 1;
  return Array.from({ length: width }, (_, index) => start + index);
}
