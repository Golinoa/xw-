import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  describeOrderChanges,
  loadOrderAuditSnapshots,
  recordOrderAudit,
  snapshotOfOrder,
} from './order-audit';
import type { createRestClient } from '../../lib/rest-client';

type RestClient = ReturnType<typeof createRestClient>;

/**
 * 审计是旁路：写失败不能让业务翻成 500，读失败只让日志少几个字段。
 * 这些用假 rest client 直打，不需要真实 fetch —— 被断言的是「发给 write_audit 的
 * 载荷长什么样」和「失败时是否安静吞掉」。
 */
function stubClient(handler: (path: string, init?: unknown) => Promise<unknown>) {
  const rest = vi.fn(handler);
  return { client: { rest } as unknown as RestClient, rest };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('recordOrderAudit', () => {
  it('writes one rpc/write_audit call per event with the requested_ payload', async () => {
    const { client, rest } = stubClient(async () => undefined);

    await recordOrderAudit(client, 'org-alpha', [
      { action: 'order.create', entityId: 'order-1', metadata: { orderNumber: 'SO-0001' } },
      // 没有 metadata 的事件：库里 metadata 列 not null，必须补成空对象而不是 undefined。
      { action: 'order.delete', entityId: 'order-2' },
    ]);

    expect(rest).toHaveBeenCalledTimes(2);
    expect(rest.mock.calls[0]).toEqual([
      'rpc/write_audit',
      {
        method: 'POST',
        organizationId: 'org-alpha',
        body: {
          requested_action: 'order.create',
          requested_entity_type: 'order',
          requested_entity_id: 'order-1',
          requested_metadata: { orderNumber: 'SO-0001' },
        },
      },
    ]);
    expect(rest.mock.calls[1]?.[1]).toEqual({
      method: 'POST',
      organizationId: 'org-alpha',
      body: {
        requested_action: 'order.delete',
        requested_entity_type: 'order',
        requested_entity_id: 'order-2',
        requested_metadata: {},
      },
    });
  });

  it('swallows a failing audit write and still records the next event', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, rest } = stubClient(async (path) => {
      if (path === 'rpc/write_audit' && rest.mock.calls.length === 1) {
        throw new Error('network down');
      }
      return undefined;
    });

    await recordOrderAudit(client, 'org-alpha', [
      { action: 'order.create', entityId: 'order-1' },
      { action: 'order.update', entityId: 'order-1', metadata: { changes: ['a 1 → 2'] } },
    ]);

    // 审计失败不影响后续事件，也不抛给调用方（否则已成功的建单会变成 500）。
    expect(rest).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(
      '[order-audit] write_audit failed for order.create order-1',
    );
    expect((warn.mock.calls[0]?.[1] as Error).message).toBe('network down');
  });
});

describe('loadOrderAuditSnapshots', () => {
  it('returns an empty map without querying when no order ids are given', async () => {
    const { client, rest } = stubClient(async () => {
      throw new Error('should not query');
    });

    const snapshots = await loadOrderAuditSnapshots(client, 'org-alpha', []);

    expect(snapshots.size).toBe(0);
    expect(rest).not.toHaveBeenCalled();
  });

  it('queries the snapshot columns and normalises null order_number/status to empty strings', async () => {
    const { client, rest } = stubClient(async () => [
      {
        id: 'order-1',
        order_number: null,
        status: null,
        departure_date: '2026-12-05',
        return_date: null,
        adult_count: 2,
        child_count: 0,
        receivable_total: '12000.00',
        payable_total: 9000,
      },
    ]);

    const snapshots = await loadOrderAuditSnapshots(client, 'org-alpha', ['order-1', 'order-2']);

    expect(rest).toHaveBeenCalledTimes(1);
    expect(rest.mock.calls[0]?.[0]).toBe(
      'orders?organization_id=eq.org-alpha&id=in.(order-1,order-2)&select=id,order_number,status,departure_date,return_date,adult_count,child_count,receivable_total,payable_total&limit=2',
    );
    expect(rest.mock.calls[0]?.[1]).toEqual({ organizationId: 'org-alpha' });
    expect(snapshots.get('order-1')).toEqual({
      orderNumber: '',
      status: '',
      departureDate: '2026-12-05',
      returnDate: null,
      adultCount: 2,
      childCount: 0,
      receivableTotal: '12000.00',
      payableTotal: 9000,
    });
  });

  it('returns an empty map and warns when the snapshot query fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client } = stubClient(async () => {
      throw new Error('permission denied');
    });

    const snapshots = await loadOrderAuditSnapshots(client, 'org-alpha', ['order-1']);

    expect(snapshots.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      '[order-audit] snapshot read failed',
      'org-alpha',
      expect.any(Error),
    );
  });
});

describe('snapshotOfOrder', () => {
  it('fills null for absent dates and keeps the numeric fields as given', () => {
    expect(
      snapshotOfOrder({
        orderNumber: 'SO-20261201-000001',
        status: 'active',
        adultCount: 2,
        childCount: 1,
        receivableTotal: 12000,
        payableTotal: '9000.00',
      }),
    ).toEqual({
      orderNumber: 'SO-20261201-000001',
      status: 'active',
      departureDate: null,
      returnDate: null,
      adultCount: 2,
      childCount: 1,
      receivableTotal: 12000,
      payableTotal: '9000.00',
    });
  });
});

describe('describeOrderChanges', () => {
  it('reports nothing when there is no before state', () => {
    expect(
      describeOrderChanges(undefined, {
        orderNumber: 'SO-1',
        status: 'active',
        departureDate: null,
        returnDate: null,
        adultCount: 2,
        childCount: 0,
        receivableTotal: 12000,
        payableTotal: 9000,
      }),
    ).toEqual([]);
  });

  it('formats numeric strings like numbers and skips unchanged fields', () => {
    const changes = describeOrderChanges(
      {
        orderNumber: 'SO-1',
        status: 'active',
        departureDate: null,
        returnDate: null,
        adultCount: '2',
        childCount: 0,
        receivableTotal: '12000.00',
        payableTotal: '9000.00',
      },
      {
        orderNumber: 'SO-1',
        status: 'active',
        departureDate: '2026-12-20',
        returnDate: null,
        adultCount: 3,
        childCount: 0,
        receivableTotal: 13500,
        payableTotal: '9000.00',
      },
    );

    // '12000.00' 与 13500 都经 display 归一，未变的 payableTotal / returnDate / childCount 不出现。
    expect(changes).toEqual([
      'receivableTotal 12000 → 13500',
      'departureDate — → 2026-12-20',
      'adultCount 2 → 3',
    ]);
  });

  it('shows an em dash for empty strings and returns an empty array when nothing changed', () => {
    const before = {
      orderNumber: 'SO-1',
      status: 'active',
      departureDate: '',
      returnDate: null,
      adultCount: 2,
      childCount: 0,
      receivableTotal: 12000,
      payableTotal: 9000,
    };
    expect(describeOrderChanges(before, { ...before, departureDate: '' })).toEqual([]);
    expect(describeOrderChanges(before, { ...before, departureDate: '2026-12-05' })).toEqual([
      'departureDate — → 2026-12-05',
    ]);
  });
});
