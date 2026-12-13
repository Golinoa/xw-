import type { Lead } from '@erp/contracts';

import { maskPhone } from '../lead-display';

/**
 * 回收站表格层（无 Vue、无 IO）。
 *
 * 目标站表头（leads_trash.json）：编号 姓名 手机 目的地 出发城市 出行日期 预算 阶段
 * 来源 负责人 删除时间 操作。两列需要如实说明：
 * - 「编号」：线索没有业务单号，用 id 前八位大写（#3F2A91C4），仍可回到原记录；
 * - 「删除时间」：leads 表没有 deleted_at，契约也没有删除端点。放弃 = stage 改成
 *   lost，那一次 follow_up 会写 last_follow_up_at，所以用 last_follow_up_at 作为
 *   放弃时刻，缺失时退回 created_at。页面上如实标注口径。
 */

export interface TrashTableRow {
  budgetMax: null | number;
  budgetMin: null | number;
  contact: string;
  createdAt: string;
  /** 放弃时刻（last_follow_up_at，缺失退回 created_at）。 */
  deletedAt: string;
  departureCity: string;
  destination: string;
  expectedDate: string;
  id: string;
  name: string;
  number: string;
  ownerName: null | string;
  source: string;
  stage: string;
  version: number;
}

/** 编号：取 uuid 前八位，去掉连字符后大写，带 # 前缀。 */
export function trashNumber(id: string): string {
  const compact = (id ?? '').replaceAll('-', '').trim();
  if (compact === '') return '—';
  return '#' + compact.slice(0, 8).toUpperCase();
}

export function deleteTimeOf(lead: Pick<Lead, 'createdAt' | 'lastFollowUpAt'>): string {
  return lead.lastFollowUpAt ?? lead.createdAt;
}

function contactOf(lead: Pick<Lead, 'phone' | 'wechat'>): string {
  const phone = (lead.phone ?? '').trim();
  if (phone !== '') return maskPhone(phone);
  return maskPhone((lead.wechat ?? '').trim());
}

export function toTrashTableRow(lead: Lead): TrashTableRow {
  return {
    budgetMax: lead.budgetMax,
    budgetMin: lead.budgetMin,
    contact: contactOf(lead),
    createdAt: lead.createdAt,
    deletedAt: deleteTimeOf(lead),
    departureCity: lead.departureCity ?? '',
    destination: lead.destination ?? '',
    expectedDate: lead.expectedDate ?? '',
    id: lead.id,
    name: lead.name,
    number: trashNumber(lead.id),
    ownerName: lead.ownerName,
    source: lead.source ?? '',
    stage: lead.stage,
    version: lead.version,
  };
}

export function toTrashTableRows(leads: readonly Lead[]): TrashTableRow[] {
  return leads.filter((lead) => lead.stage === 'lost').map((lead) => toTrashTableRow(lead));
}
