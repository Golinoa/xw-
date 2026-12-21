import { describe, expect, it } from 'vitest';
import { call, expectStatus } from './harness';

/**
 * 订单状态机在真库上的闭合验证（审计计划 §3 阶段 3 第一张表）。
 *
 * 此前的状态机断言只存在于两层：pgTAP 直接调 `transition_order_status`，和
 * 路由单测喂假服务层。缺的正是中间那一层——「HTTP 动作名 → 服务层传参 →
 * PostgREST → 事务函数 → 回包状态」这条链上任何一环错位（动作名拼错、版本号
 * 传成订单 id、行程门槛放错位置）都不会被前两层发现。
 *
 * 覆盖的是 `transition_order_status` 里那张 CASE 表的每一条边：
 * 合法边（confirm/revert/lock/unlock/cancel/restore）与非法边（同动作在错状态上）
 * 各一次，加上版本冲突、原因必填、行程门槛、锁定/取消后的编辑禁令、
 * 以及「有已确认收款的明细行不许被删」这道与财务域共用的守卫。
 *
 * 状态机没有「直接改 status」的入口——所有迁移只能走具名动作，所以这里每一条
 * 断言都在证明「这条路走得通 / 那条路走不通」，而不是「字段被写成了什么」。
 */

interface CustomerCreated {
  customer: { id: string };
}

interface SupplierCreated {
  supplier: { id: string };
}

interface OrderBody {
  order: {
    id: string;
    status: string;
    previousStatus?: string;
    version: number;
    receivables: Array<{ id: string; amount: number }>;
    payables: Array<{ id: string; amount: number }>;
  };
}

interface AttachmentCreated {
  attachmentId: string;
  uploadUrl: string;
}

interface ErrorBody {
  code?: string;
  details?: { reason?: string };
}

const suffix = Date.now().toString(36);

const TRANSITION_SUFFIX = '/transition';

function transition(
  orderId: string,
  body: { action: string; version: number; reason?: string },
  actor: 'admin' | 'finance' | 'operator' = 'admin',
) {
  return call<OrderBody>(`/api/orders/${orderId}${TRANSITION_SUFFIX}`, {
    method: 'POST',
    actor,
    body,
  });
}

/**
 * 把一张单变成「行程齐备」：一行逐日行程 + 一张已 stored 的行程附件。
 *
 * `order_itinerary_ready` 要求两样都在，只写文字或只传图片都会被拦，
 * 所以这两个动作必须一起做——这也正是用户实际要走的两步。
 */
async function prepareItinerary(orderId: string): Promise<void> {
  const days = await call(`/api/orders/${orderId}/itinerary`, {
    method: 'PUT',
    body: { days: [{ description: '第一天：接站、入住', travelDate: '2027-06-01' }] },
  });
  expectStatus(days, 200);

  const bytes = `行程单-${suffix}`;
  const created = await call<AttachmentCreated>('/api/attachments', {
    method: 'POST',
    body: {
      entityType: 'order_itinerary',
      entityId: orderId,
      fileName: '行程单.txt',
      contentType: 'image/png',
      byteSize: Buffer.byteLength(bytes),
    },
  });
  expectStatus(created, 201);

  const uploaded = await fetch(created.body.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'image/png' },
    body: bytes,
  });
  expect(uploaded.status).toBe(200);

  const complete = await call(`/api/attachments/${created.body.attachmentId}/complete`, {
    method: 'POST',
    body: { attachmentId: created.body.attachmentId },
  });
  expectStatus(complete, 200);
}

