import { describe, expect, it, vi } from 'vitest';
import type { RestClient } from '../../lib/rest-client';
import { loadRouteMetrics, mapTourRouteRow } from './route-service';

function clientStub(rows: unknown) {
  const rest = vi.fn().mockResolvedValue(rows);
  return { client: { rest } as unknown as RestClient, rest };
}

describe('route list metrics', () => {
  it('按名字去重后一次 RPC 取聚合（订单只有 route_name 快照，没有 route_id）', async () => {
    const { client, rest } = clientStub([]);
    await loadRouteMetrics(client, 'org-alpha', ['云南六日游', '云南六日游', '海南五日游']);
    expect(rest).toHaveBeenCalledTimes(1);
    expect(rest).toHaveBeenCalledWith('rpc/list_route_metrics', {
      method: 'POST',
      organizationId: 'org-alpha',
      body: { p_route_names: ['云南六日游', '海南五日游'] },
    });
  });

  it('按路线名映射订单数与金额合计', async () => {
    const { client } = clientStub([
      { route_name: '云南六日游', order_count: '2', order_amount: '19999.50' },
    ]);
    const metrics = await loadRouteMetrics(client, 'org-alpha', ['云南六日游']);
    expect(metrics.get('云南六日游')).toEqual({ orderCount: 2, orderAmount: 19999.5 });
  });

  it('空列表不发请求', async () => {
    const { client, rest } = clientStub([]);
    await loadRouteMetrics(client, 'org-alpha', []);
    expect(rest).not.toHaveBeenCalled();
  });
});

describe('route row mapping', () => {
  it('自组团三字段与聚合列一起出契约', () => {
    const route = mapTourRouteRow(
      {
        id: 'route-1',
        name: '云南六日游',
        route_type: '自组团',
        region: '云南',
        departure_city: '北京',
        days: 6,
        is_self_group: true,
        is_active: true,
        remark: null,
        min_participants: 12,
        group_deadline: '2026-12-31',
        group_status: 'confirmed',
        created_by: 'user-1',
        created_at: '2026-11-15T00:00:00Z',
        updated_at: '2026-11-15T00:00:00Z',
      },
      { orderCount: 3, orderAmount: 8800 },
      '张三',
    );
    expect(route).toMatchObject({
      minParticipants: 12,
      groupDeadline: '2026-12-31',
      groupStatus: 'confirmed',
      createdByName: '张三',
      orderCount: 3,
      orderAmount: 8800,
    });
  });

  it('老行（迁移前没有这三列）回退成 undefined / forming / 0', () => {
    const route = mapTourRouteRow({
      id: 'route-2',
      name: '老线路',
      route_type: null,
      region: null,
      departure_city: null,
      days: null,
      is_self_group: false,
      is_active: true,
      remark: null,
      created_by: null,
      created_at: '2026-11-15T00:00:00Z',
      updated_at: '2026-11-15T00:00:00Z',
    } as never);
    expect(route.minParticipants).toBeUndefined();
    expect(route.groupStatus).toBe('forming');
    expect(route.orderCount).toBe(0);
    expect(route.orderAmount).toBe(0);
  });
});
