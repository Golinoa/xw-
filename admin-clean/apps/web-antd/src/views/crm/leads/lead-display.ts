import type { Lead, LeadFunnelResponse, LeadStage } from '@erp/contracts';

import { LEAD_STAGES } from '@erp/contracts';

/**
 * 线索页面的纯逻辑层（无 Vue、无 IO、无 i18n 求值），四个线索页共用。
 *
 * 口径来自 REPLICATION_SPEC §3.3 与 §9.14，状态机来自 crm_lead_pool.sql 的真实约束：
 * - 线索阶段六态：new → contacting → quoting → proposal → won / lost；
 * - 只有 won 能转客户、转订单（服务端 convert_lead_to_customer 二次校验 STAGE_NOT_WON）；
 * - 公海 = owner_id 为空且未转客户（claim_lead 的前置条件）；
 * - 电话脱敏保留前 3 位与后 4 位，中间 4 位掩码（138****8001）。
 */

/** 机器值 → i18n 文案键。漏斗与表格共用同一份，避免两处口径分叉。 */
export const LEAD_STAGE_LABEL_KEYS: Record<LeadStage, string> = {
  contacting: 'leads.stageContacting',
  lost: 'leads.stageLost',
  new: 'leads.stageNew',
  proposal: 'leads.stageProposal',
  quoting: 'leads.stageQuoting',
  won: 'leads.stageWon',
};

export const LEAD_STAGES_ORDER: readonly LeadStage[] = LEAD_STAGES;

/** 阶段标签色：新线索蓝、已成单绿、已放弃灰，中间三档由浅到深。 */
export const LEAD_STAGE_TAG_COLORS: Record<LeadStage, string> = {
  contacting: 'cyan',
  lost: 'default',
  new: 'blue',
  proposal: 'purple',
  quoting: 'orange',
  won: 'green',
};

export function isLeadStage(value: unknown): value is LeadStage {
  return typeof value === 'string' && (LEAD_STAGES as readonly string[]).includes(value);
}

export function stageLabelKey(value: unknown): string {
  if (typeof value !== 'string') return '';
  return (LEAD_STAGE_LABEL_KEYS as Record<string, string>)[value] ?? value;
}

export function stageTagColor(value: unknown): string {
  if (typeof value !== 'string') return 'default';
  return (LEAD_STAGE_TAG_COLORS as Record<string, string>)[value] ?? 'default';
}

/**
 * 允许的阶段迁移。
 *
 * 单向推进：每步只能走到下一个阶段或直接放弃；won 之后只剩放弃一条路（已成交再回退
 * 会把已生成的客户/订单挂在一条「未成单」的线索上）。lost 可以回到 contacting——
 * 回收站页面的复活路径就是它，服务端 follow_up 接受任意阶段，没有反向限制。
 */
const LEAD_STAGE_TRANSITIONS: Record<LeadStage, readonly LeadStage[]> = {
  contacting: ['quoting', 'lost'],
  lost: ['contacting'],
  new: ['contacting', 'lost'],
  proposal: ['won', 'lost'],
  quoting: ['proposal', 'lost'],
  won: ['lost'],
};

export function nextStages(stage: LeadStage): readonly LeadStage[] {
  return LEAD_STAGE_TRANSITIONS[stage] ?? LEAD_STAGES_ORDER;
}

/** 允许的迁移里包含目标阶段。跟进弹窗据此禁用非法迁移，不靠用户自己去撞 409。 */
export function canTransition(from: LeadStage, to: LeadStage): boolean {
  return nextStages(from).includes(to);
}

/** 只有 won 阶段的线索能转客户/转订单；未成单就开单等于绕过漏斗。 */
export function canConvert(stage: LeadStage): boolean {
  return stage === 'won';
}

/** 公海线索的形状（只取判定需要的字段，便于单测造夹具）。 */
export interface PoolCandidate {
  convertedCustomerId?: null | string;
  ownerId: null | string;
}

/**
 * 公海判定与服务端 claim_lead 一致：负责人为空且没有转过客户。
 * 已转客户的线索即使负责人被清空也不能被认领——它已经有客户档案了。
 */
export function isPoolLead(lead: PoolCandidate): boolean {
  return !lead.ownerId && !lead.convertedCustomerId;
}

/** 认领按钮的可用条件。分配（assignLead）走成员管理权限，不在这里判断。 */
export function canClaimLead(lead: PoolCandidate): boolean {
  return isPoolLead(lead);
}

