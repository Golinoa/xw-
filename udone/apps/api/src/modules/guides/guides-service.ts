import type {
  GuideExpenseKind,
  GuideExpenseStatus,
  GuideRole,
  GuideScope,
  GuideStatus,
  OrderStatus,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestConflictError, createRestClient } from '../../lib/rest-client';

/**
 * 导游主数据 + 导游报账的仓储层。
 *
 * 这一层只做三件事：拼 PostgREST 查询串、把蛇形行转成驼峰记录、把「名字」补齐。
 * 名字补齐是刻意的：报账列表要显示「谁报的、哪个团、哪张单」，导游名和订单号
 * 都不是报账单自己的列。放进路由层会让每个 handler 都查一次，放进前端会变成 N+1。
 *
 * 软删的语义有两套，别混：
 * - 导游列表只返回 deleted_at IS NULL——停用的导游还在，删掉的不在；
 * - 补名字时**不过滤** deleted_at——历史订单与历史单据必须还能显示当时那个人，
 *   否则一份去年十二月的报账单会突然变成空白。
 */

const GUIDE_COLUMNS =
  'id,name,phone,id_card_masked,languages,status,scope,role,remark,created_at,updated_at';
const EXPENSE_COLUMNS =
  'id,guide_id,order_id,kind,amount,occurred_on,status,remark,decided_at,decided_by,created_at';

/** 排期只取渲染日历需要的列；personCount 由 adult_count + child_count 现算。 */
const SCHEDULE_COLUMNS =
  'id,order_number,customer_id,status,adult_count,child_count,route_name,departure_date,return_date,guide_id';

/** 一个月排期撑不到 500 个团；上限只是防止某次区间写错把整张 orders 拉出来。 */
const SCHEDULE_LIMIT = 500;

const GUIDE_SORT_COLUMNS = {
  createdAt: 'created_at',
  name: 'name',
  updatedAt: 'updated_at',
} as const;

const EXPENSE_SORT_COLUMNS = {
  occurredOn: 'occurred_on',
  createdAt: 'created_at',
} as const;

type GuideSortField = keyof typeof GUIDE_SORT_COLUMNS;
type ExpenseSortField = keyof typeof EXPENSE_SORT_COLUMNS;

interface GuideRow {
  id: string;
  name: string;
  phone: string | null;
  id_card_masked: string | null;
  languages: string[] | null;
  status: string;
  scope?: string | null;
  role?: string | null;
  remark: string | null;
  created_at: string;
  updated_at: string;
}

interface ExpenseRow {
  id: string;
  guide_id: string;
  order_id: string | null;
  kind: string;
  amount: number;
  occurred_on: string;
  status: string;
  remark: string | null;
  decided_at: string | null;
  decided_by: string | null;
  created_at: string;
}

interface ScheduleOrderRow {
  id: string;
  order_number: string;
  customer_id: string;
  status: string;
  adult_count: number;
  child_count: number;
  route_name: string | null;
  departure_date: string;
  return_date: string | null;
  guide_id: string | null;
}

