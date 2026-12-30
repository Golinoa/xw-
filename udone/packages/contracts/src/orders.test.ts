import { describe, expect, it } from 'vitest';
import {
  createOrderRequestSchema,
  orderDetailSchema,
  orderExportRowSchema,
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

  it('accepts empty payables (基础应付选填) and requires a supplier on any submitted payable line', () => {
    // 基础应付成本是计调稍后补充的选填内容：销售不传、计调未填完的行由前端忽略，
    // 因此空的 payables 数组必须合法。
    const emptyPayables = createOrderRequestSchema.safeParse({
      ...base,
      receivables: [{ name: '团费', amount: 10000 }],
      payables: [],
    });
    expect(emptyPayables.success).toBe(true);

    // 但一旦提交了应付行，服务端契约仍要求非空 supplierId（结算/月结筛选依赖它）。
    const missingSupplier = createOrderRequestSchema.safeParse({
      ...base,
      payables: [{ name: '地接', amount: 4800, supplierId: '' }],
    });
    expect(missingSupplier.success).toBe(false);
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

  it('allows the list projection to omit payableTotal, unpaidAmount and profit', () => {
    const listProjection: Partial<typeof listItem> = { ...listItem };
    delete listProjection.payableTotal;
    delete listProjection.unpaidAmount;
    delete listProjection.profit;
    const parsed = orderListItemSchema.safeParse(listProjection);

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).not.toHaveProperty('payableTotal');
    expect(parsed.data).not.toHaveProperty('unpaidAmount');
    expect(parsed.data).not.toHaveProperty('profit');
  });

  it('detail responses still require full financial fields', () => {
    const listProjection: Partial<typeof listItem> = { ...listItem };
    delete listProjection.payableTotal;
    delete listProjection.unpaidAmount;
    delete listProjection.profit;
    const parsed = orderDetailSchema.safeParse({
      ...listProjection,
      receivables: [],
      payables: [],
      version: 1,
    });

    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.map((issue) => issue.path.join('.'))).toEqual(
      expect.arrayContaining(['payableTotal', 'unpaidAmount', 'profit']),
    );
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

/**
 * 导出列序快照。
 *
 * 为什么需要它：导出是唯一的「离开系统」的产物，客户拿它去和供应商、税务对账。
 * 列序一旦错位（少一列、多一列、换位置），后面所有列全部平移，而 `respond()`
 * 的出站校验**发现不了**——它只校验字段的类型与多余字段，`optional` 字段缺失是合法的。
 * 库里曾长期只有「逐字段断言值」的测试（`routes.test.ts` 的 31-column 用例），
 * 那种用例在列序被调换时依然全绿。
 *
 * 所以这里锁死 **键序本身**。改这个数组就是在改对外契约，必须是有意识的决定，
 * 而不是某次重构顺手挪了一行。
 */
describe('orderExportRowSchema column order', () => {
  /**
   * 目标站导出 31 列的顺序（证据：Docs/replica/evidence/target-probe-2026-12-07.md）。
   *
   * 只列契约里真实承载的字段；目标站有而我们不存的内部字段不在此列，
   * 这是既有裁定（见 orderExportRowSchema 头注释）。
   */
  const EXPECTED_COLUMN_ORDER = [
    'orderNumber',
    'status',
    'tourCode',
    'customerName',
    'contactMasked',
    'customerEmail',
    'idNumberMasked',
    'customerSource',
    'routeName',
    'routeType',
    'departureCity',
    'days',
    'departureDate',
    'adultCount',
    'childCount',
    'personCount',
    'productDetails',
    'receivableTotal',
    'confirmedIn',
    'uncollectedAmount',
    'supplierPayable',
    'supplierPaid',
    'supplierUnpaid',
    'receiptCount',
    'paymentCount',
    'payableTotal',
    'profit',
    'creatorName',
    'createdAt',
    'updatedAt',
    'remark',
  ] as const;

  it('keeps the 31 export columns in their contractual order', () => {
    // z.object 的 shape 键序＝实际序列化顺序（JS 对象字符串键保序），
    // 所以这一条断言等价于「CSV 表头顺序」。
    expect(Object.keys(orderExportRowSchema.shape)).toEqual([...EXPECTED_COLUMN_ORDER]);
  });

  it('keeps tourCode at column 3 — the slot the customer reconciles on', () => {
    const keys = Object.keys(orderExportRowSchema.shape);
    // 单独再锁一次：团号是客户文档点名要改规则的字段（2026-12-18 修改建议 C-01），
    // 任何调整它的位置的改动都必须显式改这里，而不是悄悄挪走。
    expect(keys[2]).toBe('tourCode');
  });

  it('does not renumber columns when optional fields are absent', () => {
    const parsed = orderExportRowSchema.safeParse({
      orderNumber: 'SO-20261218-000001',
      status: 'active',
      customerName: '张三',
      adultCount: 2,
      childCount: 0,
      personCount: 2,
      receivableTotal: 7500,
      confirmedIn: 0,
      uncollectedAmount: 7500,
      supplierPayable: 0,
      supplierPaid: 0,
      supplierUnpaid: 0,
      receiptCount: 0,
      paymentCount: 0,
      payableTotal: 4800,
      profit: 2700,
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    });

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    // 全部可选项缺席时，实际对象只有 18 个键——前端若按固定 31 列取值就会错位，
    // 这正是本组件存在的理由：列序由契约固定，前端按契约拼而不是按数组下标猜。
    expect(Object.keys(parsed.data).length).toBeLessThan(EXPECTED_COLUMN_ORDER.length);
  });
});