/**
 * 电话脱敏（§9.14）：保留前 3 位与后 4 位，中间用 * 补齐。
 *
 * 位数不足时按比例收缩，纯数字按位数分支，含非数字字符（带区号、带分机）时退化为
 * 「首字符 + * + 尾字符」——宁可多遮，也不要把原号漏出来。
 */
export function maskPhone(value: null | string | undefined): string {
  const raw = (value ?? '').replaceAll(/\s+/g, '');
  if (raw === '') return '';
  if (!/^\d+$/.test(raw)) {
    if (raw.length <= 2) return '*'.repeat(raw.length);
    return raw[0] + '*'.repeat(raw.length - 2) + raw.slice(-1);
  }
  if (raw.length >= 11) return raw.slice(0, 3) + '****' + raw.slice(-4);
  if (raw.length >= 7) return raw.slice(0, 2) + '*'.repeat(raw.length - 6) + raw.slice(-4);
  if (raw.length >= 3) return raw[0] + '*'.repeat(raw.length - 2) + raw.slice(-1);
  return '*'.repeat(raw.length);
}

/**
 * 占比：分母为 0 返回 null。漏斗里「0 条线索」和「0% 转化」是两件事，
 * 前者要显示空态，后者才是真的没转化。
 */
export function shareOf(count: number, total: number): null | number {
  if (!Number.isFinite(count) || !Number.isFinite(total) || total <= 0) return null;
  return count / total;
}

export interface FunnelRow {
  count: number;
  ratio: null | number;
  stage: LeadStage;
}

/**
 * 漏斗行：固定按阶段顺序输出，未出现的阶段补 0。
 *
 * 服务端 stages 是 jsonb（可能缺键、可能带未知键），缺键不能当成「没有这个阶段」
 * 就不显示——漏斗少一格会被读成「这条路径不存在」。
 */
export function funnelRows(funnel: LeadFunnelResponse | null | undefined): FunnelRow[] {
  if (!funnel) return [];
  const stages: Record<string, number> = funnel.stages ?? {};
  return LEAD_STAGES_ORDER.map((stage) => {
    const raw = stages[stage];
    const count = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    return { count, ratio: shareOf(count, funnel.total), stage };
  });
}

/** 漏斗里服务端给了、但不在六态白名单里的键：暴露出来而不是静默丢弃。 */
export function unknownFunnelStages(funnel: LeadFunnelResponse | null | undefined): string[] {
  if (!funnel) return [];
  return Object.keys(funnel.stages ?? {})
    .filter((stage) => !isLeadStage(stage))
    .toSorted();
}

/** 预算区间文案：两端都没填就是「未填」，只填一端就只显示那一端。 */
export function budgetFilled(budgetMin: null | number, budgetMax: null | number): boolean {
  return Number.isFinite(budgetMin ?? Number.NaN) || Number.isFinite(budgetMax ?? Number.NaN);
}

/**
 * datetime-local 的值没有时区，z.string().datetime() 却要求带时区。
 * 空值返回 null（不传这个字段），非法值也返回 null（让调用方拦下来提示，而不是发一个会被 400 的串）。
 */
export function toIsoDateTime(value: null | string | undefined): null | string {
  const text = (value ?? '').trim();
  if (text === '') return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/** 跟进正文的契约要求：trim 后 1..500 字符。 */
export function isFollowUpDetailValid(detail: null | string | undefined): boolean {
  const text = (detail ?? '').trim();
  return text.length > 0 && text.length <= 500;
}

/** 距上次动作的天数：没有 lastFollowUpAt 就从创建时间算，与服务端回收口径一致。 */
export function idleDays(lead: Pick<Lead, 'createdAt' | 'lastFollowUpAt'>, now: Date): number {
  const anchor = lead.lastFollowUpAt ?? lead.createdAt;
  const started = new Date(anchor).getTime();
  if (Number.isNaN(started)) return 0;
  const diff = now.getTime() - started;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.floor(diff / 86_400_000);
}

/** 服务端 recycle_stale_leads 的阈值：超过 7 天未跟进自动回公海。 */
export const LEAD_RECYCLE_DAYS = 7;

export function isStaleLead(lead: Pick<Lead, 'createdAt' | 'lastFollowUpAt'>, now: Date): boolean {
  return idleDays(lead, now) > LEAD_RECYCLE_DAYS;
}
