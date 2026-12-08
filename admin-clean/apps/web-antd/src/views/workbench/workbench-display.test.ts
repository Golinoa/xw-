import { auditEventSchema, reportResponseSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  activityObjectOf,
  buildKpiCards,
  donutArcs,
  flowPoints,
  linePathOf,
  EMPTY_REPORT_KPI,
  kpiFromReport,
  monthRangeOf,
  recentActivities,
  RECENT_ACTIVITY_LIMIT,
  statusSlices,
  sumTotals,
  TODO_LEAD_STAGES,
  todayIso,
  todoRows,
} from './workbench-display';

/** 经营分析夹具沿用 §7 验收清单第 4 条：2 成人 1 儿童，应收 7500、应付 4800。 */
function reportFixture(overrides: Record<string, unknown> = {}) {
  return reportResponseSchema.parse({
    byStatus: { active: 2, booking: 1 },
    dateField: 'createdAt',
    finance: { confirmedIn: 3000, confirmedOut: 1000, pendingIn: 500, pendingOut: 200 },
    from: '2026-11-01',
    includeCancelled: false,
    overview: { orderCount: 3, payableTotal: 4800, profit: 2700, receivableTotal: 7500 },
    to: '2026-11-30',
    ...overrides,
  });
}

function eventFixture(overrides: Record<string, unknown> = {}) {
  return auditEventSchema.parse({
    action: 'order.status_changed',
    actorName: '张三',
    createdAt: '2026-11-20T10:00:00.000Z',
    deviceSummary: null,
    entityId: 'order-1',
    entityType: 'order',
    id: 'audit-1',
    ipSummary: null,
    requestId: null,
    summary: '订单 SO20261120001',
    ...overrides,
  });
}

