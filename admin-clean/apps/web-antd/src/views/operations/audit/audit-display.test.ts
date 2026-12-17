import { auditEventSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  actionLabelOf,
  actorOf,
  auditCsvFilename,
  auditQueryOf,
  buildAuditCsv,
  classifyAction,
  csvCell,
  csvRow,
  dateBoundaryOf,
  EMPTY_AUDIT_FILTERS,
  entityLabelOf,
  exportPages,
  hasActor,
  levelLabelKey,
  levelSourceOf,
  objectDisplayOf,
  objectOf,
  toCsvRows,
  transitionOf,
} from './audit-display';

function eventFixture(overrides: Record<string, unknown> = {}) {
  return auditEventSchema.parse({
    action: 'finance_application.transitioned',
    actorName: '李四',
    createdAt: '2026-11-20T10:00:00.000Z',
    deviceSummary: 'Chrome / macOS',
    entityId: 'app-9',
    entityType: 'finance_application',
    id: 'audit-9',
    ipSummary: '10.0.0.1',
    requestId: 'req-1',
    summary: 'pending → approved',
    ...overrides,
  });
}

describe('classifyAction', () => {
  it('审批动作归 approval', () => {
    expect(classifyAction('finance_application.transitioned')).toBe('approval');
  });

  it('状态变更归 status_change', () => {
    expect(classifyAction('order.status_changed')).toBe('status_change');
  });

  it('金额变更归 amount_change', () => {
    expect(classifyAction('order.amount_changed')).toBe('amount_change');
  });

  it('未知动作归 operation，而不是留空', () => {
    expect(classifyAction('member.role_changed')).toBe('operation');
  });

  it('空动作也是 operation', () => {
    expect(classifyAction('')).toBe('operation');
  });
});

describe('levelLabelKey', () => {
  it('每种分类都指向自己的语言包键', () => {
    expect(levelLabelKey('approval')).toBe('audit.stageApproval');
    expect(levelLabelKey('status_change')).toBe('audit.stageStatusChange');
    expect(levelLabelKey('amount_change')).toBe('audit.stageAmountChange');
    expect(levelLabelKey('operation')).toBe('audit.stageOperation');
    expect(levelLabelKey('none')).toBe('audit.stageNone');
  });
});

describe('transitionOf', () => {
  it('识别服务端 summarize 拼的箭头', () => {
    expect(transitionOf('pending → approved')).toEqual({ from: 'pending', to: 'approved' });
  });

  it('也识别 ASCII 箭头', () => {
    expect(transitionOf('booking -> active')).toEqual({ from: 'booking', to: 'active' });
  });

  it('没有箭头时返回 null', () => {
    expect(transitionOf('订单 SO20261120001')).toBeNull();
  });

  it('箭头两侧缺词时返回 null', () => {
    expect(transitionOf('→ approved')).toBeNull();
    expect(transitionOf('pending →')).toBeNull();
  });

  it('箭头两侧的空白（含全角空格、BOM）被吃掉，不进入前后状态词', () => {
    // 服务端 summarize 用 `${from} → ${to}` 拼接，但 summary 走文本链路时可能夹全角空格；
    // 级次列要还原成「pending → approved」，而不是「\u3000pending」这种带空白的键。
    expect(transitionOf('pending\u3000→\u3000approved')).toEqual({
      from: 'pending',
      to: 'approved',
    });
    expect(transitionOf('\uFEFFpending -> approved\u00A0')).toEqual({
      from: 'pending',
      to: 'approved',
    });
  });

  it('只有一行的箭头也能识别；两侧都是状态词时原样拆分', () => {
    expect(transitionOf('draft->submitted')).toEqual({ from: 'draft', to: 'submitted' });
    // 一条 summary 里出现两次迁移时只认第一段，避免级次列被拼成一大串。
    expect(transitionOf('pending → approved → paid')).toEqual({ from: 'pending', to: 'approved' });
  });
});

describe('levelSourceOf', () => {
  it('有迁移轨迹时原样使用 summary 文本', () => {
    const result = levelSourceOf(eventFixture());
    expect(result.kind).toBe('approval');
    expect(result.text).toBe('pending → approved');
  });

  it('没有轨迹时 text 为空，由页面翻译分类兜底', () => {
    const result = levelSourceOf(eventFixture({ action: 'order.created', summary: '订单 SO1' }));
    expect(result.kind).toBe('operation');
    expect(result.text).toBe('');
  });
});

