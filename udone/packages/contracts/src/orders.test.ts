import { describe, expect, it } from 'vitest';
import {
  createOrderRequestSchema,
  orderListItemSchema,
  orderListQuerySchema,
  updateOrderRequestSchema,
} from './orders';

/**
 * 更新请求的金额行带 id 是这一版契约的关键变化：
 * 没有 id，服务端只能把旧行删掉重建，行上的 `confirmed_amount` 会归零。
 */
const base = {
  customerId: 'cust-1',
  orderType: 'active' as const,
  adultCount: 2,
  childCount: 0,
  receivables: [],
  payables: [],
  version: 1,
};

describe('updateOrderRequestSchema line identity', () => {
  it('keeps the id of an existing line', () => {
    const parsed = updateOrderRequestSchema.safeParse({
      ...base,
      receivables: [{ id: 'rec-1', name: '团费', amount: 7500 }],
      payables: [{ id: 'pay-1', name: '地接', amount: 4800, supplierId: 'sup-1' }],
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.receivables[0]?.id).toBe('rec-1');
    expect(parsed.data.payables[0]?.id).toBe('pay-1');
  });

  it('accepts a line without an id, meaning it is a new line', () => {
    const parsed = updateOrderRequestSchema.safeParse({
      ...base,
      receivables: [{ name: '新增自费项目', amount: 300 }],
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.receivables[0]?.id).toBeUndefined();
  });

  it('rejects the same receivable id twice', () => {
    const parsed = updateOrderRequestSchema.safeParse({
      ...base,
      receivables: [
        { id: 'rec-1', name: '团费', amount: 7500 },
        { id: 'rec-1', name: '团费重复', amount: 100 },
      ],
    });

    expect(parsed.success).toBe(false);
  });

  it('rejects the same payable id twice', () => {
    const parsed = updateOrderRequestSchema.safeParse({
      ...base,
      payables: [
        { id: 'pay-1', name: '地接', amount: 4800, supplierId: 'sup-1' },
        { id: 'pay-1', name: '地接重复', amount: 1, supplierId: 'sup-1' },
      ],
    });

    expect(parsed.success).toBe(false);
  });

  it('still enforces two-decimal money on updated lines', () => {
    const parsed = updateOrderRequestSchema.safeParse({
      ...base,
      receivables: [{ id: 'rec-1', name: '团费', amount: 0.001 }],
    });

    expect(parsed.success).toBe(false);
  });
});

describe('createOrderRequestSchema', () => {
  it('does not carry line ids into a create request', () => {
    const parsed = createOrderRequestSchema.safeParse({
      ...base,
      receivables: [{ id: 'rec-1', name: '团费', amount: 7500 }],
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    // 新建时行还不存在，id 只能是误传；把它留下来会让调用方以为自己指定了行号。
    expect(parsed.data.receivables[0]).not.toHaveProperty('id');
  });
});

/**
 * 订单列表 1:1 复刻新增的三列。
 *
 * 这三个值都不是 orders 表上的列：客户来源来自 customers→customer_sources、
 * 供应商来自应付明细、创建人来自成员显示名。它们必须是 optional——列表、详情、
 * 回收站、导出是四个不同的组装函数，只有列表会带这三列；如果做成必填，
 * 其它三个函数的返回值会当场不满足契约。
 */
const listItem = {
  id: 'order-1',
  orderNumber: 'SO-20261029-000001',
  customerId: 'cust-1',
  customerName: '张三',
  orderType: 'active' as const,
  status: 'active' as const,
  adultCount: 2,
  childCount: 1,
  personCount: 3,
  receivableTotal: 12000,
  payableTotal: 9000,
  profit: 3000,
  uncollectedAmount: 12000,
  unpaidAmount: 9000,
  createdAt: '2026-10-29T00:00:00Z',
  updatedAt: '2026-10-29T00:00:00Z',
};

describe('orderListItemSchema replica columns', () => {
  it('accepts customerSource, supplierName and creatorName', () => {
    const parsed = orderListItemSchema.safeParse({
      ...listItem,
      customerSource: '抖音',
      supplierName: '某地接社',
      creatorName: '王五',
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.customerSource).toBe('抖音');
    expect(parsed.data.supplierName).toBe('某地接社');
    expect(parsed.data.creatorName).toBe('王五');
  });

  it('keeps the three columns optional for detail and export producers', () => {
    const parsed = orderListItemSchema.safeParse(listItem);

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).not.toHaveProperty('customerSource');
    expect(parsed.data).not.toHaveProperty('supplierName');
    expect(parsed.data).not.toHaveProperty('creatorName');
  });
});

/**
 * 列表筛选：日期区间改成「先选列再选范围」。
 *
 * 目标站订单列表的日期筛选带四个选项（出团/创建/回团/更新），旧契约只有
 * departureFrom/departureTo，复刻版无处安放另外三个。dateType 是白名单而不是
 * 列名透传：PostgREST 的列名在标识符位置，无法参数化绑定。
 */
describe('orderListQuerySchema list filters', () => {
  it('accepts the replica filter parameters', () => {
    const parsed = orderListQuerySchema.safeParse({
      dateType: 'created_at',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      supplierId: 'sup-1',
      creatorId: 'user-owner',
      customerSourceId: 'src-1',
      regionId: 'region-1',
      routeTypeId: 'type-1',
      reconciled: 'true',
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.dateType).toBe('created_at');
    expect(parsed.data.dateFrom).toBe('2026-11-01');
    expect(parsed.data.dateTo).toBe('2026-11-30');
    expect(parsed.data.supplierId).toBe('sup-1');
    expect(parsed.data.creatorId).toBe('user-owner');
    expect(parsed.data.customerSourceId).toBe('src-1');
    expect(parsed.data.regionId).toBe('region-1');
    expect(parsed.data.routeTypeId).toBe('type-1');
    expect(parsed.data.reconciled).toBe('true');
  });

  it('rejects a dateType outside the four supported date columns', () => {
    expect(orderListQuerySchema.safeParse({ dateType: 'foo' }).success).toBe(false);
  });

  it('rejects a reconciled value that is not the string true or false', () => {
    expect(orderListQuerySchema.safeParse({ reconciled: '1' }).success).toBe(false);
  });

  it('keeps dateType unset when only the legacy departure range is given', () => {
    const parsed = orderListQuerySchema.safeParse({
      departureFrom: '2026-11-01',
      departureTo: '2026-11-30',
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    // dateType 缺省由服务层按 departure_date 处理，契约层不替调用方填默认值：
    // 填了之后「用户到底选没选这个筛选」再也分不出来。
    expect(parsed.data.dateType).toBeUndefined();
  });

  it('keeps accepted-but-unmapped region and route type filters optional', () => {
    const parsed = orderListQuerySchema.safeParse({ page: 1, pageSize: 15 });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.regionId).toBeUndefined();
    expect(parsed.data.routeTypeId).toBeUndefined();
  });
});
