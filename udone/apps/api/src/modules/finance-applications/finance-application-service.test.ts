import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  createSupabaseFinanceApplicationRepository,
  FinanceApplicationForbiddenError,
} from './finance-application-service';

/**
 * 这一层测的是**发出去的查询串**，不是返回值本身。
 *
 * 供应商筛选与供应商名都不在申请表上：一个是先查 order_payables 再按 payable_id 收窄，
 * 一个是先查 payables 拿 supplier_id、再查 suppliers 拿名字。这类「两跳筛选」最容易出的
 * 错不是抛异常，而是默默退化成「没有筛选条件」把整张表放出来，或者把付款申请的
 * 供应商名错写成 null——两种都不会报错，只会让财务看到的数字对不上。
 */

const environment = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
} as unknown as ApiEnvironment['Bindings'];

type RestRoute = {
  /** 用包含匹配定位到具体的一次请求，避免依赖调用顺序。 */
  match: string;
  rows: unknown;
  total?: number;
};

function applicationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'app-1',
    kind: 'payment',
    status: 'pending',
    current_step: 1,
    order_id: 'order-1',
    receivable_id: null,
    payable_id: 'pay-1',
    line_name: '地接费',
    amount: 3000,
    method: 'bank',
    occurred_on: '2026-10-29',
    reference_no: null,
    voucher_url: null,
    remark: null,
    created_by: 'user-a',
    created_at: '2026-10-29T00:00:00Z',
    updated_at: '2026-10-29T00:00:00Z',
    version: 1,
    ...overrides,
  };
}

function stubRest(routes: RestRoute[]): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      const hit = routes.find((route) => url.includes(route.match));
      if (!hit) throw new Error(`unexpected request: ${url}`);
      const rows = Array.isArray(hit.rows) ? hit.rows : [hit.rows];
      const total = hit.total ?? rows.length;
      return new Response(JSON.stringify(hit.rows), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': `0-${Math.max(rows.length - 1, 0)}/${total}`,
        },
      });
    }),
  );
  return urls;
}

