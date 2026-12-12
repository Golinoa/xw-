import { describe, expect, it } from 'vitest';
import {
  createFinanceApplicationRequestSchema,
  financeApplicationBatchRequestSchema,
  decideFinanceApplicationRequestSchema,
  financeApplicationItemSchema,
  financeApplicationListQuerySchema,
  financeApplicationReasonRequestSchema,
} from './finance-applications';

/**
 * 这些断言守的不是「schema 能跑」，而是几条会真的造成资金差的边界：
 * 0 元或三位小数的金额、驳回不写意见、撤回不写原因。
 * 每一条在数据库层也有对应的守卫，这里管的是「别让用户点完按钮才看到错误」。
 */

function createRequest(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'receipt',
    orderId: 'order-1',
    lineId: 'rec-1',
    amount: 3000,
    method: 'bank',
    occurredOn: '2026-10-29',
    ...overrides,
  };
}

describe('finance application create contract', () => {
  it('accepts a receipt against a receivable line', () => {
    const parsed = createFinanceApplicationRequestSchema.parse(createRequest());
    expect(parsed.amount).toBe(3000);
    expect(parsed.kind).toBe('receipt');
  });

  it('accepts a payment against a payable line', () => {
    const parsed = createFinanceApplicationRequestSchema.parse(
      createRequest({ kind: 'payment', lineId: 'pay-1', method: 'cash' }),
    );
    expect(parsed.kind).toBe('payment');
  });

  it('rejects a zero amount', () => {
    // 库上是 CHECK (amount > 0)；放过去只会换来一次 AMOUNT_INVALID 往返。
    const result = createFinanceApplicationRequestSchema.safeParse(createRequest({ amount: 0 }));
    expect(result.success).toBe(false);
  });

  it('rejects a negative amount', () => {
    const result = createFinanceApplicationRequestSchema.safeParse(createRequest({ amount: -1 }));
    expect(result.success).toBe(false);
  });

  it('rejects amounts with more than two decimals', () => {
    const result = createFinanceApplicationRequestSchema.safeParse(
      createRequest({ amount: 3000.005 }),
    );
    expect(result.success).toBe(false);
  });

  it('rejects an unknown payment method', () => {
    const result = createFinanceApplicationRequestSchema.safeParse(
      createRequest({ method: 'cheque' }),
    );
    expect(result.success).toBe(false);
  });

  it('rejects a non ISO occurred date', () => {
    const result = createFinanceApplicationRequestSchema.safeParse(
      createRequest({ occurredOn: '2026/10/29' }),
    );
    expect(result.success).toBe(false);
  });

  it('rejects a reference number longer than the column allows', () => {
    const result = createFinanceApplicationRequestSchema.safeParse(
      createRequest({ referenceNo: 'x'.repeat(65) }),
    );
    expect(result.success).toBe(false);
  });

  it('treats an empty reference number as invalid rather than as absent', () => {
    // 空串会被库原样存下，列表上出现一列「流水号：」后面什么都没有。
    const result = createFinanceApplicationRequestSchema.safeParse(
      createRequest({ referenceNo: '   ' }),
    );
    expect(result.success).toBe(false);
  });

  it('keeps the line kind explicit instead of inferring it from amount sign', () => {
    // 付款金额同样是正数：正负号从来不是收付的区分依据。
    const parsed = createFinanceApplicationRequestSchema.parse(
      createRequest({ kind: 'payment', lineId: 'pay-1' }),
    );
    expect(parsed.amount).toBeGreaterThan(0);
    expect(parsed.kind).toBe('payment');
  });
});

describe('finance application list query contract', () => {
  it('accepts the method and submitter filters the review workbench needs', () => {
    const parsed = financeApplicationListQuerySchema.parse({
      method: 'wechat',
      createdBy: 'user-a',
    });
    expect(parsed.method).toBe('wechat');
    expect(parsed.createdBy).toBe('user-a');
  });

  it('rejects an unknown payment method instead of silently filtering nothing', () => {
    const result = financeApplicationListQuerySchema.safeParse({ method: 'cheque' });
    expect(result.success).toBe(false);
  });

  it('rejects a blank submitter id', () => {
    const result = financeApplicationListQuerySchema.safeParse({ createdBy: '  ' });
    expect(result.success).toBe(false);
  });
});

