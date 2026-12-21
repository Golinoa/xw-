import { describe, expect, it } from 'vitest';
import { call, expectStatus } from './harness';

/**
 * 财务申请的第二张表：撤回、驳回、重提、撤销终审（审计计划 §3 阶段 3）。
 *
 * 这四条边此前只有单测（喂假 PostgREST）和 SQL 静态测试，没有一条跑在真库上。
 * 它们恰恰是最容易「看起来对、实际错」的部分，因为每一条都跨了三个可变状态：
 * 申请单自己的 status/current_step、明细行上的 confirmed_amount/pending_amount、
 * 以及由此算出的「可申请余额」。额度算错不会报错，只会让同一笔应收被提交两次。
 *
 * 因此每条断言都成对写：申请单的状态 + 订单财务汇总的数字。
 */

interface CustomerCreated {
  customer: { id: string };
}

interface OrderBody {
  order: { id: string; version: number; receivables: Array<{ id: string }> };
}

interface ApplicationEnvelope {
  application: {
    id: string;
    kind: string;
    status: string;
    currentStep: number;
    version: number;
    amount: number;
    method?: string;
    referenceNo?: string;
    remark?: string;
  };
}

interface FinanceSummary {
  finance: {
    applicableReceivable: number;
    confirmedReceivable: number;
    pendingReceivable: number;
  };
}

interface ErrorBody {
  code?: string;
}

const suffix = Date.now().toString(36);

