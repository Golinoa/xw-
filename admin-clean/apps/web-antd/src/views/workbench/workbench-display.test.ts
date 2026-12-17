import type {
  AuditEvent,
} from '@erp/contracts';

import { auditEventSchema, reportResponseSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  activityObjectOf,
  buildKpiCards,
  DASHBOARD_QUICK_ACTIONS,
  donutArcs,
  EMPTY_REPORT_KPI,
  flowPoints,
  followUpBuckets,
  formatCnDate,
  kpiFromReport,
  linePathOf,
  monthRangeOf,
  orderTableRows,
  outstandingOf,
  overviewIsEmpty,
  RECENT_ACTIVITY_LIMIT,
  recentActivities,
  riskItems,
  shiftIso,
  statusSlices,
  sumTotals,
  todayIso,
  todayValidOrders,
  TODO_LEAD_STAGES,
  todoRows,
  VALID_ORDER_STATUSES,
  validOrderCount,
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

describe('仪表盘图表与 KPI 的兜底口径', () => {
  it('flowPoints：缺失为 0，负数与非法数值一律夹到 0（SVG 不能画负坐标）', () => {
    expect(flowPoints(undefined)).toEqual([]);
    expect(
      flowPoints([
        { date: '2026-12-01', paid: -5, received: Number.NaN } as never,
        { date: '2026-12-02', paid: 120, received: 30 },
      ]),
    ).toEqual([
      { date: '2026-12-01', paid: 0, received: 0 },
      { date: '2026-12-02', paid: 120, received: 30 },
    ]);
  });

  it('statusSlices：丢掉 0 单状态，占比按过滤后的总数算', () => {
    expect(statusSlices(undefined)).toEqual([]);
    const slices = statusSlices([
      { count: 3, status: 'active' },
      { count: 0, status: 'completed' },
      { count: 1, status: 'booking' },
    ] as never);
    expect(slices.map((slice) => [slice.status, slice.ratio])).toEqual([
      ['active', 0.75],
      ['booking', 0.25],
    ]);
  });

  it('linePathOf：空点集不出路径；单点固定在左侧；多点按宽度均分', () => {
    expect(linePathOf([], 100, 40, 'paid')).toBe('');
    expect(
      linePathOf([{ date: '2026-12-01', paid: 0, received: 0 }], 100, 40, 'paid'),
    ).toBe('M6.0,34.0');
    expect(
      linePathOf(
        [
          { date: '2026-12-01', paid: 0, received: 0 },
          { date: '2026-12-02', paid: 100, received: 0 },
        ],
        100,
        40,
        'paid',
      ),
    ).toBe('M6.0,34.0 L106.0,6.0');
    // 选已收时同一条曲线完全贴底（该日没有收款）
    expect(
      linePathOf(
        [
          { date: '2026-12-01', paid: 100, received: 0 },
          { date: '2026-12-02', paid: 0, received: 0 },
        ],
        100,
        40,
        'received',
      ),
    ).toBe('M6.0,34.0 L106.0,34.0');
  });

  it('donutArcs：按占比切 dash，offset 逐段累加（负数表示顺时针推进）', () => {
    const arcs = donutArcs(
      [
        { count: 3, ratio: 0.75, status: 'active' } as never,
        { count: 1, ratio: 0.25, status: 'booking' } as never,
      ],
      10,
    );
    expect(arcs.map((arc) => arc.status)).toEqual(['active', 'booking']);
    expect(arcs[0]!.dash).toBe('47.12 15.71');
    expect(arcs[0]!.offset).toBe('0.00');
    expect(arcs[1]!.offset).toBe('-47.12');
  });

  it('overviewIsEmpty：未加载算空，只有一侧有数据就不算空', () => {
    expect(overviewIsEmpty(null)).toBe(true);
    expect(overviewIsEmpty(undefined)).toBe(true);
    expect(overviewIsEmpty({ byStatus: [], daily: [] } as never)).toBe(true);
    expect(
      overviewIsEmpty({ byStatus: [{ count: 1, status: 'active' }], daily: [] } as never),
    ).toBe(false);
    expect(
      overviewIsEmpty({ byStatus: [], daily: [{ date: '2026-12-01', paid: 1, received: 0 }] } as never),
    ).toBe(false);
  });
});

describe('仪表盘表格与提醒的兜底', () => {
  it('有效订单数只认进行中与已锁团，接口缺失时给 null 而不是 0', () => {
    expect(validOrderCount(undefined)).toBeNull();
    expect(todayValidOrders(undefined)).toBeNull();
    expect(
      validOrderCount([
        { count: 2, status: 'active' },
        { count: 3, status: 'completed' },
        { count: 9, status: 'booking' },
        { count: 4, status: 'cancelled' },
      ] as never),
    ).toBe(5);
    expect(
      validOrderCount([{ count: Number.NaN, status: 'active' }] as never),
    ).toBe(0);
  });

  it('待收待付：应收/应付减去已确认与在途；报表缺失时 null', () => {
    expect(outstandingOf(null)).toEqual({ payable: null, receivable: null });
    const report = reportFixture({
      finance: { confirmedIn: 100, confirmedOut: 40, pendingIn: 10, pendingOut: 5 },
      overview: { orderCount: 1, payableTotal: 80, profit: 20, receivableTotal: 200 },
    });
    expect(outstandingOf(report)).toEqual({ payable: 35, receivable: 90 });
  });

  it('风险提醒：只留有数的项，负数与空值不提示', () => {
    expect(riskItems({})).toEqual([]);
    expect(riskItems({ pendingApplications: null, payable: -5, receivable: 0 })).toEqual([]);
    const rows = riskItems({ pendingApplications: 2, payable: 30, receivable: 120 });
    expect(rows.map((row) => [row.key, row.count, row.amount])).toEqual([
      ['overdueReceivable', 120, 120],
      ['payable', 30, 30],
      ['pendingApproval', 2, undefined],
    ]);
  });

  it('订单表格行：缺失金额补 0，文本 trim，非法金额也不出 NaN', () => {
    const rows = orderTableRows([
      {
        customerName: ' 张三 ',
        id: 'o1',
        orderNumber: 'SO-1',
        receivableTotal: Number.NaN,
        routeName: null,
      } as never,
      {
        customerName: '李四',
        id: 'o2',
        orderNumber: 'SO-2',
        payableTotal: 20,
        profit: -3,
        receivableTotal: 100,
        uncollectedAmount: 15,
        unpaidAmount: -1,
      } as never,
    ]);
    expect(rows[0]).toEqual({
      creatorName: '',
      customerName: '张三',
      departureDate: '',
      id: 'o1',
      orderNumber: 'SO-1',
      payableTotal: 0,
      profit: 0,
      receivableTotal: 0,
      routeName: '',
      uncollectedAmount: 0,
      unpaidAmount: 0,
    });
    expect(rows[1]!.profit).toBe(-3);
    expect(rows[1]!.unpaidAmount).toBe(-1);
  });

  it('日期平移：非法输入原样返回，跨月跨年按 UTC 计算', () => {
    expect(shiftIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftIso('2026-12-17', -17)).toBe('2026-11-30');
    expect(shiftIso('2024-02-28', 1)).toBe('2024-02-29');
    expect(shiftIso('2026-12-17', 0)).toBe('2026-12-17');
    expect(shiftIso('2026-12-17', 2.9)).toBe('2026-12-19');
    expect(shiftIso('2026/12/17', 1)).toBe('2026/12/17');
    expect(shiftIso('2026-12-17', Number.NaN)).toBe('2026-12-17');
    // 形状合法但月/日越界时 Date.UTC 会自己顺延（13 月 40 日 → 2027-02-09），函数不做日历校验。
    expect(shiftIso('2026-13-40', 1)).toBe('2027-02-10');
    // 偏移量大到把时间顶出 Date 的 ±8.64e15 ms 范围时，getUTC* 全是 NaN（见疑点：没有上下限校验）。
    expect(shiftIso('2026-12-17', 1e15)).toBe('NaN-NaN-NaN');
  });

  it('线索跟进分桶：成交/流失不计，格式不对不计，逾期按字符串日期比较', () => {
    expect(
      followUpBuckets(
        [
          { nextFollowUpAt: '2026-12-17T09:00:00Z', stage: 'contacting' },
          { nextFollowUpAt: '2026-12-10', stage: 'quoting' },
          { nextFollowUpAt: '2026-12-20', stage: 'contacting' },
          { nextFollowUpAt: '2026-12-10', stage: 'won' },
          { nextFollowUpAt: '2026-12-10', stage: 'lost' },
          { nextFollowUpAt: null, stage: 'new' },
          { nextFollowUpAt: '下周', stage: 'new' },
        ],
        '2026-12-17',
      ),
    ).toEqual({ overdue: 1, today: 1 });
  });

  it('最近动态：limit 非法时回落到 8 条，0 条时直接空', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      auditEventSchema.parse({
        action: 'order.read',
        actorName: '张三',
        createdAt: `2026-12-1${index % 10}T00:00:00.000Z`,
        deviceSummary: null,
        entityId: 'o1',
        entityType: 'order',
        id: `e${index}`,
        ipSummary: null,
        requestId: null,
        summary: '',
      }),
    );
    expect(recentActivities(events, Number.NaN)).toHaveLength(RECENT_ACTIVITY_LIMIT);
    expect(recentActivities(events, 0)).toEqual([]);
  });
});