describe('objectOf / actorOf / hasActor', () => {
  it('类型与 ID 都在时拼成一段', () => {
    expect(objectOf(eventFixture())).toBe('finance_application app-9');
  });

  it('只有 ID 时只给 ID', () => {
    expect(objectOf(eventFixture({ entityType: null }))).toBe('app-9');
  });

  it('都没有时是空串', () => {
    expect(objectOf(eventFixture({ entityId: null, entityType: null }))).toBe('');
  });

  it('action 代号翻成中文，未收录的原样返回', () => {
    expect(actionLabelOf('order.status_changed')).toBe('订单状态变更');
    expect(actionLabelOf('finance_application.approve')).toBe('finance_application.approve');
    expect(actionLabelOf(null)).toBe('');
  });

  it('表格里把 entityType 翻成中文、uuid 只留前 8 位', () => {
    const event = eventFixture({
      entityId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
      entityType: 'order',
    });
    expect(objectDisplayOf(event)).toBe('订单 1da5bafc');
    // 完整 id 仍由 objectOf 提供，导出 CSV 用它。
    expect(objectOf(event)).toBe('order 1da5bafc-aba1-4856-9dc6-682ef0e190ff');
  });

  it('未知 entityType 原样显示，不编中文名', () => {
    expect(entityLabelOf('mystery_thing')).toBe('mystery_thing');
    expect(objectDisplayOf(eventFixture({ entityId: 'x-1', entityType: 'mystery_thing' }))).toBe(
      'mystery_thing x-1',
    );
  });

  it('只有 id 或只有类型时都还能显示', () => {
    expect(objectDisplayOf(eventFixture({ entityType: null }))).toBe('app-9');
    expect(objectDisplayOf(eventFixture({ entityId: null }))).toBe('收付款申请');
  });

  it('操作者原样返回，空串才算缺失', () => {
    expect(actorOf(eventFixture())).toBe('李四');
    expect(hasActor(eventFixture())).toBe(true);
    expect(hasActor(eventFixture({ actorName: '   ' }))).toBe(false);
  });
});

describe('auditQueryOf', () => {
  it('默认只带排序与分页', () => {
    expect(auditQueryOf(EMPTY_AUDIT_FILTERS)).toEqual({
      order: 'desc',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
    });
  });

  it('空筛选不进查询串', () => {
    const query = auditQueryOf({ ...EMPTY_AUDIT_FILTERS, action: '   ' });
    expect('action' in query).toBe(false);
  });

  it('有筛选时带上 trim 后的值', () => {
    const query = auditQueryOf({
      ...EMPTY_AUDIT_FILTERS,
      action: ' order.status_changed ',
      entityType: ' order ',
    });
    expect(query.action).toBe('order.status_changed');
    expect(query.entityType).toBe('order');
  });

  it('非法页码被夹到 1', () => {
    const query = auditQueryOf({ ...EMPTY_AUDIT_FILTERS, page: 0, pageSize: 0 });
    expect(query.page).toBe(1);
    expect(query.pageSize).toBe(15);
  });
});

