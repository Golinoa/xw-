import type { Lead, LeadStage } from '@erp/contracts';

import { idleDays, isPoolLead, LEAD_RECYCLE_DAYS, maskPhone } from '../lead-display';

/**
 * 公海页的纯逻辑层（无 Vue、无 IO）。
 *
 * 公海判定必须与服务端 claim_lead 完全一致：owner_id 为空**且**未转客户，
 * 缺一条就会渲染出一个点不动的「认领」按钮（服务端回 409/403）。
 * 这里不重新发明规则，直接复用 lead-display 的 isPoolLead。
 */

export interface PoolRow {
  budgetMax: null | number;
  budgetMin: null | number;
  /** 已脱敏的联系方式；原号只留在用户输入里，不进列表状态。 */
  contact: string;
  createdAt: string;
  destination: string;
  id: string;
  /** 距上次跟进（没有则从创建起算）的天数，用来标注「即将回收」。 */
  idleDays: number;
  name: string;
  source: string;
  stage: LeadStage;
  /** 超过服务端 7 天阈值：下次回收跑批就会把它清空负责人。 */
  stale: boolean;
  version: number;
}

/**
 * 联系方式优先电话、其次微信。空字符串不等于「有电话」：线索表单允许留空串，
 * 若直接 phone ?? wechat，带微信的线索会被渲染成空白联系方式。
 */
export function contactOf(lead: Pick<Lead, 'phone' | 'wechat'>): string {
  const phone = (lead.phone ?? '').trim();
  if (phone !== '') return maskPhone(phone);
  return maskPhone((lead.wechat ?? '').trim());
}

export function toPoolRow(lead: Lead, now: Date): PoolRow {
  const days = idleDays(lead, now);
  return {
    budgetMax: lead.budgetMax,
    budgetMin: lead.budgetMin,
    contact: contactOf(lead),
    createdAt: lead.createdAt,
    destination: lead.destination ?? '',
    id: lead.id,
    idleDays: days,
    name: lead.name,
    source: lead.source ?? '',
    stage: lead.stage,
    stale: days > LEAD_RECYCLE_DAYS,
    version: lead.version,
  };
}

/**
 * 服务端已经按 inPool 过滤过，这里再筛一遍是防御：后端一旦忽略这个参数，
 * 已分配的线索会混进公海页，用户点「认领」必然失败。宁可少显示，也不给必然报错的按钮。
 */
export function toPoolRows(leads: readonly Lead[], now: Date): PoolRow[] {
  return leads.filter((lead) => isPoolLead(lead)).map((lead) => toPoolRow(lead, now));
}

export type PoolSort = 'createdDesc' | 'idleDesc';

/** 默认按「闲置最久」排：公海里最该先被接手的，就是放得最久的那条。 */
export function sortPoolRows(rows: readonly PoolRow[], sort: PoolSort): PoolRow[] {
  const copy = [...rows];
  if (sort === 'createdDesc') {
    return copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  return copy.sort((a, b) => b.idleDays - a.idleDays || a.id.localeCompare(b.id));
}

export interface PoolSummary {
  claimable: number;
  stale: number;
  total: number;
}

export function poolSummary(rows: readonly PoolRow[]): PoolSummary {
  let stale = 0;
  for (const row of rows) if (row.stale) stale += 1;
  return { claimable: rows.length, stale, total: rows.length };
}

/** 认领按钮可点 = 有订单写权限。是否仍在公海由列表来源保证（toPoolRows 已筛）。 */
export function canClaim(canWrite: boolean): boolean {
  return canWrite;
}

/** 回收提示只在真的接近阈值时出现，避免每行都挂一个红字。 */
export function staleHintKey(row: PoolRow): '' | 'leadPool.staleNow' | 'leadPool.staleSoon' {
  if (row.idleDays > LEAD_RECYCLE_DAYS) return 'leadPool.staleNow';
  if (row.idleDays >= LEAD_RECYCLE_DAYS - 1) return 'leadPool.staleSoon';
  return '';
}
