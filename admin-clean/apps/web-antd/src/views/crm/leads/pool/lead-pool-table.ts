import type { Lead, LeadStage } from '@erp/contracts';

import { idleDays, isPoolLead, LEAD_RECYCLE_DAYS, maskPhone } from '../lead-display';

/**
 * 公海页表格层（无 Vue、无 IO）。
 *
 * 目标站表头（leads_pool.json）：姓名 手机 目的地 出发城市 出行日期 预算 阶段 来源
 * 原负责人 创建时间 操作。逐列对应真实字段：
 * - 姓名/手机/目的地/出发城市/出行日期/预算/阶段/来源/创建时间 → leadSchema 直接有；
 * - 「原负责人」→ leads.previous_owner_id：服务端 recycle_stale_leads 清空负责人时
 *   先把 owner_id 抄进 previous_owner_id，再由 lead-service 的 ownerNames 换成
 *   previousOwnerName。ownerName 是「现在归谁」，previousOwnerName 是「上次归谁」，
 *   两者不互相冒充；从未被回收过的线索是空串，页面显示「—」。
 * - 「闲置天数 / 超阈值」按服务端线索设置有阈值（lead_settings.auto_recycle_days）：
 *   页面把配置值传进来；recycle_rule = 'manual' 时没有跑批，传 null，一律不标红。
 */

export interface PoolTableRow {
  budgetMax: null | number;
  budgetMin: null | number;
  createdAt: string;
  departureCity: string;
  destination: string;
  expectedDate: string;
  id: string;
  idleDays: number;
  name: string;
  /** 已脱敏：前 3 后 4，中间掩码。 */
  phone: string;
  /** 上一次的负责人（previousOwnerName）；从未被回收过是空串。 */
  previousOwner: string;
  source: string;
  stage: LeadStage;
  stale: boolean;
  version: number;
}

/** null = 手动回收（服务端不跑批），此时不会有任何行被判为「已超阈值」。 */
export type RecycleThreshold = null | number;

function thresholdOf(value: RecycleThreshold): null | number {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return LEAD_RECYCLE_DAYS;
  return Math.max(0, Math.trunc(value));
}

function contactOf(lead: Pick<Lead, 'phone' | 'wechat'>): string {
  const phone = (lead.phone ?? '').trim();
  if (phone !== '') return maskPhone(phone);
  return maskPhone((lead.wechat ?? '').trim());
}

function previousOwnerOf(lead: Pick<Lead, 'previousOwnerName'>): string {
  return (lead.previousOwnerName ?? '').trim();
}

export function toPoolTableRow(
  lead: Lead,
  now: Date,
  thresholdDays: RecycleThreshold = LEAD_RECYCLE_DAYS,
): PoolTableRow {
  const days = idleDays(lead, now);
  const threshold = thresholdOf(thresholdDays);
  return {
    budgetMax: lead.budgetMax,
    budgetMin: lead.budgetMin,
    createdAt: lead.createdAt,
    departureCity: lead.departureCity ?? '',
    destination: lead.destination ?? '',
    expectedDate: lead.expectedDate ?? '',
    id: lead.id,
    idleDays: days,
    name: lead.name,
    phone: contactOf(lead),
    previousOwner: previousOwnerOf(lead),
    source: lead.source ?? '',
    stage: lead.stage,
    stale: threshold !== null && days > threshold,
    version: lead.version,
  };
}

/** 与服务端 claim_lead 同口径再筛一遍：后端忽略 inPool 时不会渲染必然失败的认领按钮。 */
export function toPoolTableRows(
  leads: readonly Lead[],
  now: Date,
  thresholdDays: RecycleThreshold = LEAD_RECYCLE_DAYS,
): PoolTableRow[] {
  return leads
    .filter((lead) => isPoolLead(lead))
    .map((lead) => toPoolTableRow(lead, now, thresholdDays));
}
