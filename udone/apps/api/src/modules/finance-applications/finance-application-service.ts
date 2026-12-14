import type {
  FinanceApplicationAction,
  FinanceApplicationActionItem,
  FinanceApplicationItem,
  FinanceApplicationKind,
  FinanceApplicationRecordKind,
  FinanceApplicationStatus,
  PaymentMethod,
  SortOrder,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';
import { RestRequestError } from '../../lib/rest-client';
import { ilikePattern, inList, sanitizeKeyword } from '../../lib/postgrest';

/**
 * 收付款申请与审批（R-FIN-02 / R-FIN-03 / R-APPROVAL-02）。
 *
 * 这一层刻意**不含任何金额运算**：额度校验、在途占用、确认入账全在数据库函数里，
 * 因为它们必须和 `CHECK (confirmed + pending <= amount)` 在同一个事务、同一把行锁下
 * 完成。如果在这里先算一遍，应用层与库层就有两套口径，而金额一旦出现两套口径，
 * 早晚会有一笔钱在两边都不一样。
 *
 * 写入只有一个入口：RPC。客户端对本表没有任何写权限（迁移里没授予 authenticated），
 * 所以「直接 PATCH 把待审改成已确认」这条路在库层就已经堵死。
 */

const APPLICATION_COLUMNS = [
  'id',
  'kind',
  'status',
  'current_step',
  'order_id',
  'receivable_id',
  'payable_id',
  'refund_of',
  'line_name',
  'amount',
  'method',
  'occurred_on',
  'reference_no',
  'voucher_url',
  'remark',
  'created_by',
  'created_at',
  'updated_at',
  'version',
  'deleted_at',
].join(',');

const SORT_COLUMNS: Record<string, string> = {
  createdAt: 'created_at',
  amount: 'amount',
  occurredOn: 'occurred_on',
};

/** 退款要回填的原收款信息：只有它知道这笔钱原本挂在哪条明细行上。 */
type RefundParentRow = {
  id: string;
  receivable_id: string | null;
  payable_id: string | null;
  line_name: string | null;
};

type ApplicationRow = {
  id: string;
  /** 读侧认得 refund；创建端点仍然只收 receipt / payment。 */
  kind: FinanceApplicationRecordKind;
  status: FinanceApplicationStatus;
  current_step: number;
  order_id: string;
  receivable_id: string | null;
  payable_id: string | null;
  /** 退款指向的原收款申请 id；收款与付款为 NULL。 */
  refund_of: string | null;
  line_name: string | null;
  amount: number;
  method: PaymentMethod;
  occurred_on: string;
  reference_no: string | null;
  voucher_url: string | null;
  remark: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  /** 软删时间：非空即已进回收站，列表默认看不见。 */
  deleted_at: string | null;
};

type ActionRow = {
  id: string;
  step: number;
  action: FinanceApplicationAction;
  opinion: string | null;
  from_status: FinanceApplicationStatus;
  to_status: FinanceApplicationStatus;
  actor_id: string | null;
  created_at: string;
};

type OrderBriefRow = {
  id: string;
  order_number: string;
  customer_id: string;
  /**
   * 订单状态原值。列表上要显示「订单已确认/已完成」，而申请表里没有任何一列能推出来；
   * 顺着同一次 orders 查询一起取回来，比让前端逐条再请求一次便宜得多。
   */
  status: string | null;
};

export interface FinanceApplicationListFilter {
  organizationId: string;
  kind?: FinanceApplicationRecordKind;
  status?: FinanceApplicationStatus;
  orderId?: string;
  keyword?: string;
  method?: PaymentMethod;
  createdBy?: string;
  /** 供应商 id：先查该供应商的应付明细，再按 payable_id 收窄。 */
  supplierId?: string;
  /** true 读回收站（deleted_at 非空），false/缺省读正常列表。 */
  trashed?: boolean;
  page: number;
  pageSize: number;
  sort: string;
  order: SortOrder;
}

export interface FinanceApplicationPage {
  items: FinanceApplicationItem[];
  total: number;
}

export interface FinanceApplicationDetail {
  application: FinanceApplicationItem;
  actions: FinanceApplicationActionItem[];
}

export interface CreateFinanceApplicationInput {
  kind: FinanceApplicationKind;
  orderId: string;
  lineId: string;
  amount: number;
  method: PaymentMethod;
  occurredOn: string;
  referenceNo?: string;
  voucherUrl?: string;
  remark?: string;
}

/**
 * 创建客户退款。
 *
 * 只有原收款 id：订单、明细行、收款对象都由原收款决定。金额上限（原收款金额减去
 * 已退含在途）依赖别的行，服务层不算——库函数锁住原收款后算，那是唯一权威。
 */
export interface CreateFinanceRefundInput {
  receiptApplicationId: string;
  amount: number;
  method: PaymentMethod;
  occurredOn: string;
  remark?: string;
  voucherUrl?: string;
}

/**
 * 重新提交时可改的字段。
 *
 * 全部可选：创建人可能只改备注就再送一次，也可能换了收款方式与凭证。
 * 未提供的字段由库函数 coalesce 保留原值——不传不等于清空。
 */
export interface ResubmitFinanceApplicationInput {
  method?: PaymentMethod;
  occurredOn?: string;
  referenceNo?: string;
  voucherUrl?: string;
  remark?: string;
}

/**
 * 写入失败的原因。白名单而不是把库里的字符串原样透出：函数新增错误码时，
 * 这里必须显式加一行，否则会被当成「记录不存在」返回 404，把真正的原因藏起来。
 */
export type FinanceApplicationMutationError =
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'APPLICATION_STATE_CONFLICT'
  | 'SELF_APPROVAL_FORBIDDEN'
  | 'REASON_REQUIRED'
  | 'AMOUNT_EXCEEDS_AVAILABLE'
  | 'LINE_NOT_FOUND'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_STATE_CONFLICT'
  | 'AMOUNT_INVALID'
  | 'KIND_INVALID'
  | 'ACTION_INVALID'
  | 'RECEIPT_NOT_FOUND'
  | 'REFUND_STATE_CONFLICT'
  | 'DATE_INVALID'
  | 'FORBIDDEN';

export type FinanceApplicationMutationResult =
  | { ok: true; application: FinanceApplicationItem }
  | { ok: false; errorCode: FinanceApplicationMutationError };

export interface FinanceApplicationRepository {
  list(filter: FinanceApplicationListFilter): Promise<FinanceApplicationPage>;
  findDetail(
    organizationId: string,
    applicationId: string,
  ): Promise<FinanceApplicationDetail | null>;
  create(
    organizationId: string,
    input: CreateFinanceApplicationInput,
  ): Promise<FinanceApplicationMutationResult>;
  /** 客户退款：在原收款下开一笔 kind = 'refund' 的申请，走同一条审批流。 */
  createRefund(
    organizationId: string,
    input: CreateFinanceRefundInput,
  ): Promise<FinanceApplicationMutationResult>;
  decide(
    organizationId: string,
    applicationId: string,
    action: 'approve' | 'reject',
    opinion: string | undefined,
    version: number,
  ): Promise<FinanceApplicationMutationResult>;
  withdraw(
    organizationId: string,
    applicationId: string,
    reason: string,
    version: number,
  ): Promise<FinanceApplicationMutationResult>;
  undo(
    organizationId: string,
    applicationId: string,
    reason: string,
    version: number,
  ): Promise<FinanceApplicationMutationResult>;
  /** 重新提交被驳回的申请（额度重新挂回在途，按当前审批配置重新取快照）。 */
  resubmit(
    organizationId: string,
    applicationId: string,
    input: ResubmitFinanceApplicationInput,
    version: number,
  ): Promise<FinanceApplicationMutationResult>;
  /** 批量删除/恢复/彻底删除，返回真正被改动的行数。 */
  batch(
    organizationId: string,
    action: 'delete' | 'restore' | 'purge',
    ids: readonly string[],
  ): Promise<number>;
}

const KNOWN_ERRORS: readonly FinanceApplicationMutationError[] = [
  'VERSION_CONFLICT',
  'APPLICATION_STATE_CONFLICT',
  'SELF_APPROVAL_FORBIDDEN',
  'REASON_REQUIRED',
  'AMOUNT_EXCEEDS_AVAILABLE',
  'LINE_NOT_FOUND',
  'ORDER_NOT_FOUND',
  'ORDER_STATE_CONFLICT',
  'AMOUNT_INVALID',
  'KIND_INVALID',
  'ACTION_INVALID',
  'RECEIPT_NOT_FOUND',
  'REFUND_STATE_CONFLICT',
  'DATE_INVALID',
  'FORBIDDEN',
];

function mutationFailure(errorCode: string | null): FinanceApplicationMutationResult {
  const matched = KNOWN_ERRORS.find((code) => code === errorCode);
  return { ok: false, errorCode: matched ?? 'NOT_FOUND' };
}

/**
 * 库函数用 `RAISE ... ERRCODE 42501` 表达「权限不够」（例如财务角色去点终审）。
 * PostgREST 把它翻成 403，rest-client 抛 RestRequestError。不接住就会变成 500，
 * 前端会显示「服务暂时不可用」——那是在说谎，用户只是没有这个权限。
 */
export class FinanceApplicationForbiddenError extends Error {
  constructor() {
    super('The database rejected this action for the current user');
    this.name = 'FinanceApplicationForbiddenError';
  }
}

function rethrowPermission(cause: unknown): never {
  if (cause instanceof RestRequestError && cause.status === 403) {
    throw new FinanceApplicationForbiddenError();
  }
  throw cause;
}

export function createSupabaseFinanceApplicationRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): FinanceApplicationRepository {
  const client = createRestClient(environment, token);

  function decorate(
    organizationId: string,
    rows: readonly ApplicationRow[],
  ): Promise<{
    orders: Map<string, OrderBriefRow>;
    customers: Map<string, string>;
    lines: Map<string, string>;
    /**
     * 原收款申请 id → 它的明细行信息。退款自己不挂明细行，界面上的「项目」列
     * 与「供应商」列只能顺着 refund_of 回到原收款去取，否则退款的这一列永远是空的。
     */
    refundParents: Map<string, RefundParentRow>;
    /** 应付明细 id → 供应商名。键是明细而不是供应商：申请这一行只知道自己挂在哪条明细上。 */
    lineSuppliers: Map<string, string>;
    /** 提交人 id → 显示名。目标站的「提交人」列写的是人名，不是「你 / 其他成员」。 */
    submitters: Map<string, string>;
  }> {
    const orderIds = [...new Set(rows.map((row) => row.order_id))].filter(Boolean);
    const receivableIds = rows
      .map((row) => row.receivable_id)
      .filter((id): id is string => typeof id === 'string');
    const payableIds = rows
      .map((row) => row.payable_id)
      .filter((id): id is string => typeof id === 'string');
    const refundParentIds = [
      ...new Set(
        rows.map((row) => row.refund_of).filter((id): id is string => typeof id === 'string'),
      ),
    ];

    return (async () => {
      const refundParents = new Map<string, RefundParentRow>();
      // 退款先找回原收款：它的 receivable_id / payable_id 才是这笔钱真正挂的明细行。
      // 这一步必须在那几个按 id 批量取名称的查询之前，否则退款的明细行永远查不到名字。
      if (refundParentIds.length > 0) {
        const parentRows = await client.rest<RefundParentRow[]>(
          `finance_applications?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(refundParentIds)}&select=id,receivable_id,payable_id,line_name`,
          { organizationId },
        );
        for (const row of parentRows) {
          refundParents.set(row.id, row);
          if (row.receivable_id && !receivableIds.includes(row.receivable_id)) {
            receivableIds.push(row.receivable_id);
          }
          if (row.payable_id && !payableIds.includes(row.payable_id)) {
            payableIds.push(row.payable_id);
          }
        }
      }
      const orders = new Map<string, OrderBriefRow>();
      const customers = new Map<string, string>();
      const lines = new Map<string, string>();
      const suppliers = new Map<string, string>();
      const lineSuppliers = new Map<string, string>();
      const submitters = new Map<string, string>();
      /** 应付明细 id → 供应商 id，供下面一次性把名字批量查回来。 */
      const payableSuppliers = new Map<string, string>();

      if (orderIds.length > 0) {
        const orderRows = await client.rest<OrderBriefRow[]>(
          `orders?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(orderIds)}&select=id,order_number,customer_id,status`,
          { organizationId },
        );
        for (const row of orderRows) orders.set(row.id, row);

        const customerIds = [...new Set(orderRows.map((row) => row.customer_id))].filter(Boolean);
        if (customerIds.length > 0) {
          const customerRows = await client.rest<Array<{ id: string; name: string }>>(
            `customers?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(customerIds)}&select=id,name`,
            { organizationId },
          );
          for (const row of customerRows) customers.set(row.id, row.name);
        }
      }

      // 两类明细分开查：申请表用两个可空外键区分收付，没有一张统一的「明细」表。
      const lineQueries: Promise<void>[] = [];
      if (receivableIds.length > 0) {
        lineQueries.push(
          client
            .rest<Array<{ id: string; name: string }>>(
              `order_receivables?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(receivableIds)}&select=id,name`,
              { organizationId },
            )
            .then((lineRows) => {
              for (const row of lineRows) lines.set(row.id, row.name);
            }),
        );
      }
      if (payableIds.length > 0) {
        lineQueries.push(
          client
            .rest<Array<{ id: string; name: string; supplier_id: string }>>(
              `order_payables?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(payableIds)}&select=id,name,supplier_id`,
              { organizationId },
            )
            .then((lineRows) => {
              for (const row of lineRows) {
                lines.set(row.id, row.name);
                payableSuppliers.set(row.id, row.supplier_id);
              }
            }),
        );
      }
      await Promise.all(lineQueries);

      // 供应商名单独一次批量查询：付款申请要显示「钱付给谁」，而 supplier_id 只在
      // 应付明细上。租户过滤不能省——供应商 id 是全局唯一的，但让 RLS 之外再有一道
      // 显式 organization_id 过滤，跨租户的 id 到这里就停住了。
      const supplierIds = [...new Set(payableSuppliers.values())].filter(Boolean);
      if (supplierIds.length > 0) {
        const supplierRows = await client.rest<Array<{ id: string; name: string }>>(
          `suppliers?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(supplierIds)}&select=id,name`,
          { organizationId },
        );
        for (const row of supplierRows) suppliers.set(row.id, row.name);
        for (const [payableId, supplierId] of payableSuppliers) {
          const name = suppliers.get(supplierId);
          if (name) lineSuppliers.set(payableId, name);
        }
      }

      // 提交人姓名：profiles 只有自读策略，用用户令牌直接查会得到空集，
      // 所以走 list_member_display_names()——它按当前组织成员范围返回名字，
      // 不放宽表策略。查不到就留空，前端显示占位符，绝不编造姓名。
      const creatorIds = [...new Set(rows.map((row) => row.created_by))].filter(
        (id): id is string => typeof id === 'string',
      );
      if (creatorIds.length > 0) {
        const nameRows = await client
          .rest<Array<{ user_id: string; display_name: string | null }>>(
            'rpc/list_member_display_names',
            { method: 'POST', organizationId },
          )
          .catch(() => [] as Array<{ user_id: string; display_name: string | null }>);
        for (const row of nameRows) {
          if (row.display_name) submitters.set(row.user_id, row.display_name);
        }
      }

      return { orders, customers, lines, lineSuppliers, refundParents, submitters };
    })();
  }

  function toItem(
    row: ApplicationRow,
    decoration: {
      orders: Map<string, OrderBriefRow>;
      customers: Map<string, string>;
      lines: Map<string, string>;
      lineSuppliers: Map<string, string>;
      refundParents: Map<string, RefundParentRow>;
      submitters: Map<string, string>;
    },
  ): FinanceApplicationItem {
    const order = decoration.orders.get(row.order_id);
    // 退款自己没有明细行，顺着 refund_of 回到原收款取；原收款那行也被删了才是 null。
    const refundParent = row.refund_of ? decoration.refundParents.get(row.refund_of) : undefined;
    const lineId =
      row.receivable_id ??
      row.payable_id ??
      refundParent?.receivable_id ??
      refundParent?.payable_id ??
      null;
    return {
      id: row.id,
      kind: row.kind,
      refundOf: row.refund_of ?? null,
      status: row.status,
      currentStep: row.current_step,
      orderId: row.order_id,
      // 父订单读不到只可能是权限边界（RLS 顺着订单判定可见性），给占位符而不是编造。
      orderNumber: order?.order_number ?? '—',
      customerName: order ? (decoration.customers.get(order.customer_id) ?? '（客户已删除）') : '—',
      lineId,
      // 优先用申请自己快照的名称：明细被删（脱钩）之后，行表里查不到原名，
      // 而财务事后核账必须看得出这笔是什么费用。
      lineName:
        row.line_name ??
        (lineId ? decoration.lines.get(lineId) : undefined) ??
        refundParent?.line_name ??
        '（明细已删除）',
      // 收款申请挂的是应收明细，本来就没有供应商，这里必须是 null 而不是空串：
      // 空串会在界面上显示成一列空白，看起来像「供应商没查到」。
      supplierName: row.payable_id
        ? (decoration.lineSuppliers.get(row.payable_id) ?? null)
        : refundParent?.payable_id
          ? (decoration.lineSuppliers.get(refundParent.payable_id) ?? null)
          : null,
      // 订单读不到（权限边界外）时同样给 null：`—` 是展示层的事，契约层只说「不知道」。
      orderStatus: order?.status ?? null,
      amount: row.amount,
      method: row.method,
      occurredOn: row.occurred_on,
      referenceNo: row.reference_no,
      voucherUrl: row.voucher_url,
      remark: row.remark,
      createdBy: row.created_by,
      createdByName: row.created_by ? (decoration.submitters.get(row.created_by) ?? null) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      version: row.version,
      deletedAt: row.deleted_at ?? null,
    };
  }

  async function findDetail(
    organizationId: string,
    applicationId: string,
  ): Promise<FinanceApplicationDetail | null> {
    const rows = await client.rest<ApplicationRow[]>(
      `finance_applications?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(applicationId)}&select=${APPLICATION_COLUMNS}&limit=1`,
      { organizationId },
    );
    const row = rows[0];
    if (!row) return null;
    const [decoration, actions] = await Promise.all([
      decorate(organizationId, [row]),
      client.rest<ActionRow[]>(
        `finance_application_actions?organization_id=eq.${encodeURIComponent(organizationId)}&application_id=eq.${encodeURIComponent(applicationId)}&select=id,step,action,opinion,from_status,to_status,actor_id,created_at&order=created_at.asc`,
        { organizationId },
      ),
    ]);
    return { application: toItem(row, decoration), actions: actions.map(toActionItem) };
  }

  /**
   * 关键词匹配订单号、客户名与明细行名称。
   *
   * 这三项都不在申请表上，只能各自先查一层：订单号在 orders、客户名在 customers、
   * 明细名在两张明细表。四次批量查询而不是让 PostgREST 做嵌套嵌入——本仓用的是
   * `(列, organization_id)` 复合外键，嵌入关系推断不稳，显式 `in.(...)` 结果可预期。
   */
  async function applyKeyword(
    query: URLSearchParams,
    organizationId: string,
    keyword: string,
  ): Promise<void> {
    const cleaned = sanitizeKeyword(keyword);
    if (!cleaned) return;
    const pattern = ilikePattern(cleaned);

    const [ordersByNumber, customers, receivables, payables] = await Promise.all([
      client.rest<Array<{ id: string }>>(
        `orders?organization_id=eq.${encodeURIComponent(organizationId)}&deleted_at=is.null&order_number=ilike.${pattern}&select=id&limit=50`,
        { organizationId },
      ),
      client.rest<Array<{ id: string }>>(
        `customers?organization_id=eq.${encodeURIComponent(organizationId)}&deleted_at=is.null&name=ilike.${pattern}&select=id&limit=50`,
        { organizationId },
      ),
      client.rest<Array<{ id: string }>>(
        `order_receivables?organization_id=eq.${encodeURIComponent(organizationId)}&name=ilike.${pattern}&select=id&limit=50`,
        { organizationId },
      ),
      client.rest<Array<{ id: string }>>(
        `order_payables?organization_id=eq.${encodeURIComponent(organizationId)}&name=ilike.${pattern}&select=id&limit=50`,
        { organizationId },
      ),
    ]);

    const orderIds = new Set(ordersByNumber.map((row) => row.id));
    if (customers.length > 0) {
      const ordersByCustomer = await client.rest<Array<{ id: string }>>(
        `orders?organization_id=eq.${encodeURIComponent(organizationId)}&deleted_at=is.null&customer_id=${inList(customers.map((row) => row.id))}&select=id&limit=50`,
        { organizationId },
      );
      for (const row of ordersByCustomer) orderIds.add(row.id);
    }

    const conditions: string[] = [];
    if (orderIds.size > 0) conditions.push(`order_id=${inList([...orderIds])}`);
    if (receivables.length > 0) {
      conditions.push(`receivable_id=${inList(receivables.map((row) => row.id))}`);
    }
    if (payables.length > 0) {
      conditions.push(`payable_id=${inList(payables.map((row) => row.id))}`);
    }

    // 关键词什么都没命中时必须返回空集，而不是退化成「没有筛选条件」把全部数据放出来。
    if (conditions.length === 0) {
      query.set('id', 'eq.00000000-0000-0000-0000-000000000000');
      return;
    }
    query.set('or', `(${conditions.join(',')})`);
  }

  /**
   * 按供应商收窄。
   *
   * 供应商只存在于应付明细上，申请表没有这一列，所以第一步查 order_payables 拿 id，
   * 第二步才在申请查询里用 `payable_id=in.(...)`。
   *
   * 一条应付都没有时必须让查询**必然为空**：如果就这么跳过筛选，用户选了一个没有业务的
   * 供应商，看到的却是全部申请——那比报错更糟，因为它看起来像真的。
   */
  async function applySupplier(
    query: URLSearchParams,
    organizationId: string,
    supplierId: string,
  ): Promise<void> {
    const payableRows = await client.rest<Array<{ id: string }>>(
      `order_payables?organization_id=eq.${encodeURIComponent(organizationId)}&supplier_id=eq.${encodeURIComponent(supplierId)}&select=id`,
      { organizationId },
    );
    if (payableRows.length === 0) {
      query.set('id', 'eq.00000000-0000-0000-0000-000000000000');
      return;
    }
    query.set('payable_id', inList(payableRows.map((row) => row.id)));
  }

  return {
    async list(filter) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${filter.organizationId}`);
      query.set('select', APPLICATION_COLUMNS);
      // 回收站是同一张表的另一个视图：默认只读没删的，进回收站才读删掉的。
      query.set('deleted_at', filter.trashed ? 'not.is.null' : 'is.null');
      query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'created_at'}.${filter.order}`);
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.kind) query.set('kind', `eq.${filter.kind}`);
      if (filter.status) query.set('status', `eq.${filter.status}`);
      if (filter.orderId) query.set('order_id', `eq.${filter.orderId}`);
      if (filter.method) query.set('method', `eq.${filter.method}`);
      if (filter.createdBy) query.set('created_by', `eq.${filter.createdBy}`);
      if (filter.supplierId) {
        await applySupplier(query, filter.organizationId, filter.supplierId);
      }
      await applyKeyword(query, filter.organizationId, filter.keyword ?? '');

      const page = await client.restPage<ApplicationRow>(
        `finance_applications?${query.toString()}`,
        { organizationId: filter.organizationId },
      );
      const decoration = await decorate(filter.organizationId, page.rows);
      return { total: page.total, items: page.rows.map((row) => toItem(row, decoration)) };
    },

    findDetail,

    async create(organizationId, input) {
      const rows = await client
        .rest<Array<{ result_application_id: string | null; error_code: string | null }>>(
          'rpc/create_finance_application',
          {
            method: 'POST',
            organizationId,
            body: {
              requested_kind: input.kind,
              requested_order_id: input.orderId,
              requested_line_id: input.lineId,
              requested_amount: input.amount,
              requested_method: input.method,
              requested_occurred_on: input.occurredOn,
              requested_reference_no: input.referenceNo ?? null,
              requested_voucher_url: input.voucherUrl ?? null,
              requested_remark: input.remark ?? null,
            },
          },
        )
        .catch(rethrowPermission);

      const outcome = rows[0];
      if (!outcome?.result_application_id) return mutationFailure(outcome?.error_code ?? null);

      // 申请创建后立刻重读，而不是把入参拼成一条「成功的响应」：金额以库为准，
      // 前端看到的就是库里真正写下的那一笔。
      const detail = await findDetail(organizationId, outcome.result_application_id);
      if (!detail) return mutationFailure('NOT_FOUND');
      return { ok: true, application: detail.application };
    },

    async createRefund(organizationId, input) {
      const rows = await client
        .rest<Array<{ result_application_id: string | null; error_code: string | null }>>(
          'rpc/create_finance_refund',
          {
            method: 'POST',
            organizationId,
            body: {
              requested_receipt_application_id: input.receiptApplicationId,
              requested_amount: input.amount,
              requested_method: input.method,
              requested_occurred_on: input.occurredOn,
              requested_remark: input.remark ?? null,
              requested_voucher_url: input.voucherUrl ?? null,
            },
          },
        )
        .catch(rethrowPermission);

      const outcome = rows[0];
      if (!outcome?.result_application_id) return mutationFailure(outcome?.error_code ?? null);

      // 与 create 一样重读一次：金额与状态以库里真正写下的那一行为准。
      const detail = await findDetail(organizationId, outcome.result_application_id);
      if (!detail) return mutationFailure('NOT_FOUND');
      return { ok: true, application: detail.application };
    },

    async decide(organizationId, applicationId, action, opinion, version) {
      const rows = await client
        .rest<Array<{ new_status: string | null; error_code: string | null }>>(
          'rpc/decide_finance_application',
          {
            method: 'POST',
            organizationId,
            body: {
              requested_application_id: applicationId,
              requested_action: action,
              requested_opinion: opinion ?? null,
              requested_version: version,
            },
          },
        )
        .catch(rethrowPermission);

      const outcome = rows[0];
      if (outcome?.error_code) {
        const failure = mutationFailure(outcome.error_code);
        // 「权限不足」由函数直接抛异常，这里只会是业务错误码；保留分支以防未来改成返回值。
        return failure;
      }
      const detail = await findDetail(organizationId, applicationId);
      if (!detail) return mutationFailure('NOT_FOUND');
      return { ok: true, application: detail.application };
    },

    async withdraw(organizationId, applicationId, reason, version) {
      const rows = await client
        .rest<Array<{ new_status: string | null; error_code: string | null }>>(
          'rpc/withdraw_finance_application',
          {
            method: 'POST',
            organizationId,
            body: {
              requested_application_id: applicationId,
              requested_reason: reason,
              requested_version: version,
            },
          },
        )
        .catch(rethrowPermission);

      const outcome = rows[0];
      if (outcome?.error_code) return mutationFailure(outcome.error_code);
      const detail = await findDetail(organizationId, applicationId);
      if (!detail) return mutationFailure('NOT_FOUND');
      return { ok: true, application: detail.application };
    },

    async undo(organizationId, applicationId, reason, version) {
      const rows = await client
        .rest<Array<{ new_status: string | null; error_code: string | null }>>(
          'rpc/undo_finance_application',
          {
            method: 'POST',
            organizationId,
            body: {
              requested_application_id: applicationId,
              requested_reason: reason,
              requested_version: version,
            },
          },
        )
        .catch(rethrowPermission);

      const outcome = rows[0];
      if (outcome?.error_code) return mutationFailure(outcome.error_code);
      const detail = await findDetail(organizationId, applicationId);
      if (!detail) return mutationFailure('NOT_FOUND');
      return { ok: true, application: detail.application };
    },

    async resubmit(organizationId, applicationId, input, version) {
      const rows = await client
        .rest<Array<{ result_application_id: string | null; error_code: string | null }>>(
          'rpc/resubmit_finance_application',
          {
            method: 'POST',
            organizationId,
            body: {
              requested_application_id: applicationId,
              requested_version: version,
              requested_method: input.method ?? null,
              requested_occurred_on: input.occurredOn ?? null,
              requested_reference_no: input.referenceNo ?? null,
              requested_voucher_url: input.voucherUrl ?? null,
              requested_remark: input.remark ?? null,
            },
          },
        )
        .catch(rethrowPermission);

      const outcome = rows[0];
      if (outcome?.error_code) return mutationFailure(outcome.error_code);
      const detail = await findDetail(organizationId, applicationId);
      if (!detail) return mutationFailure('NOT_FOUND');
      return { ok: true, application: detail.application };
    },

    /**
     * 批量删除/恢复/彻底删除。
     *
     * 三个动作共用一条路径，是因为目标站就是这么做的：列表页勾选后 POST 到
     * /customer-payments/batch，字段是 batch_action + ids[]；回收站里再发一次
     * batch_action=restore / purge。分成三个端点在界面上不会有任何区别，
     * 只会让「勾了 20 条要一起删」变成 20 次请求。
     *
     * 权限与状态护栏都在库函数里（finance.write；purge 还要 settings.manage；
     * 已确认的单据不参与删除），这里只负责把 42501 翻成 403。
     */
    async batch(organizationId, action, ids) {
      const affected = await client
        .rest<number>('rpc/batch_finance_applications', {
          method: 'POST',
          organizationId,
          body: { requested_action: action, requested_ids: [...ids] },
        })
        .catch(rethrowPermission);
      return typeof affected === 'number' ? affected : Number(affected ?? 0);
    },
  };
}

function toActionItem(row: ActionRow): FinanceApplicationActionItem {
  return {
    id: row.id,
    step: row.step,
    action: row.action,
    opinion: row.opinion,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    actorId: row.actor_id,
    createdAt: row.created_at,
  };
}

export function financeApplicationRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): FinanceApplicationRepository {
  return (
    environment.FINANCE_APPLICATION_REPOSITORY ??
    createSupabaseFinanceApplicationRepository(environment, token)
  );
}