describe('finance application decision contract', () => {
  it('accepts an approval without an opinion', () => {
    const parsed = decideFinanceApplicationRequestSchema.parse({
      action: 'approve',
      version: 1,
    });
    expect(parsed.action).toBe('approve');
  });

  it('rejects a rejection without an opinion', () => {
    const result = decideFinanceApplicationRequestSchema.safeParse({
      action: 'reject',
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it('rejects a rejection with a blank opinion', () => {
    const result = decideFinanceApplicationRequestSchema.safeParse({
      action: 'reject',
      opinion: '   ',
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it('accepts a rejection with an opinion', () => {
    const parsed = decideFinanceApplicationRequestSchema.parse({
      action: 'reject',
      opinion: '金额与合同不一致',
      version: 3,
    });
    expect(parsed.opinion).toBe('金额与合同不一致');
  });

  it('refuses actions that the decide endpoint does not own', () => {
    // 撤回与撤销走各自的端点：它们要校验创建人与管理员，混进同一个 action 枚举
    // 会让「谁能做什么」变成一处 if 判断。
    for (const action of ['withdraw', 'undo']) {
      const result = decideFinanceApplicationRequestSchema.safeParse({ action, version: 1 });
      expect(result.success).toBe(false);
    }
  });

  it('requires a version for the optimistic lock', () => {
    const result = decideFinanceApplicationRequestSchema.safeParse({ action: 'approve' });
    expect(result.success).toBe(false);
  });
});

describe('finance application reason contract', () => {
  it('requires a non blank reason', () => {
    for (const reason of [undefined, '', '  ']) {
      const result = financeApplicationReasonRequestSchema.safeParse({ reason, version: 1 });
      expect(result.success).toBe(false);
    }
  });

  it('accepts a reason with a version', () => {
    const parsed = financeApplicationReasonRequestSchema.parse({
      reason: '客户临时取消',
      version: 2,
    });
    expect(parsed.reason).toBe('客户临时取消');
  });
});

describe('finance application list query', () => {
  it('defaults to newest first with the shared page size', () => {
    const parsed = financeApplicationListQuerySchema.parse({});
    expect(parsed).toMatchObject({ page: 1, pageSize: 15, sort: 'createdAt', order: 'desc' });
  });

  it('accepts the pending filter that the review queue uses', () => {
    const parsed = financeApplicationListQuerySchema.parse({ status: 'pending' });
    expect(parsed.status).toBe('pending');
  });

  it('rejects an unknown status value', () => {
    const result = financeApplicationListQuerySchema.safeParse({ status: 'waiting' });
    expect(result.success).toBe(false);
  });

  it('rejects a sort field outside the whitelist', () => {
    // PostgREST 的 order 参数在标识符位置，不能参数化绑定，只能白名单。
    const result = financeApplicationListQuerySchema.safeParse({ sort: 'status' });
    expect(result.success).toBe(false);
  });
});

describe('finance application item contract', () => {
  /**
   * 供应商名与订单状态都不是申请表上的列：一个在 suppliers、一个在 orders，
   * 由服务层查出后挂到条目上。契约把它们都写成可空可选——供应商在收款申请上
   * 本来就不存在（应付明细才有 supplier_id），旧调用方也不会突然因为多了两个
   * 必填字段而解析失败。
   */
  function item(overrides: Record<string, unknown> = {}) {
    return {
      id: 'app-1',
      kind: 'payment',
      status: 'pending',
      currentStep: 1,
      orderId: 'order-1',
      orderNumber: 'SO-20261029-000009',
      customerName: '张三',
      lineId: 'pay-1',
      lineName: '地接费',
      amount: 3000,
      method: 'bank',
      occurredOn: '2026-10-29',
      referenceNo: null,
      voucherUrl: null,
      remark: null,
      createdBy: 'user-a',
      createdAt: '2026-10-29T00:00:00Z',
      updatedAt: '2026-10-29T00:00:00Z',
      version: 1,
      ...overrides,
    };
  }

  it('carries the supplier name and the raw order status', () => {
    const parsed = financeApplicationItemSchema.parse(
      item({ supplierName: '云南地接社', orderStatus: 'confirmed' }),
    );
    expect(parsed.supplierName).toBe('云南地接社');
    expect(parsed.orderStatus).toBe('confirmed');
  });

  it('accepts a receipt row that has no supplier', () => {
    const parsed = financeApplicationItemSchema.parse(
      item({ kind: 'receipt', lineId: 'rec-1', supplierName: null, orderStatus: null }),
    );
    expect(parsed.supplierName).toBeNull();
    expect(parsed.orderStatus).toBeNull();
  });

  it('keeps both fields optional so older callers still parse', () => {
    const parsed = financeApplicationItemSchema.parse(item());
    expect(parsed.supplierName).toBeUndefined();
    expect(parsed.orderStatus).toBeUndefined();
  });
});

describe('finance application trash contract', () => {
  const uuid = 'a1b2c3d4-0000-4000-8000-000000000001';

  it('accepts the three batch actions the target site exposes', () => {
    for (const action of ['delete', 'restore', 'purge']) {
      const parsed = financeApplicationBatchRequestSchema.parse({ action, ids: [uuid] });
      expect(parsed.action).toBe(action);
    }
  });

  it('rejects an empty selection and an unknown action', () => {
    // 空选批量删除若放行，服务端会收到一次 0 行的「成功」，用户以为删掉了。
    expect(
      financeApplicationBatchRequestSchema.safeParse({ action: 'delete', ids: [] }).success,
    ).toBe(false);
    expect(
      financeApplicationBatchRequestSchema.safeParse({ action: 'destroy', ids: [uuid] }).success,
    ).toBe(false);
  });

  it('rejects non-uuid ids before they reach PostgREST', () => {
    const result = financeApplicationBatchRequestSchema.safeParse({
      action: 'delete',
      ids: ['app-1'],
    });
    expect(result.success).toBe(false);
  });

  it('caps one batch at 100 rows', () => {
    const ids = Array.from({ length: 101 }, () => uuid);
    expect(financeApplicationBatchRequestSchema.safeParse({ action: 'delete', ids }).success).toBe(
      false,
    );
  });

  it('defaults the list to the live view and reads the trash view on demand', () => {
    expect(financeApplicationListQuerySchema.parse({}).trashed).toBeUndefined();
    expect(financeApplicationListQuerySchema.parse({ trashed: '1' }).trashed).toBe(true);
    expect(financeApplicationListQuerySchema.parse({ trashed: true }).trashed).toBe(true);
  });

  it('carries the deletion timestamp so the trash view can render 删除时间', () => {
    const parsed = financeApplicationItemSchema.parse({
      id: 'app-1',
      kind: 'payment',
      status: 'pending',
      currentStep: 1,
      orderId: 'order-1',
      orderNumber: 'SO-1',
      customerName: '张三',
      lineId: 'pay-1',
      lineName: '地接费',
      amount: 1,
      method: 'bank',
      occurredOn: '2026-12-12',
      referenceNo: null,
      voucherUrl: null,
      remark: null,
      createdBy: 'user-a',
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
      version: 1,
      deletedAt: '2026-12-12T03:00:00Z',
    });
    expect(parsed.deletedAt).toBe('2026-12-12T03:00:00Z');
  });
});

describe('finance application supplier filter contract', () => {
  it('accepts a uuid supplier id', () => {
    const parsed = financeApplicationListQuerySchema.parse({
      supplierId: 'a1b2c3d4-0000-4000-8000-000000000001',
    });
    expect(parsed.supplierId).toBe('a1b2c3d4-0000-4000-8000-000000000001');
  });

  it('rejects a supplier id that is not a uuid', () => {
    // 供应商 id 会直接进 PostgREST 的 eq. 表达式；不在这里拦住，非法值会变成一次空结果
    // 而不是 400——用户看到的是「这家供应商没有单据」，那是错的结论。
    for (const supplierId of ['云南地接社', 'supplier-1', 'a1b2c3d4']) {
      const result = financeApplicationListQuerySchema.safeParse({ supplierId });
      expect(result.success).toBe(false);
    }
  });
});
