import { reportResponseSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import { formatMoney, formatRatio } from '#/lib/format';

import {
  averageProfit,
  csvCell,
  csvRows,
  csvTable,
  csvText,
  defaultReportRange,
  filterOrdersByRouteName,
  filterOrdersByRouteScope,
  groupOrders,
  isEmptyReport,
  isValidReportDate,
  isValidReportRange,
  profitRatio,
  routeFilterOptions,
  routeNameScope,
  statisticsKpi,
  statusRows,
} from './statistics-display';

function makeReport(overrides: Record<string, unknown> = {}) {
  return reportResponseSchema.parse({
    byStatus: { active: 2, booking: 1, cancelled: 0, completed: 1 },
    dateField: 'createdAt',
    finance: { confirmedIn: 3000, confirmedOut: 1000, pendingIn: 500, pendingOut: 200 },
    from: '2026-12-01',
    includeCancelled: false,
    overview: {
      orderCount: 4,
      payableTotal: 4800,
      profit: 2700,
      receivableTotal: 7500,
    },
    to: '2026-12-07',
    ...overrides,
  });
}

describe('isValidReportDate', () => {
  it('接受真实存在的日历日', () => {
    expect(isValidReportDate('2026-12-07')).toBe(true);
  });

  it('拒绝格式不符与不存在的日期', () => {
    expect(isValidReportDate('2026-12-7')).toBe(false);
    expect(isValidReportDate('2026-02-31')).toBe(false);
    expect(isValidReportDate('2026-13-01')).toBe(false);
    expect(isValidReportDate('')).toBe(false);
  });
});

describe('isValidReportRange', () => {
  it('同一天合法', () => {
    expect(isValidReportRange('2026-12-07', '2026-12-07')).toBe(true);
  });

  it('开始晚于结束时非法', () => {
    expect(isValidReportRange('2026-12-08', '2026-12-07')).toBe(false);
  });

  it('任一端非法即整体非法', () => {
    expect(isValidReportRange('2026-02-31', '2026-12-07')).toBe(false);
  });
});

describe('defaultReportRange', () => {
  it('给出本月 1 日到今天', () => {
    expect(defaultReportRange('2026-12-07')).toEqual({ from: '2026-12-01', to: '2026-12-07' });
  });

  it('今天非法时退回可解析的兜底区间，不抛异常', () => {
    expect(defaultReportRange('not-a-date')).toEqual({ from: '1970-01-01', to: '1970-01-01' });
  });
});

describe('profitRatio 与 averageProfit', () => {
  it('毛利率 = 利润 ÷ 应收，符合 REPLICATION_SPEC 的样例', () => {
    // 应收 7500 / 应付 4800 → 利润 2700 → 毛利率 36%
    expect(profitRatio(7500, 2700)).toBeCloseTo(0.36, 10);
  });

  it('应收为 0 时毛利率为 null，不返回 0 或 Infinity', () => {
    expect(profitRatio(0, 2700)).toBeNull();
    expect(profitRatio(0, 0)).toBeNull();
  });

  it('单均利润 = 利润 ÷ 订单数', () => {
    expect(averageProfit(2700, 4)).toBe(675);
  });

  it('订单数为 0 时单均利润为 null', () => {
    expect(averageProfit(2700, 0)).toBeNull();
  });

  it('分子或分母非有限值（NaN / Infinity）时也是 null，界面显示占位符', () => {
    // 接口一旦回 null 被 Number() 成 NaN，比率不能变成 NaN% 或 Infinity。
    expect(profitRatio(Number.NaN, 2700)).toBeNull();
    expect(profitRatio(7500, Number.NaN)).toBeNull();
    expect(profitRatio(Number.POSITIVE_INFINITY, 2700)).toBeNull();
    expect(averageProfit(Number.NaN, 4)).toBeNull();
    expect(averageProfit(2700, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('statusRows', () => {
  it('按 ORDER_STATUSES 的固定顺序输出四种状态', () => {
    const rows = statusRows(makeReport());
    expect(rows.map((row) => row.key)).toEqual([
      'booking',
      'active',
      'completed',
      'cancelled',
    ]);
    expect(rows.map((row) => row.count)).toEqual([1, 2, 1, 0]);
  });

  it('占比按状态总数计算', () => {
    const rows = statusRows(makeReport());
    expect(rows[0]?.share).toBeCloseTo(0.25, 10);
    expect(rows[1]?.share).toBeCloseTo(0.5, 10);
  });

  it('契约外的状态值追加到末尾而不丢弃', () => {
    const report = makeReport({ byStatus: { active: 1, refunded: 2 } });
    const rows = statusRows(report);
    expect(rows.at(-1)).toEqual({ count: 2, key: 'refunded', share: expect.closeTo(2 / 3, 10) });
  });

  it('多个契约外状态按 zh-CN 排序追加，顺序稳定', () => {
    // archived 排在 refunded 之前；接口返回顺序是反的，行序不能跟着响应抖动。
    const report = makeReport({ byStatus: { active: 1, refunded: 2, archived: 1 } });
    const rows = statusRows(report);
    expect(rows.map((row) => row.key)).toEqual([
      'booking',
      'active',
      'completed',
      'cancelled',
      'archived',
      'refunded',
    ]);
    expect(rows.at(-2)).toEqual({ count: 1, key: 'archived', share: expect.closeTo(1 / 4, 10) });
    expect(rows.at(-1)).toEqual({ count: 2, key: 'refunded', share: expect.closeTo(2 / 4, 10) });
  });

  it('总数为 0 时占比为 null', () => {
    const rows = statusRows(makeReport({ byStatus: {} }));
    expect(rows.every((row) => row.share === null)).toBe(true);
  });
});

describe('isEmptyReport', () => {
  it('订单数与状态分布全为 0 时判定为空', () => {
    expect(
      isEmptyReport(
        makeReport({
          byStatus: {},
          overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
        }),
      ),
    ).toBe(true);
  });

  it('有订单时不为空', () => {
    expect(isEmptyReport(makeReport())).toBe(false);
  });
});

describe('csvRows 与 csvText', () => {
  it('指标顺序与页面 KPI 一致，金额走 formatMoney、比率走 formatRatio', () => {
    const rows = csvRows(makeReport(), {
      money: (value) => (value === null ? '—' : formatMoney(value)),
      ratio: (value) => (value === null ? '—' : formatRatio(value)),
    });
    expect(rows.map((row) => row.label)).toEqual([
      'orderCount',
      'receivableTotal',
      'payableTotal',
      'profit',
      'profitRatio',
      'averageProfit',
      'pendingIn',
      'confirmedIn',
      'pendingOut',
      'confirmedOut',
    ]);
    expect(rows[1]?.value).toBe('¥7,500.00');
    expect(rows[4]?.value).toBe('36.0%');
    expect(rows[5]?.value).toBe('¥675.00');
  });

  it('订单数为 0 时单均利润显示占位符而不是 ¥0.00', () => {
    const rows = csvRows(
      makeReport({
        byStatus: {},
        overview: { orderCount: 0, payableTotal: 0, profit: 0, receivableTotal: 0 },
      }),
      { money: (value) => (value === null ? '—' : formatMoney(value)), ratio: (value) => (value === null ? '—' : formatRatio(value)) },
    );
    expect(rows[5]?.value).toBe('—');
  });

  it('含逗号与双引号的单元格被正确转义', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('plain')).toBe('plain');
  });

  it('行之间用 CRLF 连接', () => {
    const text = csvText([{ label: 'a', value: '1' }, { label: 'b', value: '2' }]);
    expect(text).toBe('a,1\r\nb,2');
  });
});
describe('统计口径的兜底', () => {
  it('statusRows：byStatus 整个缺失时按 ORDER_STATUSES 全 0，占比 null', () => {
    const rows = statusRows({ ...makeReport(), byStatus: undefined } as never);
    expect(rows.map((row) => row.count)).toEqual([0, 0, 0, 0]);
    expect(rows.every((row) => row.share === null)).toBe(true);
  });

  it('statusRows：契约外状态追加到末尾并按中文排序，占比按含未知项的总数算', () => {
    const rows = statusRows(makeReport({ byStatus: { active: 3, frozen: 1 } }));
    expect(rows.map((row) => row.key)).toEqual(['booking', 'active', 'completed', 'cancelled', 'frozen']);
    expect(rows.at(-1)).toEqual({ count: 1, key: 'frozen', share: 0.25 });
  });

  it('isEmptyReport：byStatus 缺失按 0 算，订单数为 0 且状态全 0 才算空', () => {
    expect(isEmptyReport({ ...makeReport(), byStatus: undefined, overview: { ...makeReport().overview, orderCount: 0 } } as never)).toBe(true);
    expect(isEmptyReport(makeReport({ overview: { ...makeReport().overview, orderCount: 0 } }))).toBe(false);
  });

  it('statisticsKpi：非有限金额按 0，订单数取整且不为负，比率分母为 0 时 null', () => {
    expect(
      statisticsKpi({ orderCount: -2.7, orderTotal: Number.NaN, personCount: 0, profitTotal: Number.POSITIVE_INFINITY }),
    ).toEqual({ avgTicket: null, grossMargin: null, orderCount: 0, orderTotal: 0, profitTotal: 0 });
    expect(statisticsKpi({ orderCount: 2, orderTotal: 1000, personCount: 4, profitTotal: 250 })).toEqual({
      avgTicket: 250,
      grossMargin: 0.25,
      orderCount: 2,
      orderTotal: 1000,
      profitTotal: 250,
    });
  });

  it('routeFilterOptions：空值与重复项剔除，按中文排序', () => {
    const options = routeFilterOptions([
      { region: ' 华东 ', routeType: '国内' },
      { region: '华东', routeType: null },
      { region: null, routeType: '出境' },
      { region: '   ', routeType: undefined },
      {},
    ]);
    expect(options).toEqual({ regions: ['华东'], routeTypes: ['出境', '国内'] });
  });

  it('groupOrders：缺失与非法金额按 0，空键保留成一行，同额按 key 排序', () => {
    const rows = groupOrders(
      [
        { adultCount: 2, childCount: 1, creatorName: '张三', profit: Number.NaN, receivableTotal: 100 },
        { adultCount: null, childCount: null, creatorName: '张三', profit: 50, receivableTotal: undefined },
        { adultCount: 1, creatorName: null, profit: 10, receivableTotal: 100 },
        { adultCount: 1, creatorName: '李四', profit: 10, receivableTotal: 100 },
      ] as never,
      (row: never) => (row as { creatorName?: null | string }).creatorName,
    );
    expect(rows.map((row) => [row.key, row.orderCount, row.orderTotal, row.profitTotal, row.personCount])).toEqual([
      ['', 1, 100, 10, 1],
      ['李四', 1, 100, 10, 1],
      ['张三', 2, 100, 50, 3],
    ]);
  });

  it('routeNameScope：两个筛选都没填不筛；无名线路跳过；region 缺失回落到 regionName', () => {
    const routes = [
      { name: '', region: '华东', routeType: '国内' },
      { name: '江南水乡', region: '华东', routeType: '国内' },
      { name: '丝路', region: null, regionName: '西北', routeType: '国内' },
      { name: '北海道', region: '境外', routeType: null },
    ];
    expect(routeNameScope(routes, '  ', '  ')).toBeNull();
    expect(routeNameScope(routes, '华东', '')).toEqual(['江南水乡']);
    expect(routeNameScope(routes, '西北', ' 国内 ')).toEqual(['丝路']);
    expect(routeNameScope(routes, '', '国内')).toEqual(['江南水乡', '丝路']);
  });

  it('filterOrdersByRouteScope：scope 为 null 原样返回，routeName 缺失按空串比对', () => {
    const rows = [{ routeName: '江南水乡' }, { routeName: null }, {}];
    expect(filterOrdersByRouteScope(rows, null)).toEqual(rows);
    expect(filterOrdersByRouteScope(rows, [' 江南水乡 '])).toHaveLength(1);
    expect(filterOrdersByRouteScope(rows, [''])).toHaveLength(2);
  });
});

describe('按线路名筛选与多列 CSV', () => {
  it('filterOrdersByRouteName：空白不筛，精确匹配含 trim，routeName 缺失不报错', () => {
    const rows = [{ routeName: '江南水乡 ' }, { routeName: null }, { routeName: '丝路' }];
    expect(filterOrdersByRouteName(rows, '  ')).toEqual(rows);
    expect(filterOrdersByRouteName(rows, '江南水乡')).toEqual([{ routeName: '江南水乡 ' }]);
    expect(filterOrdersByRouteName(rows, '不存在')).toEqual([]);
  });

  it('csvTable：首行表头、行尾 CRLF、含逗号引号换行的单元格按 RFC 4180 转义', () => {
    const text = csvTable(['线路', '备注'], [['江南水乡', '含逗号,和引号"'], ['丝路', '两行\n文本']]);
    expect(text.split('\r\n')).toHaveLength(3);
    expect(text.startsWith('线路,备注\r\n')).toBe(true);
    expect(text).toContain('"含逗号,和引号"""');
    expect(text).toContain('"两行');
  });
});

describe('极端脏数据的口径', () => {
  it('statusRows：未知状态值为 undefined 时不产生 NaN 占比', () => {
    const rows = statusRows({ ...makeReport(), byStatus: { active: 2, ghost: undefined } } as never);
    const ghost = rows.find((row) => row.key === 'ghost');
    expect(ghost).toEqual({ count: 0, key: 'ghost', share: null });
  });

  it('groupOrders：应收为 NaN、利润缺失时都按 0 累加，不污染合计', () => {
    const rows = groupOrders(
      [{ adultCount: 1, creatorName: '张三', profit: undefined, receivableTotal: Number.NaN }] as never,
      (row: never) => (row as { creatorName?: null | string }).creatorName,
    );
    expect(rows).toEqual([
      { avgTicket: 0, grossMargin: null, key: '张三', orderCount: 1, orderTotal: 0, personCount: 1, profitTotal: 0 },
    ]);
  });

  it('routeNameScope：线路缺 name 时整条跳过，不把空名字塞进允许集合', () => {
    const routes = [{ region: '华东' }, { name: '  ', region: '华东' }, { name: '江南', region: '华东' }];
    expect(routeNameScope(routes, '华东', '')).toEqual(['江南']);
    expect(routeNameScope([{ name: '丝路', regionName: '西北' }], '西北', '')).toEqual(['丝路']);
  });
});
describe('线路缺地区信息时按空串参与类型筛选', () => {
  it('routeNameScope：只按线路类型筛选时，region/regionName 都缺的线路也能命中', () => {
    expect(routeNameScope([{ name: '江南', routeType: '国内' }, { name: '丝路' }], '', '国内')).toEqual(['江南']);
  });
});