export interface GuideRecord {
  id: string;
  name: string;
  phone?: string;
  idCardMasked?: string;
  languages: string[];
  status: GuideStatus;
  scope?: GuideScope;
  role?: GuideRole;
  remark?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GuideCreateInput {
  name: string;
  phone?: string | null;
  idCardMasked?: string | null;
  languages?: string[];
  /** 第一步：属地（境内 / 境外）。 */
  scope?: string | null;
  /** 第二步：职能（地接导游 / 地陪人员 / 领队人员）。 */
  role?: string | null;
  remark?: string | null;
}

/** undefined = 不修改，null = 清空。 */
export interface GuideUpdateInput {
  name?: string;
  status?: GuideStatus;
  phone?: string | null;
  idCardMasked?: string | null;
  languages?: string[];
  /** 第一步：属地（境内 / 境外）。 */
  scope?: string | null;
  /** 第二步：职能（地接导游 / 地陪人员 / 领队人员）。 */
  role?: string | null;
  remark?: string | null;
}

export interface GuideListFilter {
  organizationId: string;
  keyword?: string;
  status?: GuideStatus;
  /** 属地筛选（境内 / 境外）。 */
  scope?: GuideScope;
  /** 职能筛选（地接导游 / 地陪人员 / 领队人员）。 */
  role?: GuideRole;
  page: number;
  pageSize: number;
  sort: GuideSortField;
  order: 'asc' | 'desc';
}

export interface GuideExpenseRecord {
  id: string;
  guideId: string;
  guideName: string;
  orderId?: string;
  orderNumber?: string;
  kind: GuideExpenseKind;
  amount: number;
  occurredOn: string;
  status: GuideExpenseStatus;
  remark?: string;
  decidedAt?: string;
  decidedBy?: string;
  createdAt: string;
}

export interface GuideExpenseListFilter {
  organizationId: string;
  guideId: string;
  from?: string;
  to?: string;
  status?: GuideExpenseStatus;
  kind?: GuideExpenseKind;
  page: number;
  pageSize: number;
  sort: ExpenseSortField;
  order: 'asc' | 'desc';
}

export interface GuideExpenseCreateInput {
  kind: GuideExpenseKind;
  amount: number;
  occurredOn: string;
  orderId?: string | null;
  remark?: string | null;
}

export interface GuideScheduleRecord {
  guideId?: string;
  guideName?: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  personCount: number;
  routeName?: string;
  departureDate: string;
  returnDate?: string;
  status: OrderStatus;
}

export type GuideExpenseDecision =
  { ok: true; expense: GuideExpenseRecord } | { ok: false; errorCode: string };

export interface GuideRepository {
  list(filter: GuideListFilter): Promise<{ items: GuideRecord[]; total: number }>;
  create(organizationId: string, input: GuideCreateInput): Promise<GuideRecord>;
  update(
    organizationId: string,
    guideId: string,
    input: GuideUpdateInput,
  ): Promise<GuideRecord | null>;
  softDelete(organizationId: string, guideId: string): Promise<boolean>;
  findById(organizationId: string, guideId: string): Promise<GuideRecord | null>;
  listExpenses(
    filter: GuideExpenseListFilter,
  ): Promise<{ items: GuideExpenseRecord[]; total: number }>;
  createExpense(
    organizationId: string,
    guideId: string,
    input: GuideExpenseCreateInput,
  ): Promise<GuideExpenseRecord | null>;
  decideExpense(
    organizationId: string,
    expenseId: string,
    decision: 'approve' | 'reject',
    reason?: string,
  ): Promise<GuideExpenseDecision>;
  schedule(organizationId: string, from: string, to: string): Promise<GuideScheduleRecord[]>;
}

/** 同名导游。只在同一组织内、未被删除的行之间算冲突（部分唯一索引）。 */
export class GuideNameConflictError extends Error {
  readonly guideName: string;