function listQuery(urls: string[]): string {
  const url = urls.find((candidate) => candidate.includes('/rest/v1/finance_applications?'));
  expect(url, 'the list query must be sent').toBeDefined();
  return url as string;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('list finance applications by supplier', () => {
  it('narrows the list to the payables that belong to the supplier', async () => {
    const urls = stubRest([
      {
        match: 'order_payables?',
        rows: [{ id: 'pay-1' }, { id: 'pay-2' }],
      },
      { match: 'orders?', rows: [] },
      { match: 'finance_applications?', rows: [applicationRow()], total: 1 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      supplierId: 'a1b2c3d4-0000-4000-8000-000000000001',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    const payableFilter = urls.find((url) => url.includes('order_payables?'));
    expect(payableFilter).toBeDefined();
    expect(payableFilter).toContain('organization_id=eq.org-alpha');
    expect(payableFilter).toContain('supplier_id=eq.a1b2c3d4-0000-4000-8000-000000000001');
    expect(payableFilter).toContain('select=id');

    // 收窄条件必须落到 payable_id 上：供应商来自应付明细，不是订单本身。
    expect(decodeURIComponent(listQuery(urls))).toContain('payable_id=in.(pay-1,pay-2)');
  });

  it('returns nothing instead of everything when the supplier has no payable line', async () => {
    const urls = stubRest([
      { match: 'order_payables?', rows: [] },
      { match: 'finance_applications?', rows: [], total: 0 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const page = await repository.list({
      organizationId: 'org-alpha',
      supplierId: 'a1b2c3d4-0000-4000-8000-000000000001',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    const url = listQuery(urls);
    expect(url).toContain('id=eq.00000000-0000-0000-0000-000000000000');
    expect(url).not.toContain('payable_id=');
    expect(page).toEqual({ total: 0, items: [] });
  });
});

describe('decorate finance applications with the supplier and order status', () => {
  it('writes the supplier name on payments and null on receipts', async () => {
    stubRest([
      {
        match: 'finance_applications?',
        rows: [
          applicationRow(),
          applicationRow({
            id: 'app-2',
            kind: 'receipt',
            receivable_id: 'rec-1',
            payable_id: null,
            line_name: '团费',
          }),
        ],
        total: 2,
      },
      {
        match: 'orders?',
        rows: [
          {
            id: 'order-1',
            order_number: 'SO-20261029-000009',
            customer_id: 'cus-1',
            status: 'confirmed',
          },
        ],
      },
      { match: 'customers?', rows: [{ id: 'cus-1', name: '张三' }] },
      {
        match: 'order_payables?',
        rows: [{ id: 'pay-1', name: '地接费', supplier_id: 'sup-1' }],
      },
      { match: 'order_receivables?', rows: [{ id: 'rec-1', name: '团费' }] },
      { match: 'suppliers?', rows: [{ id: 'sup-1', name: '云南地接社' }] },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const page = await repository.list({
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    expect(page.items[0]).toMatchObject({
      id: 'app-1',
      supplierName: '云南地接社',
      orderStatus: 'confirmed',
    });
    expect(page.items[1]).toMatchObject({
      id: 'app-2',
      supplierName: null,
      orderStatus: 'confirmed',
    });
  });

  it('asks for supplier_id on the payable line and reads suppliers inside the organisation', async () => {
    const urls = stubRest([
      { match: 'finance_applications?', rows: [applicationRow()], total: 1 },
      {
        match: 'orders?',
        rows: [
          {
            id: 'order-1',
            order_number: 'SO-20261029-000009',
            customer_id: 'cus-1',
            status: 'confirmed',
          },
        ],
      },
      { match: 'customers?', rows: [{ id: 'cus-1', name: '张三' }] },
      {
        match: 'order_payables?',
        rows: [{ id: 'pay-1', name: '地接费', supplier_id: 'sup-1' }],
      },
      { match: 'suppliers?', rows: [{ id: 'sup-1', name: '云南地接社' }] },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    const payableLine = urls.find((url) => url.includes('order_payables?'));
    expect(payableLine).toContain('select=id,name,supplier_id');

    const supplierLookup = urls.find((url) => url.includes('suppliers?'));
    expect(supplierLookup).toContain('organization_id=eq.org-alpha');
    expect(supplierLookup).toContain('id=in.(sup-1)');
    expect(supplierLookup).toContain('select=id,name');
  });

  it('hides trashed applications from the list unless the caller asks for the bin', async () => {
    const urls = stubRest([
      { match: 'orders?', rows: [] },
      { match: 'finance_applications?', rows: [] },
    ]);
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    await repository.list({
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });
    expect(listQuery(urls)).toContain('deleted_at=is.null');
  });

  it('reads the recycle bin when trashed is set', async () => {
    const urls = stubRest([
      { match: 'orders?', rows: [] },
      { match: 'finance_applications?', rows: [] },
    ]);
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    await repository.list({
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
      trashed: true,
    });

    const query = listQuery(urls);
    expect(query).toContain('deleted_at=not.is.null');
    expect(query).not.toContain('deleted_at=is.null');
  });
});

describe('batch trash actions', () => {
  function stubRpc(affected: number, status = 200) {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: string }) => {
        calls.push({
          url: String(input),
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
        });
        return new Response(JSON.stringify(affected), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    return calls;
  }

  it('sends the action and the ids to the batch function', async () => {
    const calls = stubRpc(3);
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    const affected = await repository.batch('org-alpha', 'delete', ['app-1', 'app-2']);

    expect(affected).toBe(3);
    expect(calls[0]?.url).toContain('rpc/batch_finance_applications');
    expect(calls[0]?.body).toEqual({
      requested_action: 'delete',
      requested_ids: ['app-1', 'app-2'],
    });
  });

  it('turns the database permission rejection into a forbidden error', async () => {
    stubRpc(0, 403);
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    await expect(repository.batch('org-alpha', 'purge', ['app-1'])).rejects.toBeInstanceOf(
      FinanceApplicationForbiddenError,
    );
  });
});

describe('refund a receipt through the database function', () => {
  it('sends the receipt id and the money fields to create_finance_refund', async () => {
    // 退款的写库只有一条路：调库函数。函数内部才锁原收款算余量，
    // 这里能验证的是「键名与数值一个都不能错位」——错位不会报错，只会写进别人的单子。
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: string }) => {
        const url = String(input);
        calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
        return new Response(
          JSON.stringify([{ result_application_id: null, error_code: 'AMOUNT_EXCEEDS_AVAILABLE' }]),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' },
          },
        );
      }),
    );
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    const result = await repository.createRefund('org-alpha', {
      receiptApplicationId: 'app-1',
      amount: 1200,
      method: 'bank',
      occurredOn: '2026-12-16',
      remark: '退差价',
    });

    expect(result).toEqual({ ok: false, errorCode: 'AMOUNT_EXCEEDS_AVAILABLE' });
    const rpcCall = calls.find((call) => call.url.includes('rpc/create_finance_refund'));
    expect(rpcCall, 'the refund must go through the database function').toBeDefined();
    expect(rpcCall?.body).toEqual({
      requested_receipt_application_id: 'app-1',
      requested_amount: 1200,
      requested_method: 'bank',
      requested_occurred_on: '2026-12-16',
      requested_remark: '退差价',
      requested_voucher_url: null,
    });
  });

  it('passes the database error codes through instead of collapsing them into not found', async () => {
    for (const code of ['RECEIPT_NOT_FOUND', 'REFUND_STATE_CONFLICT', 'DATE_INVALID']) {
      vi.unstubAllGlobals();
      stubRest([
        {
          match: 'rpc/create_finance_refund',
          rows: [{ result_application_id: null, error_code: code }],
        },
      ]);
      const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

      const result = await repository.createRefund('org-alpha', {
        receiptApplicationId: 'app-1',
        amount: 10,
        method: 'cash',
        occurredOn: '2026-12-16',
      });

      expect(result).toEqual({ ok: false, errorCode: code });
    }
  });

  it('reads the stored refund back so the caller gets refundOf', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        const rows = url.includes('rpc/create_finance_refund')
          ? [{ result_application_id: 'app-refund', error_code: null }]
          : url.includes('finance_applications?')
            ? [
                applicationRow({
                  id: 'app-refund',
                  kind: 'refund',
                  refund_of: 'app-1',
                  receivable_id: null,
                  payable_id: null,
                  amount: 1200,
                  occurred_on: '2026-12-16',
                  status: 'pending',
                }),
              ]
            : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}`,
          },
        });
      }),
    );
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    const result = await repository.createRefund('org-alpha', {
      receiptApplicationId: 'app-1',
      amount: 1200,
      method: 'bank',
      occurredOn: '2026-12-16',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.application.kind).toBe('refund');
      expect(result.application.refundOf).toBe('app-1');
      expect(result.application.status).toBe('pending');
    }
  });

  /**
   * 退款自己不挂明细行（库上两列都是 NULL）。回读时若不顺着 refund_of 回到原收款，
   * lineId 就是空串——契约要求至少一个字符，于是「退款创建成功、接口却 500」。
   * 线上真出过这条：钱退出来了，页面报「服务暂时不可用」。
   */
  it('reads the refund line back from the receipt it reverses', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        urls.push(url);
        const rows = url.includes('rpc/create_finance_refund')
          ? [{ result_application_id: 'app-refund', error_code: null }]
          : url.includes('id=in.(app-1)')
            ? [{ id: 'app-1', receivable_id: 'rec-1', payable_id: null, line_name: '团费' }]
            : url.includes('/rest/v1/finance_applications?')
              ? [
                  applicationRow({
                    id: 'app-refund',
                    kind: 'refund',
                    refund_of: 'app-1',
                    receivable_id: null,
                    payable_id: null,
                    line_name: null,
                  }),
                ]
              : url.includes('order_receivables?')
                ? [{ id: 'rec-1', name: '团费' }]
                : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}`,
          },
        });
      }),
    );
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    const result = await repository.createRefund('org-alpha', {
      receiptApplicationId: 'app-1',
      amount: 1200,
      method: 'bank',
      occurredOn: '2026-12-16',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.application.lineId).toBe('rec-1');
      expect(result.application.lineName).toBe('团费');
    }
    expect(urls.some((url) => url.includes('id=in.(app-1)'))).toBe(true);
  });

  it('leaves the refund line empty when the reversed receipt has no line either', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        const rows = url.includes('rpc/create_finance_refund')
          ? [{ result_application_id: 'app-refund', error_code: null }]
          : url.includes('id=in.(app-1)')
            ? [{ id: 'app-1', receivable_id: null, payable_id: null, line_name: null }]
            : url.includes('/rest/v1/finance_applications?')
              ? [
                  applicationRow({
                    id: 'app-refund',
                    kind: 'refund',
                    refund_of: 'app-1',
                    receivable_id: null,
                    payable_id: null,
                    line_name: null,
                  }),
                ]
              : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}`,
          },
        });
      }),
    );
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    const result = await repository.createRefund('org-alpha', {
      receiptApplicationId: 'app-1',
      amount: 1200,
      method: 'bank',
      occurredOn: '2023-12-16',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      // null 而不是空串：契约这一列允许 null（历史数据里明细行可能真的没了）。
      expect(result.application.lineId).toBeNull();
      expect(result.application.lineName).toBe('（明细已删除）');
    }
  });
});
