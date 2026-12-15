import { describe, expect, it, vi } from 'vitest';
import type { RestClient } from '../../lib/rest-client';
import { loadSupplierMetrics, mapSupplierRow } from './supplier-service';

function clientStub(rows: unknown) {
  const rest = vi.fn().mockResolvedValue(rows);
  return { client: { rest } as unknown as RestClient, rest };
}

describe('supplier list metrics', () => {
  it('一次 RPC 取整页聚合，参数是这一页的供应商 ID', async () => {
    const { client, rest } = clientStub([]);
    await loadSupplierMetrics(client, 'org-alpha', ['sup-1', 'sup-2']);
    expect(rest).toHaveBeenCalledTimes(1);
    expect(rest).toHaveBeenCalledWith('rpc/list_supplier_metrics', {
      method: 'POST',
      organizationId: 'org-alpha',
      body: { p_supplier_ids: ['sup-1', 'sup-2'] },
    });
  });

  it('numeric 以字符串回来时归一成数字（否则页面显示 12800.00 而不是 12800）', async () => {
    const { client } = clientStub([
      { supplier_id: 'sup-1', order_count: '3', cost_total: '12800.00' },
      { supplier_id: 'sup-2', order_count: 0, cost_total: 0 },
    ]);
    const metrics = await loadSupplierMetrics(client, 'org-alpha', ['sup-1', 'sup-2']);
    expect(metrics.get('sup-1')).toEqual({ orderCount: 3, costTotal: 12800 });
    expect(metrics.get('sup-2')).toEqual({ orderCount: 0, costTotal: 0 });
  });

  it('空页不发请求', async () => {
    const { client, rest } = clientStub([]);
    const metrics = await loadSupplierMetrics(client, 'org-alpha', []);
    expect(metrics.size).toBe(0);
    expect(rest).not.toHaveBeenCalled();
  });
});

describe('supplier row mapping', () => {
  it('带上 created_by 与聚合列', () => {
    const record = mapSupplierRow(
      {
        id: 'sup-1',
        name: '北京地接社',
        type: 'transport',
        contact_name: '王经理',
        phone: '13800138000',
        settlement: 'monthly',
        is_active: true,
        remark: null,
        created_by: 'user-1',
        created_at: '2026-10-29T00:00:00Z',
        updated_at: '2026-10-29T00:00:00Z',
      },
      { orderCount: 4, costTotal: 5200 },
      '王经理',
    );
    expect(record).toMatchObject({
      createdByName: '王经理',
      orderCount: 4,
      costTotal: 5200,
    });
  });

  it('没有聚合行时回 0，不是 undefined（页面上要显示 0 而不是 -）', () => {
    const record = mapSupplierRow({
      id: 'sup-2',
      name: '空供应商',
      type: 'other',
      contact_name: null,
      phone: null,
      settlement: 'per_trip',
      is_active: true,
      remark: null,
      created_by: null,
      created_at: '2026-10-29T00:00:00Z',
      updated_at: '2026-10-29T00:00:00Z',
    });
    expect(record.orderCount).toBe(0);
    expect(record.costTotal).toBe(0);
    expect(record.createdByName).toBeUndefined();
  });
});