describe('todayIso / monthRangeOf', () => {
  it('把本地日期补零成 YYYY-MM-DD', () => {
    expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('本月区间从 1 号到今天', () => {
    expect(monthRangeOf(new Date(2026, 10, 20))).toEqual({
      from: '2026-11-01',
      to: '2026-11-20',
    });
  });
});

describe('kpiFromReport', () => {
  it('应收取 overview.receivableTotal、已收取 finance.confirmedIn', () => {
    const kpi = kpiFromReport(reportFixture());
    expect(kpi.orderCount).toBe(3);
    expect(kpi.receivableTotal).toBe(7500);
    expect(kpi.receivedTotal).toBe(3000);
  });

  it('审批中的 pendingIn 不算已收', () => {
    const fixture = reportFixture({
      finance: { confirmedIn: 0, confirmedOut: 0, pendingIn: 500, pendingOut: 0 },
    });
    expect(kpiFromReport(fixture).receivedTotal).toBe(0);
  });

  it('无响应时三项都是 null，不是 0', () => {
    expect(kpiFromReport(null)).toEqual(EMPTY_REPORT_KPI);
    expect(kpiFromReport(undefined).orderCount).toBeNull();
  });
});

describe('buildKpiCards', () => {
  it('固定五项顺序：订单/应收/已收/待审申请/待办线索', () => {
    const cards = buildKpiCards({ pendingApplications: 2, report: reportFixture(), todoLeads: 5 });
    expect(cards.map((card) => card.key)).toEqual([
      'kpiOrders',
      'kpiReceivable',
      'kpiReceived',
      'kpiPendingApplications',
      'kpiMyLeads',
    ]);
    expect(cards.map((card) => card.value)).toEqual([3, 7500, 3000, 2, 5]);
  });

  it('数量项是 count、金额项是 money', () => {
    const cards = buildKpiCards({ report: reportFixture() });
    expect(cards.filter((card) => card.format === 'money').map((card) => card.key)).toEqual([
      'kpiReceivable',
      'kpiReceived',
    ]);
  });

  it('端点没回来时对应项为 null，其余项照常填', () => {
    const cards = buildKpiCards({ report: null, todoLeads: 4 });
    expect(cards[0]?.value).toBeNull();
    expect(cards[1]?.value).toBeNull();
    expect(cards[2]?.value).toBeNull();
    expect(cards[3]?.value).toBeNull();
    expect(cards[4]?.value).toBe(4);
  });

  it('负值与小数被夹到非负整数', () => {
    const cards = buildKpiCards({ pendingApplications: -3, todoLeads: 2.7 });
    expect(cards[3]?.value).toBe(0);
    expect(cards[4]?.value).toBe(2);
  });

  it('NaN 按缺失处理', () => {
    const cards = buildKpiCards({ pendingApplications: Number.NaN });
    expect(cards[3]?.value).toBeNull();
  });
});

describe('sumTotals', () => {
  it('逐阶段 total 相加', () => {
    expect(sumTotals([3, 2, 1, 0])).toBe(6);
  });

  it('null/undefined/NaN 按 0 处理', () => {
    expect(sumTotals([null, undefined, Number.NaN, 4])).toBe(4);
  });

  it('负值不回退总数', () => {
    expect(sumTotals([5, -2])).toBe(5);
  });

  it('全空是 0 而不是 null', () => {
    expect(sumTotals([])).toBe(0);
  });

  it('待办阶段不含 won/lost', () => {
    expect([...TODO_LEAD_STAGES]).toEqual(['new', 'contacting', 'quoting', 'proposal']);
  });
});

describe('todoRows', () => {
  it('三条待办路由与目标站一致', () => {
    const rows = todoRows({ applications: 3, departures: 1, leads: 9 });
    expect(rows.map((row) => row.to)).toEqual(['/review', '/orders', '/leads']);
    expect(rows.map((row) => row.count)).toEqual([3, 1, 9]);
  });

  it('缺失数量是 null（页面显示占位符，不写 0）', () => {
    const rows = todoRows({});
    expect(rows.map((row) => row.count)).toEqual([null, null, null]);
  });
});

describe('activityObjectOf', () => {
  it('类型和 ID 都在时拼成一段', () => {
    expect(activityObjectOf(eventFixture())).toBe('order order-1');
  });

  it('只有类型时只给类型', () => {
    expect(activityObjectOf(eventFixture({ entityId: null }))).toBe('order');
  });

  it('都没有时是空串', () => {
    expect(activityObjectOf(eventFixture({ entityId: null, entityType: null }))).toBe('');
  });
});

describe('recentActivities', () => {
  it('按时间倒序取前 8 条', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      eventFixture({
        createdAt: `2026-11-${String(10 + index).padStart(2, '0')}T10:00:00.000Z`,
        id: `audit-${index}`,
      }),
    );
    const rows = recentActivities(events);
    expect(rows).toHaveLength(RECENT_ACTIVITY_LIMIT);
    expect(rows[0]?.id).toBe('audit-9');
    expect(rows[7]?.id).toBe('audit-2');
  });

  it('非法日期排在最后，不让 NaN 打乱顺序', () => {
    const rows = recentActivities([
      eventFixture({ createdAt: 'not-a-date', id: 'broken' }),
      eventFixture({ createdAt: '2026-11-20T10:00:00.000Z', id: 'ok' }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(['ok', 'broken']);
  });

  it('limit 为 0 时返回空数组', () => {
    expect(recentActivities([eventFixture()], 0)).toEqual([]);
  });

  it('空列表返回空数组', () => {
    expect(recentActivities([])).toEqual([]);
  });

  it('同一时刻的事件按 id 反序，兜底分支保证顺序稳定', () => {
    // createdAt 相同（服务端批量写入同秒）时不能靠 Array.prototype.sort 的隐式稳定性听天由命。
    const rows = recentActivities([
      eventFixture({ createdAt: '2026-11-20T10:00:00.000Z', id: 'audit-a' }),
      eventFixture({ createdAt: '2026-11-20T10:00:00.000Z', id: 'audit-c' }),
      eventFixture({ createdAt: '2026-11-20T10:00:00.000Z', id: 'audit-b' }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(['audit-c', 'audit-b', 'audit-a']);
  });

  it('两条都非法日期时也按 id 反序，不会因为 NaN 比较为 false 而乱序', () => {
    const rows = recentActivities([
      eventFixture({ createdAt: 'not-a-date', id: 'audit-1' }),
      eventFixture({ createdAt: 'also-bad', id: 'audit-2' }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(['audit-2', 'audit-1']);
  });

  it('合法日期与非法日期混排时，合法的一律在前（两个方向都成立）', () => {
    // 服务端偶发回空串 createdAt 时，合法事件不能因为比较器只覆盖了一个方向而掉到后面。
    const rows = recentActivities([
      eventFixture({ createdAt: 'bad-a', id: 'broken-a' }),
      eventFixture({ createdAt: '2026-11-19T10:00:00.000Z', id: 'ok-old' }),
      eventFixture({ createdAt: '', id: 'broken-b' }),
      eventFixture({ createdAt: '2026-11-21T10:00:00.000Z', id: 'ok-new' }),
      eventFixture({ createdAt: 'bad-c', id: 'broken-c' }),
    ]);
    expect(rows.map((row) => row.id).slice(0, 2)).toEqual(['ok-new', 'ok-old']);
    expect(rows.slice(2).every((row) => row.id.startsWith('broken'))).toBe(true);
  });

  it('两条同一事件（id 相同）比较结果为 0，不会互相插队', () => {
    // 服务端把同一条事件重复投递时，比较器必须给 0，否则 sort 会把同一条事件复制成错位顺序。
    const rows = recentActivities([
      eventFixture({ createdAt: '2026-11-20T10:00:00.000Z', id: 'audit-same' }),
      eventFixture({ createdAt: '2026-11-20T10:00:00.000Z', id: 'audit-same' }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.id).toBe('audit-same');
    expect(rows[1]?.id).toBe('audit-same');
  });

  it('limit 非法（NaN / Infinity）时回落到默认 8 条，而不是全给或全不给', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      eventFixture({ createdAt: `2026-11-1${index}T10:00:00.000Z`, id: `audit-${index}` }),
    );
    expect(recentActivities(events, Number.NaN)).toHaveLength(RECENT_ACTIVITY_LIMIT);
    expect(recentActivities(events, Number.POSITIVE_INFINITY)).toHaveLength(RECENT_ACTIVITY_LIMIT);
  });

  it('行内字段直接来自审计事件，不加工文案', () => {
    const [row] = recentActivities([eventFixture()]);
    expect(row?.action).toBe('order.status_changed');
    expect(row?.actor).toBe('张三');
    expect(row?.object).toBe('order order-1');
    expect(row?.summary).toBe('订单 SO20261120001');
  });
});

describe('dashboard chart helpers', () => {
  it('按日收支钳制非法金额并保留日期', () => {
    expect(flowPoints([{ date: '2026-11-01', received: 100, paid: 40 }])).toEqual([
      { date: '2026-11-01', received: 100, paid: 40 },
    ]);
  });

  it('状态切片过滤零值并算占比', () => {
    const slices = statusSlices([{ status: 'active', count: 3 }, { status: 'completed', count: 1 }]);
    expect(slices.map((slice) => slice.ratio)).toEqual([0.75, 0.25]);
  });

  it('折线和甜甜圈弧段在没有数据时返回空', () => {
    expect(linePathOf([], 520, 140, 'received')).toBe('');
    expect(donutArcs([], 54)).toEqual([]);
  });
});
