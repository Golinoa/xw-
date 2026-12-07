import type { Lead } from '@erp/contracts';

import { canTransition, isLeadStage, maskPhone } from '../lead-display';

/**
 * 线索「回收站」页的纯逻辑层（无 Vue、无 IO）。
 *
 * 事实：leads 表没有 deleted_at 列，@erp/contracts 也没有任何线索删除/恢复端点。
 * 服务端 migration 20261119000007_crm_lead_pool.sql 里只有 recycle_stale_leads
 * （把闲置 7 天的线索 owner_id 清空回公海）与 follow_up（改阶段）。这条业务里
 * 「放弃」就是 stage = lost，没有第二种删除语义。本页如实按 lost 展示，不伪造恢复调用。
 */

export interface TrashRow {
  contact: string;
  createdAt: string;
  id: string;
  name: string;
  ownerName: null | string;
  stage: string;
  version: number;
}

/** 与公海页同一口径：空串不算填了电话，先看电话再看微信。 */
export function contactOf(lead: Pick<Lead, 'phone' | 'wechat'>): string {
  const phone = (lead.phone ?? '').trim();
  if (phone !== '') return maskPhone(phone);
  return maskPhone((lead.wechat ?? '').trim());
}

export function toTrashRow(lead: Lead): TrashRow {
  return {
    contact: contactOf(lead),
    createdAt: lead.createdAt,
    id: lead.id,
    name: lead.name,
    ownerName: lead.ownerName,
    stage: lead.stage,
    version: lead.version,
  };
}

/**
 * 只保留 lost 阶段。服务端按 stage 过滤，这里再筛一次：混进「新线索」会让
 * 「恢复」按钮指向一条本来就没被放弃的线索，改了阶段就是改业务事实。
 */
export function toTrashRows(leads: readonly Lead[]): TrashRow[] {
  return leads.filter((lead) => lead.stage === 'lost').map((lead) => toTrashRow(lead));
}

export interface TrashSummary {
  owned: number;
  total: number;
  unowned: number;
}

export function trashSummary(rows: readonly TrashRow[]): TrashSummary {
  let unowned = 0;
  for (const row of rows) if (!row.ownerName) unowned += 1;
  return { owned: rows.length - unowned, total: rows.length, unowned };
}

/** 恢复 = 把阶段改回「需求沟通」；只有 lost 能恢复。 */
export function canRestore(row: TrashRow): boolean {
  return isLeadStage(row.stage) && canTransition(row.stage, 'contacting');
}

/** 恢复正文要满足 followUpLead 的 1..500 约束，姓名过长时截断，别让请求被 400。 */
export const RESTORE_DETAIL_MAX = 500;

export function restoreDetail(row: TrashRow): string {
  return `从线索回收站恢复：${row.name}`;
}

export function clampRestoreDetail(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= RESTORE_DETAIL_MAX ? trimmed : trimmed.slice(0, RESTORE_DETAIL_MAX);
}
