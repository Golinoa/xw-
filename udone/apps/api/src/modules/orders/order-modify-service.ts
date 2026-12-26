import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';

/** 修改申请记录（API 层的行映射结果；契约是 `OrderModifyRequest`）。 */
export interface OrderModifyRequestRecord {
  id: string;
  orderId: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'consumed';
  requestedBy: string;
  requestedAt: string;
  decidedBy?: string;
  decidedAt?: string;
}

/**
 * 封团后修改申请仓储（客户确认稿 订单管理 第 101 行）。
 *
 * 「封团后如需修改，要先提交申请，老板同意后才能改。」
 *
 * 三张表加起来只有三件事：提交（request_order_modify）、审批
 * （decide_order_modify）、查（order_modify_requests）。SQL 侧的函数在
 * 20261219000019；判重在函数里（同订单只能一条 pending）。
 */
export interface OrderModifyRepository {
  request(
    organizationId: string,
    orderId: string,
    reason: string,
  ): Promise<OrderModifyRequestRecord>;
  list(organizationId: string, orderId: string): Promise<OrderModifyRequestRecord[]>;
  decide(
    organizationId: string,
    requestId: string,
    decision: 'approve' | 'reject',
  ): Promise<OrderModifyRequestRecord>;
}

interface ModifyRow {
  id: string;
  order_id: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'consumed';
  requested_by: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

const COLUMNS = 'id,order_id,reason,status,requested_by,requested_at,decided_by,decided_at';

function toRecord(row: ModifyRow): OrderModifyRequestRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    reason: row.reason,
    status: row.status,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
    ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
  };
}

export function orderModifyRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): OrderModifyRepository {
  const client = createRestClient(environment, token);

  return {
    async request(organizationId, orderId, reason) {
      const id = await client.rest<string>('rpc/request_order_modify', {
        method: 'POST',
        organizationId,
        body: { requested_order_id: orderId, requested_reason: reason },
      });
      const rows = await client.rest<ModifyRow[]>(
        `order_modify_requests?id=eq.${id}&select=${COLUMNS}`,
        { organizationId },
      );
      const row = rows[0];
      if (!row) throw new Error('The modify request was not persisted');
      return toRecord(row);
    },

    async list(organizationId, orderId) {
      const rows = await client.rest<ModifyRow[]>(
        `order_modify_requests?order_id=eq.${orderId}&select=${COLUMNS}&order=requested_at.desc`,
        { organizationId },
      );
      return rows.map(toRecord);
    },

    async decide(organizationId, requestId, decision) {
      await client.rest<string>('rpc/decide_order_modify', {
        method: 'POST',
        organizationId,
        body: { requested_request_id: requestId, requested_decision: decision },
      });
      const rows = await client.rest<ModifyRow[]>(
        `order_modify_requests?id=eq.${requestId}&select=${COLUMNS}`,
        { organizationId },
      );
      const row = rows[0];
      if (!row) throw new Error('The modify request was not found after decision');
      return toRecord(row);
    },
  };
}
