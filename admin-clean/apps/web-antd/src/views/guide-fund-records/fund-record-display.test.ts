import { financeApplicationItemSchema } from '@erp/contracts';
import { describe, expect, it } from 'vitest';

import {
  filterFundRows,
  fundQueryToParams,
  fundQueryToRoute,
  isFundStatus,
  matchesFundGuide,
  readFundQuery,
  summarizeFundRows,
  toFundRows,
} from './fund-record-display';

function item(overrides: Record<string, unknown> = {}) {
  return financeApplicationItemSchema.parse({
    amount: 500,
    createdAt: '2026-11-20T02:00:00.000Z',
    createdBy: 'user-1',
    currentStep: 1,
    customerName: '张伟',
    id: 'app-1',
    kind: 'payment',
    lineId: 'pay-1',
    lineName: '包车 3 天',
    method: 'cash',
    occurredOn: '2026-11-20',
    orderId: 'order-1',
    orderNumber: 'OD-20261120-001',
    referenceNo: null,
    remark: null,
    status: 'pending',
    updatedAt: '2026-11-20T02:00:00.000Z',
    version: 1,
    voucherUrl: null,
    ...overrides,
  });
}

const OWNERS: Record<string, { guideId: null | string; guideName: string }> = {
  'order-1': { guideId: 'guide-li', guideName: '李导' },
  'order-2': { guideId: 'guide-wang', guideName: '王导' },
};

function ownerOf(orderId: string) {
  return OWNERS[orderId];
}

describe('付款申请摊成报账行', () => {
  it('导游来自订单的计调负责人映射，项目名取明细行快照', () => {
    const rows = toFundRows([item()], ownerOf);
    expect(rows[0]!.guideId).toBe('guide-li');
    expect(rows[0]!.guideName).toBe('李导');
    expect(rows[0]!.projectName).toBe('包车 3 天');
    expect(rows[0]!.date).toBe('2026-11-20');
    expect(rows[0]!.status).toBe('pending');
  });

  it('订单没有负责人时导游为空，不会被编成任何人', () => {
    const rows = toFundRows([item({ orderId: 'order-x', orderNumber: 'OD-X' })], ownerOf);
    expect(rows[0]!.guideId).toBeNull();
    expect(rows[0]!.guideName).toBe('');
  });

  it('空列表得到空数组', () => {
    expect(toFundRows([], ownerOf)).toEqual([]);
  });
});

describe('汇总卡三种口径', () => {
  const rows = toFundRows(
    [
      item({ amount: 300, id: 'a1', status: 'approved' }),
      item({ amount: 200, id: 'a2', status: 'pending' }),
      item({ amount: 100, id: 'a3', status: 'rejected', orderId: 'order-2', orderNumber: 'OD-2' }),
      item({ amount: 50.25, id: 'a4', status: 'withdrawn' }),
    ],
    ownerOf,
  );

  it('垫付合计含已驳回与已撤回，已报销只算通过，未报销只算审批中', () => {
    const summary = summarizeFundRows(rows);
    expect(summary.advanceTotal).toBe(650.25);
    expect(summary.reimbursed).toBe(300);
    expect(summary.outstanding).toBe(200);
    expect(summary.dropped).toBe(150.25);
    expect(summary.rowCount).toBe(4);
  });

  it('金额保留两位小数，空数据全为 0', () => {
    const summary = summarizeFundRows(toFundRows([item({ amount: 0.1 }), item({ amount: 0.2 })], ownerOf));
    expect(summary.advanceTotal).toBe(0.3);
    expect(summarizeFundRows([])).toEqual({
      advanceTotal: 0,
      dropped: 0,
      outstanding: 0,
      reimbursed: 0,
      rowCount: 0,
    });
  });
});

