import { describe, expect, it, vi } from 'vitest';
import type { RestClient } from '../../lib/rest-client';
import { loadCustomerMetricsFor, mapCustomerRow } from './customer-service';

function clientStub(rows: unknown) {
  const rest = vi.fn().mockResolvedValue(rows);
  return { client: { rest } as unknown as RestClient, rest };
}

describe('customer list metrics', () => {
  it('一次 RPC 取整页订单数与累计消费', async () => {
    const { client, rest } = clientStub([
      { customer_id: 'cus-1', order_count: '2', total_spent: '8800.00' },
    ]);
    const metrics = await loadCustomerMetricsFor(client, 'org-alpha', ['cus-1']);
    expect(rest).toHaveBeenCalledWith('rpc/list_customer_metrics', {
      method: 'POST',
      organizationId: 'org-alpha',
      body: { p_customer_ids: ['cus-1'] },
    });
    expect(metrics.get('cus-1')).toEqual({ orderCount: 2, totalSpent: 8800 });
  });

  it('空页不发请求', async () => {
    const { client, rest } = clientStub([]);
    await loadCustomerMetricsFor(client, 'org-alpha', []);
    expect(rest).not.toHaveBeenCalled();
  });
});

describe('customer row mapping', () => {
  it('性别 / 添加人 / 聚合列进契约', () => {
    const record = mapCustomerRow(
      {
        id: 'cus-1',
        name: '张三',
        phone: '13800138000',
        email: null,
        id_type: 'id_card',
        id_number: '110101199001011234',
        birthday: '1990-01-01',
        source_id: null,
        remark: null,
        gender: 'male',
        version: 1,
        created_by: 'user-1',
        created_at: '2026-10-29T00:00:00Z',
        updated_at: '2026-10-29T00:00:00Z',
      } as never,
      [],
      undefined,
      { orderCount: 5, totalSpent: 24800 },
      '李四',
    );
    expect(record).toMatchObject({
      gender: 'male',
      createdByName: '李四',
      orderCount: 5,
      totalSpent: 24800,
    });
  });

  it('没有聚合时回 0', () => {
    const record = mapCustomerRow(
      {
        id: 'cus-2',
        name: '王五',
        phone: null,
        email: null,
        id_type: null,
        id_number: null,
        birthday: null,
        source_id: null,
        remark: null,
        gender: null,
        version: 1,
        created_by: 'user-2',
        created_at: '2026-10-29T00:00:00Z',
        updated_at: '2026-10-29T00:00:00Z',
      } as never,
      [],
    );
    expect(record.orderCount).toBe(0);
    expect(record.totalSpent).toBe(0);
    expect(record.gender).toBeUndefined();
  });
});