describe('csvCell / csvRow', () => {
  it('普通文本不加引号', () => {
    expect(csvCell('订单 SO1')).toBe('订单 SO1');
  });

  it('含逗号时加引号', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
  });

  it('含双引号时转义成两个', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it('含换行时加引号', () => {
    expect(csvCell('a\nb')).toBe('"a\nb"');
  });

  it('null 与 undefined 变成空格子', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('行按列序 join', () => {
    expect(csvRow(['t', 'actor', 'obj', 'act', 'lv', 's'])).toBe('t,actor,obj,act,lv,s');
  });
});

describe('toCsvRows / buildAuditCsv', () => {
  it('列序与表格一致：时间/操作者/对象/动作/级次/详情', () => {
    const [row] = toCsvRows([eventFixture()], () => 'pending → approved');
    expect(row?.actor).toBe('李四');
    expect(row?.object).toBe('finance_application app-9');
    expect(row?.action).toBe('finance_application.transitioned');
    expect(row?.level).toBe('pending → approved');
    expect(row?.summary).toBe('pending → approved');
  });

  it('非法时间原样保留，不让导出出现 Invalid Date', () => {
    const [row] = toCsvRows([eventFixture({ createdAt: 'not-a-date' })], () => '');
    expect(row?.time).toBe('not-a-date');
  });

  it('CSV 带 BOM 且以 CRLF 分行', () => {
    const csv = buildAuditCsv(
      toCsvRows([eventFixture()], () => 'pending → approved'),
      ['时间', '操作者', '对象', '动作', '级次', '详情'],
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('\r\n');
    // BOM 挂在表头行前面，导出到 Excel 才不会把中文读成乱码。
    expect(csv.split('\r\n')[0]).toBe('\uFEFF时间,操作者,对象,动作,级次,详情');
  });
});

describe('auditCsvFilename', () => {
  it('文件名带日期与时分', () => {
    expect(auditCsvFilename(new Date(2026, 10, 20, 9, 5))).toBe('audit-events-20261120-0905.csv');
  });
});

describe('exportPages', () => {
  it('按总数算页码序列', () => {
    expect(exportPages(45, 15, 5)).toEqual([1, 2, 3]);
  });

  it('受 maxPages 限制', () => {
    expect(exportPages(300, 15, 2)).toEqual([1, 2]);
  });

  it('总数为 0 时没有页码', () => {
    expect(exportPages(0, 15, 5)).toEqual([]);
  });

  it('不足一页也算一页', () => {
    expect(exportPages(1, 15, 5)).toEqual([1]);
  });
});

describe('dateBoundaryOf', () => {
  it('from 取当天本地 00:00，to 取当天本地 23:59:59.999，都转成 ISO', () => {
    expect(dateBoundaryOf('2026-11-20', 'from')).toBe(
      new Date('2026-11-20T00:00:00.000').toISOString(),
    );
    expect(dateBoundaryOf('2026-11-20', 'to')).toBe(
      new Date('2026-11-20T23:59:59.999').toISOString(),
    );
  });

  it('to 不是 00:00，否则选同一天会把当天记录全排除', () => {
    expect(dateBoundaryOf('2026-11-20', 'to')).not.toBe(
      new Date('2026-11-20T00:00:00.000').toISOString(),
    );
  });

  it('空值与非法日期返回 undefined，不发会被契约拒掉的串', () => {
    expect(dateBoundaryOf('', 'from')).toBeUndefined();
    expect(dateBoundaryOf(undefined, 'to')).toBeUndefined();
    expect(dateBoundaryOf('2026/11/20', 'from')).toBeUndefined();
    expect(dateBoundaryOf('2026-13-45', 'from')).toBeUndefined();
  });
});

describe('auditQueryOf 的日期区间', () => {
  it('起止日期都选时带 from/to，其余筛选照旧', () => {
    const query = auditQueryOf({
      ...EMPTY_AUDIT_FILTERS,
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(Object.keys(query).toSorted()).toEqual([
      'from',
      'order',
      'page',
      'pageSize',
      'sort',
      'to',
    ]);
    expect(query.from).toBe(new Date('2026-11-01T00:00:00.000').toISOString());
    expect(query.to).toBe(new Date('2026-11-30T23:59:59.999').toISOString());
  });

  it('空日期不进查询串', () => {
    const query = auditQueryOf({ ...EMPTY_AUDIT_FILTERS });
    expect('from' in query).toBe(false);
    expect('to' in query).toBe(false);
  });
});

describe('契约字段缺省：服务端没给 action/summary/actorName', () => {
  it('action 与 summary 都缺时级次归类 operation、来源文本为空', () => {
    // 读侧用 `?? ''` 兜底这两列（auditEventSchema 声明是必填 string，实际库里有空值）。
    const event = { ...eventFixture(), action: null, summary: null } as never;
    expect(levelSourceOf(event)).toEqual({ kind: 'operation', text: '' });
  });

  it('actorName 缺时操作者收敛成空串，hasActor 判否', () => {
    const event = { ...eventFixture(), actorName: null } as never;
    expect(actorOf(event)).toBe('');
    expect(hasActor(event)).toBe(false);
  });

  it('导出行的 action/summary 缺省落成空格子，级次走调用方传入的取值函数', () => {
    const rows = toCsvRows(
      [{ ...eventFixture(), action: null, summary: null } as never],
      (event) => event.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe('');
    expect(rows[0]?.summary).toBe('');
    expect(rows[0]?.level).toBe('audit-9');
    expect(rows[0]?.object).toBe('finance_application app-9');
  });
});