describe('订单状态机：合法边、非法边与守卫', () => {
  let customerId = '';
  let supplierId = '';

  /** 预订单分支：booking → active → booking → active → completed → active → cancelled → active。 */
  let bookingOrderId = '';
  let bookingVersion = 0;

  /** 收款分支：有已确认收款的明细行不能删、不能降额。 */
  let paidOrderId = '';
  let paidVersion = 0;
  let paidLineId = '';
  let otherLineId = '';

  it('准备客户与供应商', async () => {
    const customer = await call<CustomerCreated>('/api/customers', {
      method: 'POST',
      body: { name: `状态机客户-${suffix}`, phone: '13800008801' },
    });
    expectStatus(customer, 201);
    customerId = customer.body.customer.id;

    const supplier = await call<SupplierCreated>('/api/suppliers', {
      method: 'POST',
      body: { name: `状态机供应商-${suffix}`, type: 'other' },
    });
    expectStatus(supplier, 201);
    supplierId = supplier.body.supplier.id;
  });

  it('建预订单：orderType=booking 落到 status=booking、version=1', async () => {
    const response = await call<OrderBody>('/api/orders', {
      method: 'POST',
      body: {
        customerId,
        orderType: 'booking',
        routeName: `状态机线路-${suffix}`,
        departureDate: '2027-06-01',
        returnDate: '2027-06-05',
        adultCount: 2,
        childCount: 0,
        receivables: [{ name: '团费', amount: 6000 }],
        payables: [{ name: '地接', amount: 4000, supplierId }],
      },
    });

    expectStatus(response, 201);
    bookingOrderId = response.body.order.id;
    bookingVersion = response.body.order.version;
    expect(response.body.order.status).toBe('booking');
    expect(bookingVersion).toBe(1);
  });

  it('confirm 缺行程 → 409 ITINERARY_REQUIRED（门槛在 confirm/lock 之前）', async () => {
    const response = await call<ErrorBody>(`/api/orders/${bookingOrderId}${TRANSITION_SUFFIX}`, {
      method: 'POST',
      body: { action: 'confirm', version: bookingVersion },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.details?.reason).toBe('ITINERARY_REQUIRED');
  });

  it('行程齐备后，错状态上的四个动作一律 409 ORDER_STATE_CONFLICT', async () => {
    await prepareItinerary(bookingOrderId);

    for (const action of ['revert', 'lock', 'unlock', 'restore']) {
      const response = await call<ErrorBody>(`/api/orders/${bookingOrderId}${TRANSITION_SUFFIX}`, {
        method: 'POST',
        body: { action, version: bookingVersion, reason: '非法边探针' },
      });

      expectStatus(response, 409);
      expect(response.body.code).toBe('ORDER_STATE_CONFLICT');
    }
  });

  it('旧版本号迁移 → 409 CONFLICT（两个人同时点只有一个能成）', async () => {
    const response = await call<ErrorBody>(`/api/orders/${bookingOrderId}${TRANSITION_SUFFIX}`, {
      method: 'POST',
      body: { action: 'cancel', version: bookingVersion + 99, reason: '版本冲突探针' },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('CONFLICT');
  });

  it('lock/unlock/cancel 缺原因 → 400（契约层就拦，不落到库里）', async () => {
    for (const action of ['lock', 'unlock', 'cancel']) {
      const response = await call<ErrorBody>(`/api/orders/${bookingOrderId}${TRANSITION_SUFFIX}`, {
        method: 'POST',
        body: { action, version: bookingVersion },
      });

      expectStatus(response, 400);
      expect(response.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('未登记的动作名 → 400（状态机不接受「直接改 status」的旁路）', async () => {
    const response = await call<ErrorBody>(`/api/orders/${bookingOrderId}${TRANSITION_SUFFIX}`, {
      method: 'POST',
      body: { action: 'approve', version: bookingVersion },
    });

    expectStatus(response, 400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('confirm：booking → active', async () => {
    const response = await transition(bookingOrderId, {
      action: 'confirm',
      version: bookingVersion,
    });

    expectStatus(response, 200);
    expect(response.body.order.status).toBe('active');
    bookingVersion = response.body.order.version;
  });

  it('active 上再 confirm → 409 ORDER_STATE_CONFLICT', async () => {
    const response = await transition(bookingOrderId, {
      action: 'confirm',
      version: bookingVersion,
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('ORDER_STATE_CONFLICT');
  });

  it('revert：active → booking，再 revert → 409', async () => {
    const reverted = await transition(bookingOrderId, {
      action: 'revert',
      version: bookingVersion,
    });
    expectStatus(reverted, 200);
    expect(reverted.body.order.status).toBe('booking');
    bookingVersion = reverted.body.order.version;

    const again = await transition(bookingOrderId, { action: 'revert', version: bookingVersion });
    expectStatus(again, 409);
    expect(again.body.code).toBe('ORDER_STATE_CONFLICT');
  });

  it('lock：active → completed，并记下锁团原因', async () => {
    const confirmed = await transition(bookingOrderId, {
      action: 'confirm',
      version: bookingVersion,
    });
    expectStatus(confirmed, 200);
    bookingVersion = confirmed.body.order.version;

    const locked = await transition(bookingOrderId, {
      action: 'lock',
      version: bookingVersion,
      reason: '团已出完，锁团结算',
    });
    expectStatus(locked, 200);
    expect(locked.body.order.status).toBe('completed');
    bookingVersion = locked.body.order.version;
  });

  it('completed 状态下 PATCH 编辑被拒 → 409 ORDER_STATE_CONFLICT（先解锁再改）', async () => {
    const response = await call<ErrorBody>(`/api/orders/${bookingOrderId}`, {
      method: 'PATCH',
      body: {
        customerId,
        orderType: 'booking',
        routeName: '锁团后试图改名',
        departureDate: '2027-06-01',
        returnDate: '2027-06-05',
        adultCount: 2,
        childCount: 0,
        receivables: [{ name: '团费', amount: 6000 }],
        payables: [{ name: '地接', amount: 4000, supplierId }],
        version: bookingVersion,
      },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('ORDER_STATE_CONFLICT');
  });

  it('unlock：completed → active，再 unlock → 409', async () => {
    const unlocked = await transition(bookingOrderId, {
      action: 'unlock',
      version: bookingVersion,
      reason: '金额要改，先解锁',
    });
    expectStatus(unlocked, 200);
    expect(unlocked.body.order.status).toBe('active');
    bookingVersion = unlocked.body.order.version;

    const again = await transition(bookingOrderId, {
      action: 'unlock',
      version: bookingVersion,
      reason: '再解一次',
    });
    expectStatus(again, 409);
    expect(again.body.code).toBe('ORDER_STATE_CONFLICT');
  });

  it('cancel 记下原状态，restore 回到 cancel 之前的状态', async () => {
    const cancelled = await transition(bookingOrderId, {
      action: 'cancel',
      version: bookingVersion,
      reason: '客人退团',
    });
    expectStatus(cancelled, 200);
    expect(cancelled.body.order.status).toBe('cancelled');
    expect(cancelled.body.order.previousStatus).toBe('active');
    bookingVersion = cancelled.body.order.version;

    const cancelAgain = await transition(bookingOrderId, {
      action: 'cancel',
      version: bookingVersion,
      reason: '重复取消',
    });
    expectStatus(cancelAgain, 409);
    expect(cancelAgain.body.code).toBe('ORDER_STATE_CONFLICT');

    const restored = await transition(bookingOrderId, {
      action: 'restore',
      version: bookingVersion,
    });
    expectStatus(restored, 200);
    expect(restored.body.order.status).toBe('active');
    expect(restored.body.order.previousStatus).toBe('active');
    bookingVersion = restored.body.order.version;

    const restoreAgain = await transition(bookingOrderId, {
      action: 'restore',
      version: bookingVersion,
    });
    expectStatus(restoreAgain, 409);
    expect(restoreAgain.body.code).toBe('ORDER_STATE_CONFLICT');
  });

  it('财务角色没有 order.write：迁移被 403 挡住（不是 409 也不是 500）', async () => {
    const response = await transition(
      bookingOrderId,
      { action: 'cancel', version: bookingVersion, reason: '越权探针' },
      'finance',
    );

    expectStatus(response, 403);
    expect(response.body.code).toBe('FORBIDDEN');
  });

  it('建一张两张应收的进行中订单，并让一笔收款走完两级审批', async () => {
    // 客户也由 operator 建：建单会用提交人的令牌复核客户归属，
    // operator 的 own 作用域看不到 admin 建的客户，否则这里会 400「不属于本组织」。
    const ownedCustomer = await call<CustomerCreated>('/api/customers', {
      method: 'POST',
      actor: 'operator',
      body: { name: `收款守卫客户-${suffix}`, phone: '13800008803' },
    });
    expectStatus(ownedCustomer, 201);

    const created = await call<OrderBody>('/api/orders', {
      method: 'POST',
      // 用 operator 建单：申请由 operator 提交，operator 的 data_scope 是 own，
      // 换 admin 建单会让同一个 operator 看不到这张单（也就在建申请时被 404 挡住）。
      actor: 'operator',
      body: {
        customerId: ownedCustomer.body.customer.id,
        orderType: 'active',
        routeName: `收款守卫线路-${suffix}`,
        departureDate: '2027-07-01',
        returnDate: '2027-07-03',
        adultCount: 1,
        childCount: 0,
        receivables: [
          { name: '团费', amount: 3000 },
          { name: '门票', amount: 1000 },
        ],
        payables: [],
      },
    });
    expectStatus(created, 201);
    paidOrderId = created.body.order.id;
    paidVersion = created.body.order.version;
    paidLineId = created.body.order.receivables[0]!.id;
    otherLineId = created.body.order.receivables[1]!.id;

    const applied = await call<{ application: { id: string; version: number } }>(
      '/api/finance-applications',
      {
        method: 'POST',
        actor: 'operator',
        body: {
          kind: 'receipt',
          orderId: paidOrderId,
          lineId: paidLineId,
          amount: 3000,
          method: 'bank',
          occurredOn: '2027-07-01',
        },
      },
    );
    expectStatus(applied, 201);

    // 两级审批：财务过第一级只推进级次，管理员终审才把钱落到明细行。
    const first = await call<{ application: { id: string; version: number } }>(
      `/api/finance-applications/${applied.body.application.id}`,
      {
        method: 'PATCH',
        actor: 'finance',
        body: { action: 'approve', version: applied.body.application.version },
      },
    );
    expectStatus(first, 200);

    const final = await call<{ application: { version: number } }>(
      `/api/finance-applications/${applied.body.application.id}`,
      {
        method: 'PATCH',
        actor: 'admin',
        body: { action: 'approve', version: first.body.application.version },
      },
    );
    expectStatus(final, 200);
  });

  it('把有已确认收款的明细行降到收款金额以下 → 409 ORDER_LINE_AMOUNT_CONFLICT', async () => {
    const response = await call<ErrorBody>(`/api/orders/${paidOrderId}`, {
      method: 'PATCH',
      body: {
        customerId,
        orderType: 'active',
        routeName: `收款守卫线路-${suffix}`,
        departureDate: '2027-07-01',
        returnDate: '2027-07-03',
        adultCount: 1,
        childCount: 0,
        receivables: [
          { id: paidLineId, name: '团费', amount: 1000 },
          { id: otherLineId, name: '门票', amount: 1000 },
        ],
        payables: [],
        version: paidVersion,
      },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('ORDER_LINE_AMOUNT_CONFLICT');
  });

  it('删掉有已确认收款的明细行 → 409 ORDER_LINE_HAS_PAYMENTS', async () => {
    const response = await call<ErrorBody>(`/api/orders/${paidOrderId}`, {
      method: 'PATCH',
      body: {
        customerId,
        orderType: 'active',
        routeName: `收款守卫线路-${suffix}`,
        departureDate: '2027-07-01',
        returnDate: '2027-07-03',
        adultCount: 1,
        childCount: 0,
        receivables: [{ id: otherLineId, name: '门票', amount: 1000 }],
        payables: [],
        version: paidVersion,
      },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('ORDER_LINE_HAS_PAYMENTS');
  });
});
