import type { Lead, LeadFunnelResponse } from '@erp/contracts';

import { shareOf } from './lead-display';

/**
 * CRM 仪表盘的纯逻辑层（无 Vue、无 IO、无 i18n 求值）。
 *
 * 目标站 /leads（.wrangler-tmp-clean/target-pages/leads.html）的五张 KPI 是：
 * 今日待跟进 / 已逾期跟进 / 预计成交金额 / 本月已成交 / 本月成交率。口径全部来自
 * 真实接口（getLeadFunnel + listLeads + getTenantReport），不在这里编造任何数字：
 * - 今日待跟进 / 已逾期：从 listLeads 的真实 next_follow_up_at 派生；
 * - 预计成交金额：未成单线索的预算上限（无上限用下限）求和；
 * - 本月已成交：本月漏斗的 converted_orders；
 * - 本月成交率：本月 converted_orders ÷ 本月新建线索总数。
 */

export interface DashboardKpi {
  /** data-testid 与 v-for key。 */
  key: string;
  labelKey: string;
  money?: boolean;
  ratio?: boolean;
  subKey: string;
  subParams?: Record<string, number | string>;
  subTone: 'danger' | 'muted' | 'success';
  tone: string;
  icon: string;
  value: null | number;
}

/** 日期部分（YYYY-MM-DD）：服务端给的是带时区的 ISO 串，按天比较必须先切。 */
export function dayOf(value: null | string | undefined): string {
  return typeof value === 'string' ? value.slice(0, 10) : '';
}

/** 终态线索不再需要跟进：已成单、已放弃。 */
function isClosed(lead: Pick<Lead, 'stage'>): boolean {
  return lead.stage === 'won' || lead.stage === 'lost';
}

/** 逾期 = 有下次跟进时间、已过期、且未到终态。 */
export function isOverdueLead(lead: Pick<Lead, 'nextFollowUpAt' | 'stage'>, now: Date): boolean {
  if (!lead.nextFollowUpAt || isClosed(lead)) return false;
  const due = new Date(lead.nextFollowUpAt).getTime();
  if (Number.isNaN(due)) return false;
  return due < now.getTime();
}

/** 今日待跟进 = 下次跟进时间落在今天，且未到终态。 */
export function isTodayFollow(
  lead: Pick<Lead, 'nextFollowUpAt' | 'stage'>,
  today: string,
): boolean {
  if (!lead.nextFollowUpAt || isClosed(lead)) return false;
  return dayOf(lead.nextFollowUpAt) === today;
}

/** 今日待跟进客户清单：目标站「今日待跟进客户」面板的数据源。 */
export function todayFollowLeads(leads: readonly Lead[], today: string): Lead[] {
  return leads.filter((lead) => isTodayFollow(lead, today));
}

/**
 * 预计成交金额：未成单线索的预算上限求和，没有上限就取下限。
 * 已成交/已放弃不计入——它们的钱要么已经进订单，要么不会再进来。
 */
export function expectedAmount(leads: readonly Lead[]): number {
  let sum = 0;
  for (const lead of leads) {
    if (isClosed(lead)) continue;
    const max = Number.isFinite(lead.budgetMax ?? Number.NaN) ? Number(lead.budgetMax) : null;
    const min = Number.isFinite(lead.budgetMin ?? Number.NaN) ? Number(lead.budgetMin) : null;
    sum += max ?? min ?? 0;
  }
  return sum;
}

/** 成交率副标题的三档：目标站 0% 时给「偏低」。 */
export function winRateToneKey(rate: null | number): string {
  if (rate === null || !Number.isFinite(rate) || rate < 0.1) return 'leads.rateLow';
  if (rate < 0.3) return 'leads.rateMid';
  return 'leads.rateHigh';
}

/** 风险列：逾期的线索标「超时」，今天到期的标「今日」，其余按交付口径留空。 */
export function riskLabelKey(
  lead: Pick<Lead, 'nextFollowUpAt' | 'stage'>,
  now: Date,
  today: string,
): string {
  if (isOverdueLead(lead, now)) return 'leads.riskOverdue';
  if (isTodayFollow(lead, today)) return 'leads.riskToday';
  return '';
}

