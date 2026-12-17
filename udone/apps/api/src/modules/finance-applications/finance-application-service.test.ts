import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvironment } from '../../middleware/auth';
import {
  createSupabaseFinanceApplicationRepository,
  FinanceApplicationForbiddenError,
  financeApplicationRepository,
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

/**
 * 写入路径的统一桩：一条 RPC 的返回 + 重读时 finance_applications / actions 的返回。
 *
 * 所有写入都用「库函数返回什么」在驱动，因为这一层没有自己的业务判断——
 * 它只做三件事：把 403 翻成 403、把白名单外的错误码收敛成 NOT_FOUND、把结果重读一次。
 */
function stubMutation(
  rpc: string,
  outcome: unknown,
  options: { detailRows?: unknown[] | null; actionRows?: unknown[] } = {},
): { urls: string[]; bodies: Record<string, unknown>[] } {
  const urls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
      const detailRows =
        options.detailRows === null ? [] : (options.detailRows ?? [applicationRow()]);
      const rows = url.includes(`rpc/${rpc}`)
        ? Array.isArray(outcome)
          ? outcome
          : [outcome]
        : url.includes('finance_application_actions?')
          ? (options.actionRows ?? [])
          : url.includes('/rest/v1/finance_applications?')
            ? detailRows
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
  return { urls, bodies };
}

const DETAIL_ACTION = {
  id: 'action-1',
  step: 1,
  action: 'approve',
  opinion: '同意',
  from_status: 'pending',
  to_status: 'approved',
  actor_id: 'user-b',
  created_at: '2026-10-29T01:00:00Z',
};

describe('create finance application', () => {
  it('posts every field to the RPC and re-reads the row it just wrote', async () => {
    const urls: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        urls.push(url);
        if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
        const rows = url.includes('rpc/create_finance_application')
          ? [{ result_application_id: 'app-new', error_code: null }]
          : url.includes('finance_application_actions?')
            ? [DETAIL_ACTION]
            : url.includes('rpc/list_member_display_names')
              ? [
                  { user_id: 'user-a', display_name: '李四' },
                  { user_id: 'user-c', display_name: null },
                ]
              : url.includes('/rest/v1/finance_applications?')
                ? [applicationRow({ id: 'app-new' })]
                : url.includes('order_payables?')
                  ? [{ id: 'pay-1', name: '地接费', supplier_id: 'sup-1' }]
                  : url.includes('suppliers?')
                    ? [{ id: 'sup-1', name: '东航' }]
                    : url.includes('customers?')
                      ? [{ id: 'cust-1', name: '张三' }]
                      : url.includes('orders?')
                        ? [
                            {
                              id: 'order-1',
                              order_number: 'SO-2026-001',
                              customer_id: 'cust-1',
                              status: 'confirmed',
                            },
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
    const result = await repository.create('org-alpha', {
      kind: 'payment',
      orderId: 'order-1',
      lineId: 'pay-1',
      amount: 3000,
      method: 'bank',
      occurredOn: '2026-10-29',
      referenceNo: 'REF-1',
      voucherUrl: 'https://files.test/v.png',
      remark: '十月地接',
    });

    expect(urls[0]).toBe('https://supabase.test/rest/v1/rpc/create_finance_application');
    // 入参原名透传：库函数用 requested_* 命名，应用层不做二次改名。
    expect(bodies[0]).toEqual({
      requested_kind: 'payment',
      requested_order_id: 'order-1',
      requested_line_id: 'pay-1',
      requested_amount: 3000,
      requested_method: 'bank',
      requested_occurred_on: '2026-10-29',
      requested_reference_no: 'REF-1',
      requested_voucher_url: 'https://files.test/v.png',
      requested_remark: '十月地接',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      // 返回的是「重读到的库内行」，不是把入参拼回来的回声。
      expect(result.application.id).toBe('app-new');
      expect(result.application.orderNumber).toBe('SO-2026-001');
      expect(result.application.customerName).toBe('张三');
      expect(result.application.supplierName).toBe('东航');
      expect(result.application.createdByName).toBe('李四');
    }
  });

  it('maps the action rows of the re-read detail into camelCase', async () => {
    stubMutation(
      'create_finance_application',
      { result_application_id: 'app-new', error_code: null },
      { actionRows: [DETAIL_ACTION] },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const detail = await repository.findDetail('org-alpha', 'app-new');

    expect(detail).not.toBeNull();
    expect(detail?.actions).toEqual([
      {
        id: 'action-1',
        step: 1,
        action: 'approve',
        opinion: '同意',
        fromStatus: 'pending',
        toStatus: 'approved',
        actorId: 'user-b',
        createdAt: '2026-10-29T01:00:00Z',
      },
    ]);
  });

  it('returns the upstream business error code unchanged', async () => {
    stubMutation('create_finance_application', {
      result_application_id: null,
      error_code: 'AMOUNT_EXCEEDS_AVAILABLE',
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.create('org-alpha', {
      kind: 'payment',
      orderId: 'order-1',
      lineId: 'pay-1',
      amount: 3000,
      method: 'bank',
      occurredOn: '2026-10-29',
    });

    expect(result).toEqual({ ok: false, errorCode: 'AMOUNT_EXCEEDS_AVAILABLE' });
  });

  it('collapses an unknown error code to NOT_FOUND instead of echoing it', async () => {
    stubMutation('create_finance_application', {
      result_application_id: null,
      error_code: 'SOMETHING_NEW',
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.create('org-alpha', {
      kind: 'payment',
      orderId: 'order-1',
      lineId: 'pay-1',
      amount: 3000,
      method: 'bank',
      occurredOn: '2026-10-29',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('returns NOT_FOUND when the RPC answers with no row at all', async () => {
    stubMutation('create_finance_application', []);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.create('org-alpha', {
      kind: 'receipt',
      orderId: 'order-1',
      lineId: 'rec-1',
      amount: 100,
      method: 'cash',
      occurredOn: '2026-10-29',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('returns NOT_FOUND when the created row cannot be read back', async () => {
    stubMutation(
      'create_finance_application',
      { result_application_id: 'app-new', error_code: null },
      { detailRows: null },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.create('org-alpha', {
      kind: 'payment',
      orderId: 'order-1',
      lineId: 'pay-1',
      amount: 3000,
      method: 'bank',
      occurredOn: '2026-10-29',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('surfaces a 403 from the RPC as a forbidden action', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: '42501' }), { status: 403 })),
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    await expect(
      repository.create('org-alpha', {
        kind: 'payment',
        orderId: 'order-1',
        lineId: 'pay-1',
        amount: 3000,
        method: 'bank',
        occurredOn: '2026-10-29',
      }),
    ).rejects.toBeInstanceOf(FinanceApplicationForbiddenError);
  });

  it('rethrows a non-403 upstream failure instead of disguising it as a business error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: 'boom' }), { status: 500 })),
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');

    await expect(
      repository.create('org-alpha', {
        kind: 'payment',
        orderId: 'order-1',
        lineId: 'pay-1',
        amount: 3000,
        method: 'bank',
        occurredOn: '2026-10-29',
      }),
    ).rejects.toThrow(/boom|500/);
  });
});

describe('create finance refund', () => {
  it('returns NOT_FOUND when the RPC reports no id and no code', async () => {
    stubMutation('create_finance_refund', { result_application_id: null, error_code: null });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.createRefund('org-alpha', {
      receiptApplicationId: 'app-1',
      amount: 200,
      method: 'bank',
      occurredOn: '2026-10-30',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('returns NOT_FOUND when the refund cannot be read back', async () => {
    stubMutation(
      'create_finance_refund',
      { result_application_id: 'app-refund', error_code: null },
      { detailRows: null },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.createRefund('org-alpha', {
      receiptApplicationId: 'app-1',
      amount: 200,
      method: 'bank',
      occurredOn: '2026-10-30',
    });

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });
});

describe('decide / withdraw / undo / resubmit', () => {
  it('decides with the opinion it was given and returns the re-read row', async () => {
    const { urls, bodies } = stubMutation('decide_finance_application', {
      new_status: 'approved',
      error_code: null,
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.decide('org-alpha', 'app-1', 'approve', '同意', 3);

    expect(urls[0]).toBe('https://supabase.test/rest/v1/rpc/decide_finance_application');
    expect(bodies[0]).toEqual({
      requested_application_id: 'app-1',
      requested_action: 'approve',
      requested_opinion: '同意',
      requested_version: 3,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.application.id).toBe('app-1');
  });

  it('sends a null opinion when the reviewer left no comment', async () => {
    const { bodies } = stubMutation('decide_finance_application', {
      new_status: 'rejected',
      error_code: null,
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.decide('org-alpha', 'app-1', 'reject', undefined, 2);

    expect(bodies[0].requested_opinion).toBeNull();
  });

  it('returns the decision error code when the RPC refuses the state change', async () => {
    stubMutation('decide_finance_application', {
      new_status: null,
      error_code: 'VERSION_CONFLICT',
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.decide('org-alpha', 'app-1', 'approve', '同意', 1);

    expect(result).toEqual({ ok: false, errorCode: 'VERSION_CONFLICT' });
  });

  it('returns NOT_FOUND when the decided row disappeared before the re-read', async () => {
    stubMutation(
      'decide_finance_application',
      { new_status: 'approved', error_code: null },
      { detailRows: null },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.decide('org-alpha', 'app-1', 'approve', '同意', 1);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('withdraws with the reason as-is', async () => {
    const { urls, bodies } = stubMutation('withdraw_finance_application', {
      new_status: 'withdrawn',
      error_code: null,
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.withdraw('org-alpha', 'app-1', '金额填错了', 4);

    expect(urls[0]).toBe('https://supabase.test/rest/v1/rpc/withdraw_finance_application');
    expect(bodies[0]).toEqual({
      requested_application_id: 'app-1',
      requested_reason: '金额填错了',
      requested_version: 4,
    });
    expect(result.ok).toBe(true);
  });

  it('returns the withdraw error code when the RPC refuses it', async () => {
    stubMutation('withdraw_finance_application', {
      new_status: null,
      error_code: 'APPLICATION_STATE_CONFLICT',
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.withdraw('org-alpha', 'app-1', '撤回', 1);

    expect(result).toEqual({ ok: false, errorCode: 'APPLICATION_STATE_CONFLICT' });
  });

  it('returns NOT_FOUND when the withdrawn row cannot be read back', async () => {
    stubMutation(
      'withdraw_finance_application',
      { new_status: 'withdrawn', error_code: null },
      { detailRows: null },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.withdraw('org-alpha', 'app-1', '撤回', 1);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('undoes with the reason as-is', async () => {
    const { urls, bodies } = stubMutation('undo_finance_application', {
      new_status: 'pending',
      error_code: null,
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.undo('org-alpha', 'app-1', '点错了', 5);

    expect(urls[0]).toBe('https://supabase.test/rest/v1/rpc/undo_finance_application');
    expect(bodies[0]).toEqual({
      requested_application_id: 'app-1',
      requested_reason: '点错了',
      requested_version: 5,
    });
    expect(result.ok).toBe(true);
  });

  it('returns the undo error code when the RPC refuses it', async () => {
    stubMutation('undo_finance_application', { new_status: null, error_code: 'ACTION_INVALID' });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.undo('org-alpha', 'app-1', '点错了', 1);

    expect(result).toEqual({ ok: false, errorCode: 'ACTION_INVALID' });
  });

  it('returns NOT_FOUND when the undone row cannot be read back', async () => {
    stubMutation(
      'undo_finance_application',
      { new_status: 'pending', error_code: null },
      { detailRows: null },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.undo('org-alpha', 'app-1', '点错了', 1);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('resubmits with every changed field and re-reads the row', async () => {
    const { urls, bodies } = stubMutation('resubmit_finance_application', {
      result_application_id: 'app-1',
      error_code: null,
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.resubmit(
      'org-alpha',
      'app-1',
      {
        // transfer 是历史遗留的付款方式口径，契约枚举未覆盖，此处刻意越界验证原样透传
        method: 'transfer' as never,
        occurredOn: '2026-11-02',
        referenceNo: 'REF-9',
        voucherUrl: 'https://files.test/v9.png',
        remark: '补充凭证',
      },
      6,
    );

    expect(urls[0]).toBe('https://supabase.test/rest/v1/rpc/resubmit_finance_application');
    expect(bodies[0]).toEqual({
      requested_application_id: 'app-1',
      requested_version: 6,
      requested_method: 'transfer',
      requested_occurred_on: '2026-11-02',
      requested_reference_no: 'REF-9',
      requested_voucher_url: 'https://files.test/v9.png',
      requested_remark: '补充凭证',
    });
    expect(result.ok).toBe(true);
  });

  it('sends null for every untouched field when resubmitting without changes', async () => {
    // 不传不等于清空：改成 null 交给库函数 coalesce，才不会把原值抹掉。
    const { bodies } = stubMutation('resubmit_finance_application', {
      result_application_id: 'app-1',
      error_code: null,
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.resubmit('org-alpha', 'app-1', {}, 7);

    expect(bodies[0]).toEqual({
      requested_application_id: 'app-1',
      requested_version: 7,
      requested_method: null,
      requested_occurred_on: null,
      requested_reference_no: null,
      requested_voucher_url: null,
      requested_remark: null,
    });
  });

  it('returns the resubmit error code when the RPC refuses it', async () => {
    stubMutation('resubmit_finance_application', {
      result_application_id: null,
      error_code: 'REASON_REQUIRED',
    });

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.resubmit('org-alpha', 'app-1', {}, 1);

    expect(result).toEqual({ ok: false, errorCode: 'REASON_REQUIRED' });
  });

  it('returns NOT_FOUND when the resubmitted row cannot be read back', async () => {
    stubMutation(
      'resubmit_finance_application',
      { result_application_id: 'app-1', error_code: null },
      { detailRows: null },
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const result = await repository.resubmit('org-alpha', 'app-1', {}, 1);

    expect(result).toEqual({ ok: false, errorCode: 'NOT_FOUND' });
  });
});

describe('batch finance applications', () => {
  it('returns the affected count reported by the RPC', async () => {
    const { urls, bodies } = stubMutation('batch_finance_applications', 3);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const affected = await repository.batch('org-alpha', 'delete', ['app-1', 'app-2']);

    expect(urls[0]).toBe('https://supabase.test/rest/v1/rpc/batch_finance_applications');
    expect(bodies[0]).toEqual({ requested_action: 'delete', requested_ids: ['app-1', 'app-2'] });
    expect(affected).toBe(3);
  });

  it('coerces a string count and treats a missing count as zero', async () => {
    stubMutation('batch_finance_applications', '4');
    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    expect(await repository.batch('org-alpha', 'restore', ['app-1'])).toBe(4);

    stubMutation('batch_finance_applications', null);
    const again = createSupabaseFinanceApplicationRepository(environment, 'token');
    expect(await again.batch('org-alpha', 'purge', [])).toBe(0);
  });
});

describe('list filters that are forwarded verbatim', () => {
  it('sends every optional filter and reads the recycle bin when asked', async () => {
    const urls = stubRest([{ match: 'finance_applications?', rows: [], total: 0 }]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      kind: 'receipt',
      status: 'approved',
      orderId: 'order-9',
      method: 'cash',
      createdBy: 'user-a',
      trashed: true,
      page: 2,
      pageSize: 15,
      // 未知排序键必须退化成 created_at，而不是拼出一个不存在的列名让 PostgREST 报 400。
      sort: 'unknown',
      order: 'asc',
    });

    const query = decodeURIComponent(listQuery(urls));
    expect(query).toContain('kind=eq.receipt');
    expect(query).toContain('status=eq.approved');
    expect(query).toContain('order_id=eq.order-9');
    expect(query).toContain('method=eq.cash');
    expect(query).toContain('created_by=eq.user-a');
    expect(query).toContain('deleted_at=not.is.null');
    expect(query).toContain('order=created_at.asc');
    expect(query).toContain('offset=15');
    // 关键词为空时不应退化成「没有筛选条件」之外的东西：这里连 or= 都不该出现。
    expect(query).not.toContain('or=');
  });
});

describe('keyword search across orders, customers and lines', () => {
  it('matches orders by number', async () => {
    const urls = stubRest([
      { match: 'order_number=ilike.', rows: [{ id: 'order-1' }] },
      { match: 'customers?', rows: [] },
      { match: 'order_receivables?', rows: [] },
      { match: 'order_payables?', rows: [] },
      { match: 'finance_applications?', rows: [], total: 0 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      keyword: 'SO-2026',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    const query = decodeURIComponent(listQuery(urls));
    expect(query).toContain('or=(order_id=in.(order-1))');
    expect(urls.some((url) => url.includes('customers?'))).toBe(true);
    expect(urls.some((url) => url.includes('order_receivables?'))).toBe(true);
    expect(urls.some((url) => url.includes('order_payables?'))).toBe(true);
  });

  it('folds orders of the matched customers into the same condition', async () => {
    const urls = stubRest([
      { match: 'order_number=ilike.', rows: [] },
      { match: 'customers?', rows: [{ id: 'cust-1' }] },
      { match: 'customer_id=in.', rows: [{ id: 'order-2' }] },
      { match: 'order_receivables?', rows: [] },
      { match: 'order_payables?', rows: [] },
      { match: 'finance_applications?', rows: [], total: 0 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      keyword: '张三',
      page: 1,
      pageSize: 15,
      sort: 'amount',
      order: 'desc',
    });

    const query = decodeURIComponent(listQuery(urls));
    // 客户名命中时，客户名本身不是申请表的列，必须换成它的订单 id 再收窄。
    expect(query).toContain('order_id=in.(order-2)');
    expect(urls.find((url) => url.includes('customer_id=in.'))).toBeDefined();
  });

  it('matches receivable lines', async () => {
    const urls = stubRest([
      { match: 'order_number=ilike.', rows: [] },
      { match: 'customers?', rows: [] },
      { match: 'order_receivables?', rows: [{ id: 'rec-1' }] },
      { match: 'order_payables?', rows: [] },
      { match: 'finance_applications?', rows: [], total: 0 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      keyword: '门票',
      page: 1,
      pageSize: 15,
      sort: 'occurredOn',
      order: 'desc',
    });

    expect(decodeURIComponent(listQuery(urls))).toContain('receivable_id=in.(rec-1)');
  });

  it('matches payable lines', async () => {
    const urls = stubRest([
      { match: 'order_number=ilike.', rows: [] },
      { match: 'customers?', rows: [] },
      { match: 'order_receivables?', rows: [] },
      { match: 'order_payables?', rows: [{ id: 'pay-1' }] },
      { match: 'finance_applications?', rows: [], total: 0 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      keyword: '地接',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    expect(decodeURIComponent(listQuery(urls))).toContain('payable_id=in.(pay-1)');
  });

  it('forces an empty result when the keyword matches nothing anywhere', async () => {
    const urls = stubRest([
      { match: 'order_number=ilike.', rows: [] },
      { match: 'customers?', rows: [] },
      { match: 'order_receivables?', rows: [] },
      { match: 'order_payables?', rows: [] },
      { match: 'finance_applications?', rows: [], total: 0 },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    await repository.list({
      organizationId: 'org-alpha',
      keyword: '不存在的关键词',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    const query = listQuery(urls);
    // 什么都没命中时必须是「必然为空」，绝不能悄悄变成「查全部」。
    expect(query).toContain('id=eq.00000000-0000-0000-0000-000000000000');
    expect(query).not.toContain('or=');
  });
});

describe('refund decoration and placeholder columns', () => {
  it('takes the line and supplier of the reversed receipt and keeps placeholders for deleted data', async () => {
    stubRest([
      {
        match: 'id=in.(parent-1)',
        rows: [{ id: 'parent-1', receivable_id: null, payable_id: 'pay-9', line_name: '机票' }],
      },
      {
        match: 'order_payables?',
        rows: [
          { id: 'pay-9', name: '机票', supplier_id: 'sup-1' },
          { id: 'pay-x', name: '车费', supplier_id: 'sup-missing' },
        ],
      },
      { match: 'suppliers?', rows: [{ id: 'sup-1', name: '东航' }] },
      { match: 'customers?', rows: [] },
      {
        match: 'orders?',
        rows: [{ id: 'order-1', order_number: 'SO-9', customer_id: 'cust-gone', status: null }],
      },
      { match: 'rpc/list_member_display_names', rows: [{ user_id: 'user-a', display_name: null }] },
      {
        match: 'finance_applications?',
        rows: [
          applicationRow({
            id: 'app-refund',
            kind: 'refund',
            refund_of: 'parent-1',
            receivable_id: null,
            payable_id: null,
            line_name: null,
            created_by: null,
          }),
          applicationRow({ id: 'app-2', payable_id: 'pay-x', line_name: null }),
        ],
        total: 2,
      },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const page = await repository.list({
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    const refund = page.items[0];
    // 退款自己没有明细行，只能顺着 refund_of 回到原收款取。
    expect(refund.lineId).toBe('pay-9');
    expect(refund.lineName).toBe('机票');
    expect(refund.supplierName).toBe('东航');
    expect(refund.customerName).toBe('（客户已删除）');
    expect(refund.orderStatus).toBeNull();
    expect(refund.createdByName).toBeNull();

    // 供应商行读不到名字时给 null（展示层才知道该写什么占位符）。
    expect(page.items[1].supplierName).toBeNull();
    expect(page.items[1].lineName).toBe('车费');
  });
});

describe('financeApplicationRepository factory', () => {
  it('returns the injected repository when the environment provides one', () => {
    const injected = { list: vi.fn() } as never;
    const repository = financeApplicationRepository(
      { FINANCE_APPLICATION_REPOSITORY: injected } as never,
      'token',
    );
    expect(repository).toBe(injected);
  });

  it('falls back to the Supabase repository', () => {
    const repository = financeApplicationRepository(environment, 'token');
    expect(typeof repository.list).toBe('function');
    expect(typeof repository.batch).toBe('function');
  });
});

describe('placeholders that only the read side can produce', () => {
  it('keeps the supplier null when the reversed receipt points at a payable with no supplier row', async () => {
    stubRest([
      {
        match: 'id=in.(parent-2)',
        rows: [
          { id: 'parent-2', receivable_id: null, payable_id: 'pay-orphan', line_name: '包车' },
        ],
      },
      { match: 'order_payables?', rows: [] },
      { match: 'orders?', rows: [] },
      {
        match: 'finance_applications?',
        rows: [
          applicationRow({
            id: 'app-refund-2',
            kind: 'refund',
            refund_of: 'parent-2',
            receivable_id: null,
            payable_id: null,
            line_name: null,
          }),
        ],
      },
    ]);

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    const page = await repository.list({
      organizationId: 'org-alpha',
      page: 1,
      pageSize: 15,
      sort: 'createdAt',
      order: 'desc',
    });

    // 明细行还查得到名字（父申请的快照），但供应商名查不到——不能编造，只能 null。
    expect(page.items[0].lineId).toBe('pay-orphan');
    expect(page.items[0].lineName).toBe('包车');
    expect(page.items[0].supplierName).toBeNull();
  });

  it('treats a null batch result as zero affected rows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('null', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    const repository = createSupabaseFinanceApplicationRepository(environment, 'token');
    expect(await repository.batch('org-alpha', 'delete', ['app-1'])).toBe(0);
  });
});