describe('财务申请：撤回 / 驳回 / 重提 / 撤销终审走真库', () => {
  let orderId = '';
  let lineId = '';
  let applicationId = '';
  let applicationVersion = 0;

  async function finance(): Promise<FinanceSummary['finance']> {
    const response = await call<FinanceSummary>(`/api/orders/${orderId}/finance`, {
      actor: 'admin',
    });
    expectStatus(response, 200);
    return response.body.finance;
  }

  it('准备一张只有一条应收 5000 的进行中订单', async () => {
    const customer = await call<CustomerCreated>('/api/customers', {
      method: 'POST',
      actor: 'operator',
      body: { name: `申请状态机客户-${suffix}`, phone: '13800008802' },
    });
    expectStatus(customer, 201);

    // 单与申请必须同一个提交人：operator 的 data_scope 是 own，
    // 用 admin 建单后 operator 连这张单都读不到，建申请会以 404 失败。
    const order = await call<OrderBody>('/api/orders', {
      method: 'POST',
      actor: 'operator',
      body: {
        customerId: customer.body.customer.id,
        orderType: 'active',
        routeName: `申请状态机线路-${suffix}`,
        departureDate: '2027-08-01',
        returnDate: '2027-08-03',
        adultCount: 1,
        childCount: 0,
        receivables: [{ name: '团费', amount: 5000 }],
        payables: [],
      },
    });
    expectStatus(order, 201);
    orderId = order.body.order.id;
    lineId = order.body.order.receivables[0]!.id;
  });

  it('提交 2000 收款申请：在途占用，可申请余额 3000', async () => {
    const response = await call<ApplicationEnvelope>('/api/finance-applications', {
      method: 'POST',
      actor: 'operator',
      body: {
        kind: 'receipt',
        orderId,
        lineId,
        amount: 2000,
        method: 'bank',
        occurredOn: '2027-08-01',
        referenceNo: 'RC-WITHDRAW',
      },
    });

    expectStatus(response, 201);
    applicationId = response.body.application.id;
    applicationVersion = response.body.application.version;
    expect(response.body.application.status).toBe('pending');
    expect(response.body.application.currentStep).toBe(1);

    const summary = await finance();
    expect(summary.pendingReceivable).toBe(2000);
    expect(summary.confirmedReceivable).toBe(0);
    expect(summary.applicableReceivable).toBe(3000);
  });

  it('不是创建人撤回 → 403（撤回是创建人的动作，不是审批人的）', async () => {
    const response = await call<ErrorBody>(`/api/finance-applications/${applicationId}/withdraw`, {
      method: 'POST',
      actor: 'finance',
      body: { reason: '财务代撤', version: applicationVersion },
    });

    expectStatus(response, 403);
    expect(response.body.code).toBe('FORBIDDEN');
  });

  it('撤回缺原因 → 400（契约层就拦）', async () => {
    const response = await call<ErrorBody>(`/api/finance-applications/${applicationId}/withdraw`, {
      method: 'POST',
      actor: 'operator',
      body: { reason: '', version: applicationVersion },
    });

    expectStatus(response, 400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
  });

  it('创建人撤回 → withdrawn，额度退回可申请余额', async () => {
    const response = await call<ApplicationEnvelope>(
      `/api/finance-applications/${applicationId}/withdraw`,
      {
        method: 'POST',
        actor: 'operator',
        body: { reason: '金额填错了，重新提交', version: applicationVersion },
      },
    );

    expectStatus(response, 200);
    expect(response.body.application.status).toBe('withdrawn');
    applicationVersion = response.body.application.version;

    const summary = await finance();
    expect(summary.pendingReceivable).toBe(0);
    expect(summary.applicableReceivable).toBe(5000);
  });

  it('对已撤回的申请重提 → 409（重提只服务被驳回的那条回头路）', async () => {
    const response = await call<ErrorBody>(`/api/finance-applications/${applicationId}/resubmit`, {
      method: 'POST',
      actor: 'operator',
      body: { version: applicationVersion },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('FINANCE_APPLICATION_STATE_CONFLICT');
  });

  it('驳回缺意见 → 400；带意见驳回 → rejected 且额度归还', async () => {
    const created = await call<ApplicationEnvelope>('/api/finance-applications', {
      method: 'POST',
      actor: 'operator',
      body: {
        kind: 'receipt',
        orderId,
        lineId,
        amount: 2000,
        method: 'bank',
        occurredOn: '2027-08-02',
        referenceNo: 'RC-REJECT',
      },
    });
    expectStatus(created, 201);
    applicationId = created.body.application.id;
    applicationVersion = created.body.application.version;

    const noOpinion = await call<ErrorBody>(`/api/finance-applications/${applicationId}`, {
      method: 'PATCH',
      actor: 'finance',
      body: { action: 'reject', version: applicationVersion },
    });
    expectStatus(noOpinion, 400);
    expect(noOpinion.body.code).toBe('VALIDATION_ERROR');

    const rejected = await call<ApplicationEnvelope>(`/api/finance-applications/${applicationId}`, {
      method: 'PATCH',
      actor: 'finance',
      body: { action: 'reject', opinion: '流水号与回单不符', version: applicationVersion },
    });
    expectStatus(rejected, 200);
    expect(rejected.body.application.status).toBe('rejected');
    applicationVersion = rejected.body.application.version;

    const summary = await finance();
    expect(summary.pendingReceivable).toBe(0);
    expect(summary.applicableReceivable).toBe(5000);
  });

  it('重提被驳回的申请：改款项资料、额度重新挂回在途', async () => {
    const response = await call<ApplicationEnvelope>(
      `/api/finance-applications/${applicationId}/resubmit`,
      {
        method: 'POST',
        actor: 'operator',
        body: {
          version: applicationVersion,
          referenceNo: 'RC-RESUBMIT',
          remark: '已补齐银行流水号',
        },
      },
    );

    expectStatus(response, 200);
    const application = response.body.application;
    expect(application.status).toBe('pending');
    expect(application.currentStep).toBe(1);
    expect(application.referenceNo).toBe('RC-RESUBMIT');
    expect(application.remark).toBe('已补齐银行流水号');
    // 金额与明细行不允许在重提时被改：那是另一笔钱，应该重新创建。
    expect(application.amount).toBe(2000);
    applicationVersion = application.version;

    const summary = await finance();
    expect(summary.pendingReceivable).toBe(2000);
    expect(summary.confirmedReceivable).toBe(0);
    expect(summary.applicableReceivable).toBe(3000);
  });

  it('两级审批通过 → approved，在途转已收', async () => {
    const first = await call<ApplicationEnvelope>(`/api/finance-applications/${applicationId}`, {
      method: 'PATCH',
      actor: 'finance',
      body: { action: 'approve', version: applicationVersion },
    });
    expectStatus(first, 200);
    expect(first.body.application.currentStep).toBe(2);

    const final = await call<ApplicationEnvelope>(`/api/finance-applications/${applicationId}`, {
      method: 'PATCH',
      actor: 'admin',
      body: { action: 'approve', version: first.body.application.version },
    });
    expectStatus(final, 200);
    expect(final.body.application.status).toBe('approved');
    applicationVersion = final.body.application.version;

    const summary = await finance();
    expect(summary.confirmedReceivable).toBe(2000);
    expect(summary.pendingReceivable).toBe(0);
  });

  it('撤销终审：缺原因 400、非管理员 403，管理员撤销后已收退回在途', async () => {
    const noReason = await call<ErrorBody>(`/api/finance-applications/${applicationId}/undo`, {
      method: 'POST',
      actor: 'admin',
      body: { reason: '', version: applicationVersion },
    });
    expectStatus(noReason, 400);
    expect(noReason.body.code).toBe('VALIDATION_ERROR');

    const notAdmin = await call<ErrorBody>(`/api/finance-applications/${applicationId}/undo`, {
      method: 'POST',
      actor: 'finance',
      body: { reason: '财务想撤终审', version: applicationVersion },
    });
    // 撤销终审要 finance.approve + settings.manage；财务有前者没有后者，被 SQLSTATE 42501 挡住。
    expectStatus(notAdmin, 403);
    expect(notAdmin.body.code).toBe('FORBIDDEN');

    const undone = await call<ApplicationEnvelope>(
      `/api/finance-applications/${applicationId}/undo`,
      {
        method: 'POST',
        actor: 'admin',
        body: { reason: '金额记错了，退回重审', version: applicationVersion },
      },
    );
    expectStatus(undone, 200);
    expect(undone.body.application.status).toBe('pending');
    expect(undone.body.application.currentStep).toBe(2);
    applicationVersion = undone.body.application.version;

    // 撤回终审不等于放弃收款：金额退回在途，继续占额度。
    const summary = await finance();
    expect(summary.confirmedReceivable).toBe(0);
    expect(summary.pendingReceivable).toBe(2000);
    expect(summary.applicableReceivable).toBe(3000);
  });

  it('撤销后已是待审状态，再撤销一次 → 409（只有 approved 能撤）', async () => {
    const response = await call<ErrorBody>(`/api/finance-applications/${applicationId}/undo`, {
      method: 'POST',
      actor: 'admin',
      body: { reason: '再撤一次', version: applicationVersion },
    });

    expectStatus(response, 409);
    expect(response.body.code).toBe('FINANCE_APPLICATION_STATE_CONFLICT');
  });
});