export interface DashboardKpiInput {
  amount: number;
  funnel: LeadFunnelResponse | null;
  leads: readonly Lead[];
  now: Date;
  today: string;
}

export function dashboardKpis(input: DashboardKpiInput): DashboardKpi[] {
  const { amount, funnel, leads, now, today } = input;
  const followCount = leads.filter((lead) => isTodayFollow(lead, today)).length;
  // 两桶互斥：今天到期（即使时刻已过）进「今日待跟进」，不再重复计入「已逾期」，
  // 否则同一张线索会在两张 KPI 卡里各算一次，与目标站的合计口径不符。
  const overdueCount = leads.filter(
    (lead) => isOverdueLead(lead, now) && !isTodayFollow(lead, today),
  ).length;
  const orders = funnel?.convertedOrders ?? 0;
  const customers = funnel?.convertedCustomers ?? 0;
  const total = funnel?.total ?? 0;
  const rate = shareOf(orders, total) ?? 0;

  return [
    {
      icon: 'bi-calendar-check',
      key: 'followToday',
      labelKey: 'leads.kpiFollowToday',
      subKey: 'leads.kpiSubToday',
      subTone: 'success',
      tone: 'blue',
      value: followCount,
    },
    {
      icon: 'bi-exclamation-triangle',
      key: 'overdue',
      labelKey: 'leads.kpiOverdue',
      subKey: 'leads.kpiSubOverdue',
      subTone: 'danger',
      tone: 'red',
      value: overdueCount,
    },
    {
      icon: 'bi-cash-coin',
      key: 'expectedAmount',
      labelKey: 'leads.kpiExpectedAmount',
      money: true,
      subKey: 'leads.kpiSubOrders',
      subParams: { count: orders },
      subTone: 'muted',
      tone: 'green',
      value: amount,
    },
    {
      icon: 'bi-check-circle',
      key: 'wonThisMonth',
      labelKey: 'leads.kpiWonThisMonth',
      subKey: 'leads.kpiSubLeads',
      subParams: { count: customers },
      subTone: 'muted',
      tone: 'amber',
      value: orders,
    },
    {
      icon: 'bi-graph-up',
      key: 'winRate',
      labelKey: 'leads.kpiWinRate',
      ratio: true,
      subKey: winRateToneKey(rate),
      subTone: rate < 0.1 ? 'danger' : 'success',
      tone: 'purple',
      value: rate,
    },
  ];
}

export interface RankingEntry {
  follows: number;
  name: string;
  ownerId: string;
  rate: null | number;
  total: number;
  won: number;
}

/**
 * 团队排行榜：按负责人聚合成交数、跟进数与成交率。
 *
 * 目标站首行是「1 马总 成交 0 单 · 跟进 0 · 率 0%」。没有负责人的线索不丢弃，
 * 归到 ownerId 为空串的「未分配」一行——丢掉会让合计对不上线索总数。
 */
export function rankingEntries(leads: readonly Lead[]): RankingEntry[] {
  const map = new Map<string, RankingEntry>();
  for (const lead of leads) {
    const ownerId = lead.ownerId ?? '';
    const entry = map.get(ownerId) ?? {
      follows: 0,
      name: lead.ownerName ?? '',
      ownerId,
      rate: null,
      total: 0,
      won: 0,
    };
    entry.total += 1;
    if (lead.stage === 'won') entry.won += 1;
    if (lead.lastFollowUpAt) entry.follows += 1;
    if (!entry.name && lead.ownerName) entry.name = lead.ownerName;
    map.set(ownerId, entry);
  }
  const rows = [...map.values()].map((entry) => ({
    ...entry,
    rate: shareOf(entry.won, entry.total),
  }));
  return rows.toSorted(
    (a, b) => b.won - a.won || b.follows - a.follows || a.ownerId.localeCompare(b.ownerId),
  );
}
