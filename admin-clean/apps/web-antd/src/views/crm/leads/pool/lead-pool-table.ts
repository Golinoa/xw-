import type { Lead, LeadStage } from '@erp/contracts';

import { idleDays, isPoolLead, LEAD_RECYCLE_DAYS, maskPhone } from '../lead-display';

/**
 * 公海页表格层（无 Vue、无 IO）。
 *
 * 目标站表头（leads_pool.json）：姓名 手机 目的地 出发城市 出行日期 预算 阶段 来源
 * 原负责人 创建时间 操作。逐列对应真实字段：
 * - 姓名/手机/目的地/出发城市/出行日期/预算/阶段/来源/创建时间 → leadSchema 直接有；
 * - 「原负责人」→ 契约里没有这个字段（线索只有一个 owner_id，回公海时被清空，
 *   历史负责人没有任何留痕）。这里给空串由页面显示「—」，并在报告里列为后端缺口，
 *   不拿当前负责人冒充。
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
  /** 契约无此字段，恒为空串。 */
  originalOwner: string;
  source: string;
  stage: LeadStage;
  stale: boolean;
  version: number;
}

function contactOf(lead: Pick<Lead, 'phone' | 'wechat'>): string {
  const phone = (lead.phone ?? '').trim();
  if (phone !== '') return maskPhone(phone);
  return maskPhone((lead.wechat ?? '').trim());
}

export function toPoolTableRow(lead: Lead, now: Date): PoolTableRow {
  const days = idleDays(lead, now);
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
    originalOwner: '',
    source: lead.source ?? '',
    stage: lead.stage,
    stale: days > LEAD_RECYCLE_DAYS,
    version: lead.version,
  };
}

/** 与服务端 claim_lead 同口径再筛一遍：后端忽略 inPool 时不会渲染必然失败的认领按钮。 */
export function toPoolTableRows(leads: readonly Lead[], now: Date): PoolTableRow[] {
  return leads.filter((lead) => isPoolLead(lead)).map((lead) => toPoolTableRow(lead, now));
}