  constructor(guideName: string) {
    super('A guide named "' + guideName + '" already exists in this organization');
    this.name = 'GuideNameConflictError';
    this.guideName = guideName;
  }
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

/** PostgREST 的 in.(a,b) 列表；调用方负责跳过空数组。 */
function inList(values: readonly string[]): string {
  return 'in.(' + values.map((value) => '"' + value + '"').join(',') + ')';
}

function toGuide(row: GuideRow): GuideRecord {
  return {
    id: row.id,
    name: row.name,
    ...(row.phone ? { phone: row.phone } : {}),
    ...(row.id_card_masked ? { idCardMasked: row.id_card_masked } : {}),
    languages: row.languages ?? [],
    status: row.status as GuideStatus,
    ...(row.scope ? { scope: row.scope as GuideScope } : {}),
    ...(row.role ? { role: row.role as GuideRole } : {}),
    ...(row.remark ? { remark: row.remark } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toExpense(
  row: ExpenseRow,
  guideNames: ReadonlyMap<string, string>,
  orderNumbers: ReadonlyMap<string, string>,
): GuideExpenseRecord {
  const orderNumber = row.order_id ? orderNumbers.get(row.order_id) : undefined;

  return {
    id: row.id,
    guideId: row.guide_id,
    guideName: guideNames.get(row.guide_id) ?? '',
    ...(row.order_id ? { orderId: row.order_id } : {}),
    ...(row.order_id && orderNumber ? { orderNumber } : {}),
    kind: row.kind as GuideExpenseKind,
    amount: Number(row.amount),
    occurredOn: row.occurred_on,
    status: row.status as GuideExpenseStatus,
    ...(row.remark ? { remark: row.remark } : {}),
    ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
    ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
    createdAt: row.created_at,
  };
}

type RestClient = ReturnType<typeof createRestClient>;

interface IdNameRow {
  id: string;
  name: string;
}

interface IdNumberRow {
  id: string;
  order_number: string;
}

/** 不过滤 deleted_at：历史单据要显示当时的导游名。 */
async function loadGuideNames(
  client: RestClient,
  organizationId: string,
  guideIds: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(guideIds)].filter(Boolean);
  if (unique.length === 0) return new Map();

  const rows = await client
    .rest<IdNameRow[]>(
      'guides?organization_id=eq.' +
        encode(organizationId) +
        '&id=' +
        inList(unique) +
        '&select=id,name',
      { organizationId },
    )
    .catch(() => [] as IdNameRow[]);

  return new Map(rows.map((row) => [row.id, row.name]));
}

async function loadOrderNumbers(
  client: RestClient,
  organizationId: string,
  orderIds: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(orderIds)].filter(Boolean);
  if (unique.length === 0) return new Map();

  const rows = await client
    .rest<IdNumberRow[]>(
      'orders?organization_id=eq.' +
        encode(organizationId) +
        '&id=' +
        inList(unique) +
        '&select=id,order_number',
      { organizationId },
    )
    .catch(() => [] as IdNumberRow[]);

  return new Map(rows.map((row) => [row.id, row.order_number]));
}

async function loadCustomerNames(
  client: RestClient,
  organizationId: string,
  customerIds: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(customerIds)].filter(Boolean);
  if (unique.length === 0) return new Map();

  const rows = await client
    .rest<IdNameRow[]>(
      'customers?organization_id=eq.' +
        encode(organizationId) +
        '&id=' +
        inList(unique) +
        '&select=id,name',
      { organizationId },
    )
    .catch(() => [] as IdNameRow[]);

  return new Map(rows.map((row) => [row.id, row.name]));
}

export function createSupabaseGuideRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): GuideRepository {
  const client = createRestClient(environment, token);

  async function readExpense(
    organizationId: string,
    expenseId: string,
  ): Promise<GuideExpenseRecord | null> {
    const rows = await client.rest<ExpenseRow[]>(
      'guide_expenses?organization_id=eq.' +
        encode(organizationId) +
        '&id=eq.' +
        encode(expenseId) +
        '&select=' +
        EXPENSE_COLUMNS +
        '&limit=1',
      { organizationId },
    );
    const row = rows[0];
    if (!row) return null;

    const [guideNames, orderNumbers] = await Promise.all([
      loadGuideNames(client, organizationId, [row.guide_id]),
      loadOrderNumbers(client, organizationId, row.order_id ? [row.order_id] : []),
    ]);

    return toExpense(row, guideNames, orderNumbers);
  }

  return {
    async list(filter) {
      const params = [
        'organization_id=eq.' + encode(filter.organizationId),
        'deleted_at=is.null',
        'select=' + GUIDE_COLUMNS,
        'order=' + GUIDE_SORT_COLUMNS[filter.sort] + '.' + filter.order,
        'limit=' + filter.pageSize,
        'offset=' + (filter.page - 1) * filter.pageSize,
      ];

      if (filter.status) params.push('status=eq.' + filter.status);
      // 两步分类的筛选：属地（境内/境外）与职能（地接/地陪/领队）。
      if (filter.scope) params.push('scope=eq.' + filter.scope);
      if (filter.role) params.push('role=eq.' + filter.role);
      if (filter.keyword) {
        // 关键词同时打名字与手机号：计调找人多半是按「记得叫什么」或「翻通话记录」。
        const like = '*' + encode(filter.keyword) + '*';
        params.push('or=(name.ilike.' + like + ',phone.ilike.' + like + ')');
      }

      const page = await client.restPage<GuideRow>('guides?' + params.join('&'), {
        organizationId: filter.organizationId,
      });

      return { items: page.rows.map(toGuide), total: page.total };
    },

    async create(organizationId, input) {
      try {
        const rows = await client.rest<GuideRow[]>('guides', {
          method: 'POST',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body: {
            organization_id: organizationId,
            name: input.name,
            phone: input.phone ?? null,
            id_card_masked: input.idCardMasked ?? null,
            languages: input.languages ?? [],
            scope: input.scope ?? null,
            role: input.role ?? null,
            remark: input.remark ?? null,
          },
        });

        const row = rows[0];
        if (!row) throw new Error('The guide was not persisted');

        return toGuide(row);
      } catch (cause) {
        if (cause instanceof RestConflictError) throw new GuideNameConflictError(input.name);
        throw cause;
      }
    },

    async update(organizationId, guideId, input) {
      const body: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (input.name !== undefined) body.name = input.name;
      if (input.status !== undefined) body.status = input.status;
      if (input.phone !== undefined) body.phone = input.phone;
      if (input.idCardMasked !== undefined) body.id_card_masked = input.idCardMasked;
      if (input.languages !== undefined) body.languages = input.languages;
      if (input.scope !== undefined) body.scope = input.scope;
      if (input.role !== undefined) body.role = input.role;
      if (input.remark !== undefined) body.remark = input.remark;

      try {
        const rows = await client.rest<GuideRow[]>(
          'guides?organization_id=eq.' +
            encode(organizationId) +
            '&id=eq.' +
            encode(guideId) +
            '&deleted_at=is.null&select=' +
            GUIDE_COLUMNS,
          {
            method: 'PATCH',
            organizationId,
            headers: { Prefer: 'return=representation' },
            body,
          },
        );

        const row = rows[0];

        return row ? toGuide(row) : null;
      } catch (cause) {
        if (cause instanceof RestConflictError) throw new GuideNameConflictError(input.name ?? '');
        throw cause;
      }
    },

    async softDelete(organizationId, guideId) {
      const rows = await client.rest<Array<{ id: string }>>(
        'guides?organization_id=eq.' +
          encode(organizationId) +
          '&id=eq.' +
          encode(guideId) +
          '&deleted_at=is.null&select=id',
        {
          method: 'PATCH',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body: { deleted_at: new Date().toISOString() },
        },
      );

      return rows.length > 0;
    },

    async findById(organizationId, guideId) {
      const rows = await client.rest<GuideRow[]>(
        'guides?organization_id=eq.' +
          encode(organizationId) +
          '&id=eq.' +
          encode(guideId) +
          '&deleted_at=is.null&select=' +
          GUIDE_COLUMNS +
          '&limit=1',
        { organizationId },
      );

      const row = rows[0];

      return row ? toGuide(row) : null;
    },

    async listExpenses(filter) {
      const params = [
        'organization_id=eq.' + encode(filter.organizationId),
        'guide_id=eq.' + encode(filter.guideId),
        'deleted_at=is.null',
        'select=' + EXPENSE_COLUMNS,
        'order=' + EXPENSE_SORT_COLUMNS[filter.sort] + '.' + filter.order,
        'limit=' + filter.pageSize,
        'offset=' + (filter.page - 1) * filter.pageSize,
      ];

      // 同一列两个边界必须各占一个键（PostgREST 之间是 AND），不能互相覆盖。
      if (filter.from) params.push('occurred_on=gte.' + filter.from);
      if (filter.to) params.push('occurred_on=lte.' + filter.to);
      if (filter.status) params.push('status=eq.' + filter.status);
      if (filter.kind) params.push('kind=eq.' + filter.kind);

      const page = await client.restPage<ExpenseRow>('guide_expenses?' + params.join('&'), {
        organizationId: filter.organizationId,
      });

      const [guideNames, orderNumbers] = await Promise.all([
        loadGuideNames(client, filter.organizationId, [filter.guideId]),
        loadOrderNumbers(
          client,
          filter.organizationId,
          page.rows.map((row) => row.order_id).filter((id): id is string => Boolean(id)),
        ),
      ]);

      return {
        items: page.rows.map((row) => toExpense(row, guideNames, orderNumbers)),
        total: page.total,
      };
    },

    async createExpense(organizationId, guideId, input) {
      const guide = await this.findById(organizationId, guideId);
      if (!guide) return null;

      const rows = await client.rest<ExpenseRow[]>('guide_expenses', {
        method: 'POST',
        organizationId,
        headers: { Prefer: 'return=representation' },
        body: {
          organization_id: organizationId,
          guide_id: guideId,
          order_id: input.orderId ?? null,
          kind: input.kind,
          amount: input.amount,
          occurred_on: input.occurredOn,
          remark: input.remark ?? null,
        },
      });

      const row = rows[0];
      if (!row) throw new Error('The guide expense was not persisted');

      const orderNumbers = await loadOrderNumbers(
        client,
        organizationId,
        row.order_id ? [row.order_id] : [],
      );

      return toExpense(row, new Map([[guide.id, guide.name]]), orderNumbers);
    },

    async decideExpense(organizationId, expenseId, decision, reason) {
      const rows = await client.rest<
        Array<{ error_code: string | null; expense_status: string | null }>
      >('rpc/decide_guide_expense', {
        method: 'POST',
        organizationId,
        body: {
          requested_expense_id: expenseId,
          requested_decision: decision,
          requested_reason: reason ?? null,
        },
      });

      const errorCode = rows[0]?.error_code ?? null;
      if (errorCode) return { ok: false, errorCode };

      const expense = await readExpense(organizationId, expenseId);
      if (!expense) return { ok: false, errorCode: 'NOT_FOUND' };

      return { ok: true, expense };
    },

    async schedule(organizationId, from, to) {
      const params = [
        'organization_id=eq.' + encode(organizationId),
        'deleted_at=is.null',
        'departure_date=gte.' + from,
        'departure_date=lte.' + to,
        'select=' + SCHEDULE_COLUMNS,
        'order=departure_date.asc',
        'limit=' + SCHEDULE_LIMIT,
      ];

      const rows = await client.rest<ScheduleOrderRow[]>('orders?' + params.join('&'), {
        organizationId,
      });

      const [guideNames, customerNames] = await Promise.all([
        loadGuideNames(
          client,
          organizationId,
          rows.map((row) => row.guide_id).filter((id): id is string => Boolean(id)),
        ),
        loadCustomerNames(
          client,
          organizationId,
          rows.map((row) => row.customer_id),
        ),
      ]);

      return rows.map((row) => {
        const guideName = row.guide_id ? guideNames.get(row.guide_id) : undefined;

        return {
          ...(row.guide_id ? { guideId: row.guide_id } : {}),
          ...(guideName ? { guideName } : {}),
          orderId: row.id,
          orderNumber: row.order_number,
          customerName: customerNames.get(row.customer_id) ?? '',
          personCount: row.adult_count + row.child_count,
          ...(row.route_name ? { routeName: row.route_name } : {}),
          departureDate: row.departure_date,
          ...(row.return_date ? { returnDate: row.return_date } : {}),
          status: row.status as OrderStatus,
        };
      });
    },
  };
}

/**
 * 注入点：GUIDE_REPOSITORY 只在测试里出现（见 middleware/auth.ts 的 Bindings），
 * 生产走 Supabase PostgREST。
 */
export function guideRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): GuideRepository {
  return environment.GUIDE_REPOSITORY ?? createSupabaseGuideRepository(environment, token);
}