describe('本地筛选', () => {
  const rows = toFundRows(
    [
      item({ amount: 300, id: 'a1', status: 'approved' }),
      item({ amount: 200, id: 'a2', status: 'pending', orderId: 'order-2', orderNumber: 'OD-2' }),
      item({ amount: 100, id: 'a3', status: 'pending', orderId: 'order-x', orderNumber: 'OD-X' }),
    ],
    ownerOf,
  );

  it('按导游筛只在已加载的这一页生效', () => {
    expect(filterFundRows(rows, { guide: 'guide-li', status: 'all' })).toHaveLength(1);
    expect(filterFundRows(rows, { guide: 'guide-wang', status: 'all' })).toHaveLength(1);
  });

  it('「未指派」只选出没有负责人的那行', () => {
    expect(filterFundRows(rows, { guide: 'none', status: 'all' })).toHaveLength(1);
    expect(matchesFundGuide(rows[0]!, 'none')).toBe(false);
  });

  it('导游与状态筛选取交集', () => {
    expect(filterFundRows(rows, { guide: 'all', status: 'pending' })).toHaveLength(2);
    expect(filterFundRows(rows, { guide: 'guide-li', status: 'pending' })).toHaveLength(0);
  });

  it('只认契约里的四种申请状态', () => {
    expect(isFundStatus('withdrawn')).toBe(true);
    expect(isFundStatus('paid')).toBe(false);
  });
});

describe('查询串与请求参数', () => {
  it('空地址栏回落成第一页 15 条、全部筛选', () => {
    expect(readFundQuery({})).toEqual({ guide: 'all', page: 1, pageSize: 15, status: 'all' });
  });

  it('非法页码与非法每页条数被纠正而不是透传', () => {
    const query = readFundQuery({ page: '0', pageSize: '7', status: 'nope' });
    expect(query.page).toBe(1);
    expect(query.pageSize).toBe(15);
    expect(query.status).toBe('all');
  });

  it('合法值原样读回，回写时省略「全部」', () => {
    const query = readFundQuery({ guide: 'guide-li', page: '2', pageSize: '30', status: 'approved' });
    expect(query).toEqual({ guide: 'guide-li', page: 2, pageSize: 30, status: 'approved' });
    expect(fundQueryToRoute({ guide: 'all', page: 2, pageSize: 30, status: 'all' })).toEqual({
      page: '2',
      pageSize: '30',
    });
  });

  it('发给服务端的参数固定 kind=payment 与按发生日期排序，不带导游', () => {
    expect(fundQueryToParams({ guide: 'guide-li', page: 1, pageSize: 15, status: 'pending' })).toEqual({
      kind: 'payment',
      order: 'desc',
      page: 1,
      pageSize: 15,
      sort: 'occurredOn',
      status: 'pending',
    });
    const all = fundQueryToParams({ guide: 'guide-li', page: 1, pageSize: 15, status: 'all' });
    expect('status' in all).toBe(false);
    expect('guide' in all).toBe(false);
  });

  it('同名参数以数组出现（?status=a&status=b）时只取第一个值', () => {
    // 重复参数被解析成数组时取首个值，避免把数组当字符串塞进筛选。
    const query = readFundQuery({
      guide: ['guide-li', 'guide-wang'],
      page: ['3', '4'],
      pageSize: ['50', '100'],
      status: ['approved', 'pending'],
    });
    expect(query).toEqual({ guide: 'guide-li', page: 3, pageSize: 50, status: 'approved' });
  });

  it('数组首元素不是字符串时按缺失处理，回落第一页 15 条', () => {
    const query = readFundQuery({
      guide: [7, 'guide-li'],
      page: [2, '3'],
      pageSize: [30, '50'],
      status: [true, 'approved'],
    });
    expect(query).toEqual({ guide: 'all', page: 1, pageSize: 15, status: 'all' });
  });

  it('非「全部」的状态与导游写进地址栏后读回来仍是同一组筛选', () => {
    const route = fundQueryToRoute({ guide: 'guide-wang', page: 4, pageSize: 100, status: 'withdrawn' });
    expect(route).toEqual({
      guide: 'guide-wang',
      page: '4',
      pageSize: '100',
      status: 'withdrawn',
    });
    expect(readFundQuery(route)).toEqual({
      guide: 'guide-wang',
      page: 4,
      pageSize: 100,
      status: 'withdrawn',
    });
  });

  it('「未指派」是一条真实的筛选值，回写地址栏后仍读回 none', () => {
    expect(fundQueryToRoute({ guide: 'none', page: 1, pageSize: 15, status: 'all' })).toEqual({
      guide: 'none',
      page: '1',
      pageSize: '15',
    });
  });
});