describe('仪表盘文案与契约兜底', () => {
  it('formatCnDate：YYYY-MM-DD 换成目标站的「2026年10月01日」', () => {
    expect(formatCnDate('2026-10-01')).toBe('2026年10月01日');
    expect(formatCnDate('2026-01-31')).toBe('2026年01月31日');
  });

  it('formatCnDate：形状不对就原样返回，页面不会显示半个日期', () => {
    for (const bad of ['', '2026-10-1', '2026/10/01', '2026-10-01T00:00:00Z', '2026年10月01日']) {
      expect(formatCnDate(bad)).toBe(bad);
    }
  });

  it('DASHBOARD_QUICK_ACTIONS：五个入口按目标站首屏顺序，to 都是仓库里真实存在的路由', () => {
    expect(DASHBOARD_QUICK_ACTIONS.map((action) => action.key)).toEqual([
      'createOrder',
      'createReceipt',
      'createPayment',
      'review',
      'reports',
    ]);
    expect(DASHBOARD_QUICK_ACTIONS.map((action) => action.to)).toEqual([
      '/orders/create',
      '/customer-payments?kind=receipt',
      '/supplier-payments?kind=payment',
      '/review',
      '/reports',
    ]);
    for (const action of DASHBOARD_QUICK_ACTIONS) expect(action.icon).toMatch(/^bi-/);
  });

  it('VALID_ORDER_STATUSES：有效订单只含进行中与已锁团', () => {
    expect([...VALID_ORDER_STATUSES]).toEqual(['active', 'completed']);
  });

  it('最近动态：审计行缺 actorName / summary 时给空串，不把 null 插进模板', () => {
    // 契约里这两个字段是非空字符串，但历史审计行 / 半截 mock 可能缺：缺了显示占位符而不是 "null"。
    const broken = { ...eventFixture(), actorName: null, summary: null } as unknown as AuditEvent;
    const [row] = recentActivities([broken]);
    expect(row?.actor).toBe('');
    expect(row?.summary).toBe('');
  });

  it('最近动态：首尾空格 trim 后再展示', () => {
    const [row] = recentActivities([
      eventFixture({ actorName: '  张三  ', summary: '  订单 SO1  ' }),
    ]);
    expect(row?.actor).toBe('张三');
    expect(row?.summary).toBe('订单 SO1');
  });

  it('订单表格行：非字符串客户名与 NaN 金额兜底成空串 / 0', () => {
    const [row] = orderTableRows([
      {
        customerName: null,
        id: 'o3',
        orderNumber: 'SO-3',
        payableTotal: Number.NaN,
        receivableTotal: 10,
      } as never,
    ]);
    expect(row?.customerName).toBe('');
    expect(row?.payableTotal).toBe(0);
    expect(row?.receivableTotal).toBe(10);
  });
});
