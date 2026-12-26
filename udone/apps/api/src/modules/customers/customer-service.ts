import type {
  CustomerBirthdayWindow,
  CustomerGender,
  CustomerIdType,
  CustomerSource,
  CustomerTag,
  SortOrder,
} from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestConflictError, createRestClient } from '../../lib/rest-client';
import { sanitizeKeyword } from '../../lib/postgrest';
import { customerBirthdayRanges } from './birthday-filter';
import { loadMemberDisplayNames, toNumber } from '../../lib/member-names';

/**
 * 客户域服务与仓储（R-CUSTOMER-01）。
 *
 * 分层与既有 `organization-service` 一致：
 * - 仓储只做 PostgREST 读写与 snake_case → camelCase 映射，不判断业务；
 * - 服务规则（查重、掩码、标签校验）以纯函数或仓储方法暴露，不依赖 HTTP；
 * - 路由层负责把领域结果/错误映射成 HTTP 状态与共享错误码。
 *
 * 列表一次请求内会发多次查询（客户分页、标签关联、标签、来源），而不是让 PostgREST
 * 做嵌套嵌入：本域外键是 `(source_id, organization_id)` 复合外键，PostgREST 的
 * 关系推断不稳定；显式的 `in.(...)` 批量查询结果可预期，也不会产生 N+1。
 */

const LIST_COLUMNS =
  'id,name,phone,email,source_id,gender,customer_kind,created_by,created_at,updated_at';
// 回收站要显示证件号（截断后），因此比原来多取 id_type / id_number 两列。
const RECYCLE_BIN_COLUMNS = 'id,name,phone,email,source_id,id_type,id_number,created_at,deleted_at';
const DETAIL_COLUMNS =
  'id,name,phone,email,id_type,id_number,birthday,source_id,customer_kind,remark,version,created_by,created_at,updated_at';

const SORT_COLUMNS: Record<string, string> = {
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  name: 'name',
};

/**
 * 单次导出的行数上限。
 *
 * 导出是把「当前筛选下的全部」一次性交给浏览器拼 CSV，所以必须有上限：
 * 没有上限的导出迟早会把一个租户的全量客户塞进一次响应。
 * 超过上限时响应里的 truncated 为 true，前端据此提示「到上限被截断」，
 * 而不是假装文件是完整的（与 orders/order-service 的 EXPORT_MAX_ROWS 同理）。
 */
const EXPORT_MAX_ROWS = 5000;

type CustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  id_type: CustomerIdType | null;
  id_number: string | null;
  birthday: string | null;
  source_id: string | null;
  gender: CustomerGender | null;
  /** 客户类型：同业 / 直客。老数据默认 retail。 */
  customer_kind?: 'peer' | 'retail';
  remark: string | null;
  version: number;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type TagRow = { id: string; name: string; color: string | null };
type SourceRow = { id: string; name: string };

/**
 * 回收站只取列表要用的列。
 *
 * 证件号取来只为显示截断值（核对「删的是谁」），原值仍然只有详情接口给；
 * 生日、备注这类纯详情字段不取。
 */
type DeletedCustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  source_id: string | null;
  id_type: CustomerIdType | null;
  id_number: string | null;
  created_at: string;
  deleted_at: string;
};

/** 来源主数据的完整行，与只取名字的 SourceRow 分开，避免列表接口漏字段。 */
type CustomerSourceRow = {
  id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
  is_active: boolean;
};

const SOURCE_COLUMNS = 'id,parent_id,name,sort_order,is_active';

/** 列表聚合：订单数与已确认收款合计，由 list_customer_metrics 一次批量给出。 */
export interface CustomerMetrics {
  orderCount: number;
  totalSpent: number;
}

export interface CustomerRecord {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  idType?: CustomerIdType;
  idNumber?: string;
  birthday?: string;
  sourceId?: string;
  sourceName?: string;
  /** 客户类型：同业 / 直客。 */
  customerKind?: 'peer' | 'retail';
  tags: CustomerTag[];
  remark?: string;
  gender?: CustomerGender;
  /** 添加人显示名（取不到时为空，前端显示 -）。 */
  createdByName?: string;
  /** 订单数（未删除订单）。 */
  orderCount: number;
  /** 累计消费：已确认收款合计。 */
  totalSpent: number;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerListFilter {
  organizationId: string;
  keyword?: string;
  sourceId?: string;
  tagId?: string;
  /** 客户类型筛选：同业/直客各自的入口按它过滤。 */
  customerKind?: 'peer' | 'retail';
  page: number;
  pageSize: number;
  sort: string;
  order: SortOrder;
  /** 数据范围为 own 的角色（计调员）只能看到自己创建的客户。 */
  ownerUserId?: string;
  /** 生日窗口（本月 / 30 天内），按 `birthday_month_day` 生成列筛。 */
  birthday?: CustomerBirthdayWindow;
}

/**
 * 回收站查询条件。
 *
 * 没有 `sort` / `order`：回收站唯一的合理顺序是「最近删的在前」，
 * 排序写在仓储里，不在契约里开一个只能选一项的白名单。
 */
export interface CustomerRecycleBinFilter {
  organizationId: string;
  keyword?: string;
  page: number;
  pageSize: number;
}

/** 回收站条目：在列表项基础上把 `updatedAt` 换成 `deletedAt`。 */
export interface DeletedCustomerRecord {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  sourceId?: string;
  sourceName?: string;
  /** 证件号原值（只在这里给截断值，原值走详情）。 */
  idNumberMasked?: string;
  tags: CustomerTag[];
  createdAt: string;
  deletedAt: string;
}

/** 导出用的筛选：与列表同一套条件，但没有分页——导出要的是筛选下的全部。 */
export interface CustomerExportFilter {
  organizationId: string;
  keyword?: string;
  /** 生日筛选口径与列表一致：按「月-日」落窗口，服务端算区间。 */
  birthday?: CustomerBirthdayWindow;
  sourceId?: string;
  tagId?: string;
  /** 勾选导出时的客户集合；与 tagId 同时存在时取交集。 */
  customerIds?: string[];
  ownerUserId?: string;
  sort: string;
  order: SortOrder;
}

export interface CustomerExportResult {
  items: CustomerRecord[];
  total: number;
  truncated: boolean;
}

/** 被业务单据挡住、因此没被彻底删除的客户。 */
export interface CustomerPurgeBlocked {
  id: string;
  name: string;
  orderCount: number;
}

export interface CustomerPurgeResult {
  purged: string[];
  blocked: CustomerPurgeBlocked[];
}

/** public.purge_customers 的返回体（snake_case 只出现在这一层）。 */
type PurgeCustomersPayload = {
  purged?: string[];
  blocked?: Array<{ id: string; name: string; order_count: number }>;
};

/** 创建时空值统一落库为 NULL，`null` 与缺失等价（契约层两种情况都允许）。 */
export interface CustomerCreateInput {
  organizationId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  idType?: CustomerIdType | null;
  idNumber?: string | null;
  birthday?: string | null;
  sourceId?: string | null;
  customerKind?: 'peer' | 'retail' | null;
  tagIds?: string[];
  remark?: string | null;
  gender?: CustomerGender | null;
}

/**
 * 更新语义：`undefined` 表示不修改，`null` 表示清空该字段。
 * 没有这个区分，用户填错的手机号或备注就永远删不掉。
 */ export interface CustomerUpdateInput {
  name?: string;
  phone?: string | null;
  email?: string | null;
  idType?: CustomerIdType | null;
  idNumber?: string | null;
  birthday?: string | null;
  sourceId?: string | null;
  customerKind?: 'peer' | 'retail' | null;
  tagIds?: string[];
  remark?: string | null;
  gender?: CustomerGender | null;
}

/**
 * 层级非法：目标父级不存在、父级本身不是根（来源只有两级），
 * 或者这一条自己还带着子来源 —— 三种都会把页面上的树画成看不懂的样子。
 */
export class CustomerSourceParentInvalidError extends Error {
  constructor(readonly reason: 'parent_not_found' | 'parent_not_root' | 'has_children') {
    super(`Customer source cannot be moved: ${reason}`);
    this.name = 'CustomerSourceParentInvalidError';
  }
}

/** 移动层级会形成环（把自己挂到自己或自己的后代下面）。 */
export class CustomerSourceCycleError extends Error {
  constructor() {
    super('Customer source hierarchy would form a cycle');
    this.name = 'CustomerSourceCycleError';
  }
}

export interface CustomerSourceCreateInput {
  organizationId: string;
  name: string;
  parentId?: string | null;
  sortOrder?: number;
}

/**
 * 与客户更新同一套语义：`undefined` 不改，`null` 表示移到根层级。
 *
 * `parentId` 允许修改（页面上的「移动层级」），但必须先过 `assertSourceMove`：
 * 自引用、父级不是根、自己带着子来源、以及链上回到自己，都按 400 拒绝。
 */
export interface CustomerSourceUpdateInput {
  name?: string;
  parentId?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface CustomerRepository {
  list(filter: CustomerListFilter): Promise<{ items: CustomerRecord[]; total: number }>;
  /**
   * 导出「当前筛选下的全部客户」（不分页，但有上限）。
   *
   * 与 `list` 共用同一份筛选参数，差别只有分页与 truncated 的判定：
   * 两处各写一份筛选，早晚会出现「列表 12 条、导出 40 条」这种最难解释的偏差。
   */
  exportRows(filter: CustomerExportFilter): Promise<CustomerExportResult>;
  /**
   * 回收站列表（只看已软删除的）。
   *
   * 与 `list` 分开而不是加一个 `includeDeleted` 开关：两个查询的可见性由**不同 RLS 策略**
   * 授权（`customers_select_scoped` 要求 `deleted_at IS NULL`，`customers_select_restorable`
   * 只认 `customer.restore`），合并成一个方法就等于在仓储层做权限分流。
   */
  listDeleted(
    filter: CustomerRecycleBinFilter,
  ): Promise<{ items: DeletedCustomerRecord[]; total: number }>;
  findById(organizationId: string, customerId: string): Promise<CustomerRecord | null>;
  findDuplicatesByPhone(organizationId: string, phone: string): Promise<CustomerRecord[]>;
  create(input: CustomerCreateInput): Promise<CustomerRecord>;
  update(
    organizationId: string,
    customerId: string,
    expectedVersion: number,
    patch: CustomerUpdateInput,
  ): Promise<CustomerRecord | null>;
  softDelete(organizationId: string, customerId: string, actorId: string): Promise<boolean>;
  /** 从回收站恢复；返回 false 表示该 ID 不在回收站里（没删过或不存在）。 */
  restore(organizationId: string, customerId: string): Promise<boolean>;
  /**
   * 彻底删除回收站里的客户。
   *
   * 只有已软删除的客户能被物理删除；被订单引用时**整批拒绝**并返回被挡住的客户，
   * 一条都不删（半成功会让用户分不清哪些真的删掉了）。
   * 两者都为空表示这批 ID 一个都不在回收站里。
   */
  purge(organizationId: string, customerIds: string[]): Promise<CustomerPurgeResult>;
  assertTagsBelongToOrganization(organizationId: string, tagIds: string[]): Promise<void>;
  listTags(organizationId: string): Promise<CustomerTag[]>;
  /** 来源主数据：扁平列表（前端按 parentId 分组）。默认只返回启用的，管理场景要全量。 */
  listSources(organizationId: string, includeInactive?: boolean): Promise<CustomerSource[]>;
  createSource(input: CustomerSourceCreateInput): Promise<CustomerSource>;
  updateSource(
    organizationId: string,
    sourceId: string,
    patch: CustomerSourceUpdateInput,
  ): Promise<CustomerSource | null>;
  /** `in_use` 表示被客户或子来源引用，外键挡住了删除。 */
  deleteSource(
    organizationId: string,
    sourceId: string,
  ): Promise<'deleted' | 'not_found' | 'in_use'>;
  createTag(organizationId: string, name: string, color?: string): Promise<CustomerTag>;
  updateTag(
    organizationId: string,
    tagId: string,
    patch: CustomerTagUpdateInput,
  ): Promise<CustomerTag | null>;
  /** `in_use` 表示仍有客户挂着这个标签，外键挡住了删除。 */
  deleteTag(organizationId: string, tagId: string): Promise<'deleted' | 'not_found' | 'in_use'>;
  /**
   * 批量加/去标签，返回受影响（可见且未删除）的客户 ID。
   *
   * 有任何一个客户读不到就整批失败（`CustomerBatchScopeError`），**不写任何一行**：
   * 部分成功会让用户看到「有的打了有的没打」却不知道差在哪，重试又会重复打标。
   */
  batchTag(input: CustomerBatchTagInput): Promise<string[]>;
}

export interface CustomerTagUpdateInput {
  name?: string;
  /** `null` 表示清空颜色；`undefined` 表示不改。 */
  color?: string | null;
}

export interface CustomerBatchTagInput {
  organizationId: string;
  customerIds: string[];
  addTagIds?: string[];
  removeTagIds?: string[];
}

/** 标签不存在或不属于当前组织，按校验错误处理而不是静默丢弃。 */
export class CustomerTagInvalidError extends Error {
  constructor(readonly tagIds: string[]) {
    super('One or more tags do not belong to this organization');
    this.name = 'CustomerTagInvalidError';
  }
}

export class CustomerTagConflictError extends Error {
  constructor() {
    super('A tag with this name already exists');
    this.name = 'CustomerTagConflictError';
  }
}

/**
 * 批量打标时给定的客户里有读不到的（不存在、已删除、或超出本人数据范围）。
 *
 * 单独定义一个错误而不是返回「部分成功」：这三种原因对外都只能是 404，
 * 区分它们等于告诉调用方某个 ID 是否存在，而那个 ID 本来就读不到。
 */
export class CustomerBatchScopeError extends Error {
  constructor(readonly customerIds: string[]) {
    super('One or more customers are not available');
    this.name = 'CustomerBatchScopeError';
  }
}

/** 同一层级里已有同名来源。根来源与子来源各有独立唯一索引，互不干扰。 */
export class CustomerSourceConflictError extends Error {
  constructor() {
    super('A source with this name already exists at this level');
    this.name = 'CustomerSourceConflictError';
  }
}

/**
 * 客户写入时的唯一约束冲突。
 *
 * 手机号刻意**不唯一**（同号只做重复提示，R-CUSTOMER-01），因此这里不能叫
 * `CustomerPhoneConflictError`——真正会撞的是标签关联主键这类约束，笼统按冲突处理。
 */
export class CustomerConflictError extends Error {
  constructor() {
    super('The customer conflicts with an existing record');
    this.name = 'CustomerConflictError';
  }
}

/* ------------------------------------------------------------------ 掩码 */

/** 只保留前 3 位与后 4 位；不足 7 位时整体打码，避免拼出原值。 */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 0) return '';
  if (digits.length < 7) return '*'.repeat(digits.length);
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***${domain}`;
}

/** 证件号只露首尾各 2 位，中间按长度打码。 */
export function maskIdNumber(value: string): string {
  if (value.length <= 4) return '*'.repeat(value.length);
  return `${value.slice(0, 2)}${'*'.repeat(Math.max(value.length - 4, 2))}${value.slice(-2)}`;
}

/**
 * 关键字清洗见 `lib/postgrest`。这里保留同名导出，是因为本模块的单元测试
 * 直接引用它；实现只有一份，行为不会分叉。
 */
export { sanitizeKeyword } from '../../lib/postgrest';

/* -------------------------------------------------------------- 行映射 */

function optional(value: string | null): string | undefined {
  return value === null || value === '' ? undefined : value;
}

function toRecord(
  row: CustomerRow,
  tags: CustomerTag[],
  sourceName?: string,
  metrics?: CustomerMetrics,
  createdByName?: string,
): CustomerRecord {
  return {
    id: row.id,
    name: row.name,
    phone: optional(row.phone),
    email: optional(row.email),
    idType: row.id_type ?? undefined,
    idNumber: optional(row.id_number),
    birthday: optional(row.birthday),
    sourceId: row.source_id ?? undefined,
    sourceName,
    customerKind: row.customer_kind ?? undefined,
    tags,
    remark: optional(row.remark),
    gender: row.gender ?? undefined,
    createdByName,
    orderCount: metrics?.orderCount ?? 0,
    totalSpent: metrics?.totalSpent ?? 0,
    version: row.version,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTag(row: TagRow): CustomerTag {
  return { id: row.id, name: row.name, color: row.color ?? undefined };
}

function toSource(row: CustomerSourceRow): CustomerSource {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    sortOrder: row.sort_order,
    isActive: row.is_active,
  };
}

function inList(values: string[]): string {
  return `in.(${values.map((value) => encodeURIComponent(value)).join(',')})`;
}

/* --------------------------------------------------------------- 仓储 */

/**
 * 移动层级的前置校验（纯函数，便于单测覆盖四条规则）。
 *
 * 规则（来源只有两级，父级必须是根）：
 * 1. 父级不能是自己 —— 自引用；
 * 2. 父级必须存在且是根 —— 否则会出现三级；
 * 3. 自己不能带着子来源搬走 —— 子来源会随之变成三级；
 * 4. 沿 parent 链上溯不能回到自己 —— 环。
 * 第 4 条在当前数据结构下已被第 2 条挡住，但它写在这里是为了将来放开多级时仍然成立。
 */
export function validateSourceMove(
  links: Array<{ id: string; parent_id: string | null }>,
  sourceId: string,
  parentId: string,
): void {
  if (parentId === sourceId) throw new CustomerSourceCycleError();
  const parent = links.find((link) => link.id === parentId);
  if (!parent) throw new CustomerSourceParentInvalidError('parent_not_found');

  // 先判环，再判层级：数据一旦已经被写成环，「父级不是根」也会成立，
  // 但那是环的后果而不是原因，报环更能说明问题。
  const seen = new Set<string>();
  let cursor: string | null = parentId;
  while (cursor) {
    if (cursor === sourceId || seen.has(cursor)) throw new CustomerSourceCycleError();
    seen.add(cursor);
    cursor = links.find((link) => link.id === cursor)?.parent_id ?? null;
  }

  if (parent.parent_id !== null) throw new CustomerSourceParentInvalidError('parent_not_root');
  if (links.some((link) => link.parent_id === sourceId)) {
    throw new CustomerSourceParentInvalidError('has_children');
  }
}

/**
 * 客户列表聚合（订单数 / 已确认收款合计）。
 *
 * 抽成模块级函数是为了能单测「RPC 返回 → 数值字段」的映射：
 * numeric 经 JSON 过来可能是字符串，漏了 toNumber 就会在页面上显示成 "12.00"。
 */
export async function loadCustomerMetricsFor(
  client: Pick<ReturnType<typeof createRestClient>, 'rest'>,
  organizationId: string,
  customerIds: string[],
): Promise<Map<string, CustomerMetrics>> {
  const metrics = new Map<string, CustomerMetrics>();
  if (customerIds.length === 0) return metrics;
  const rows = await client.rest<unknown>('rpc/list_customer_metrics', {
    method: 'POST',
    organizationId,
    body: { p_customer_ids: customerIds },
  });
  // PostgREST 对 setof 的返回可能是数组，单行时也可能是对象。
  const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  for (const row of list) {
    const id = typeof row.customer_id === 'string' ? row.customer_id : null;
    if (!id) continue;
    metrics.set(id, {
      orderCount: toNumber(row.order_count),
      totalSpent: toNumber(row.total_spent),
    });
  }
  return metrics;
}

/** 单测入口：row → 契约类型 的纯映射（新增列都在这里，见 *_metrics.test.ts）。 */
export { toRecord as mapCustomerRow };

export function createSupabaseCustomerRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): CustomerRepository {
  const client = createRestClient(environment, token);

  async function loadTags(
    organizationId: string,
    customerIds: string[],
  ): Promise<Map<string, CustomerTag[]>> {
    const result = new Map<string, CustomerTag[]>();
    // 唯一两个调用点（decorate 与 listDeleted）都在 rows 为空时提前返回，ids 不可能为空。
    /* v8 ignore next 1 */
    if (customerIds.length === 0) return result;

    const links = await client.rest<Array<{ customer_id: string; tag_id: string }>>(
      `customer_tag_links?organization_id=eq.${encodeURIComponent(organizationId)}&customer_id=${inList(customerIds)}&select=customer_id,tag_id`,
      { organizationId },
    );
    if (links.length === 0) return result;

    const tagIds = [...new Set(links.map((link) => link.tag_id))];
    const tags = await client.rest<TagRow[]>(
      `customer_tags?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(tagIds)}&select=id,name,color`,
      { organizationId },
    );
    const byId = new Map(tags.map((tag) => [tag.id, toTag(tag)]));

    for (const link of links) {
      const tag = byId.get(link.tag_id);
      if (!tag) continue;
      const bucket = result.get(link.customer_id) ?? [];
      bucket.push(tag);
      result.set(link.customer_id, bucket);
    }
    return result;
  }

  async function loadSourceNames(
    organizationId: string,
    rows: Array<{ source_id: string | null }>,
  ): Promise<Map<string, string>> {
    const sourceIds = [
      ...new Set(rows.map((row) => row.source_id).filter((id): id is string => !!id)),
    ];
    if (sourceIds.length === 0) return new Map();
    const sources = await client.rest<SourceRow[]>(
      `customer_sources?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(sourceIds)}&select=id,name`,
      { organizationId },
    );
    return new Map(sources.map((source) => [source.id, source.name]));
  }

  /**
   * 列表的聚合字段（订单数 / 累计消费）。
   *
   * 单独一次 RPC 批量取，而不是给每个客户发一次查询：一页 20 行就是 40 次往返。
   * RPC 走 search_path='' 的 SECURITY DEFINER 函数，组织边界在函数里判。
   */
  function loadCustomerMetrics(
    organizationId: string,
    customerIds: string[],
  ): Promise<Map<string, CustomerMetrics>> {
    return loadCustomerMetricsFor(client, organizationId, customerIds);
  }

  async function decorate(organizationId: string, rows: CustomerRow[]): Promise<CustomerRecord[]> {
    if (rows.length === 0) return [];
    const customerIds = rows.map((row) => row.id);
    const [tags, sources, metrics, names] = await Promise.all([
      loadTags(organizationId, customerIds),
      loadSourceNames(organizationId, rows),
      loadCustomerMetrics(organizationId, customerIds),
      loadMemberDisplayNames(
        client,
        organizationId,
        rows.map((row) => row.created_by),
      ),
    ]);
    return rows.map((row) =>
      toRecord(
        row,
        tags.get(row.id) ?? [],
        row.source_id ? sources.get(row.source_id) : undefined,
        metrics.get(row.id),
        names.get(row.created_by),
      ),
    );
  }

  async function replaceTags(
    organizationId: string,
    customerId: string,
    tagIds: string[],
  ): Promise<void> {
    await client.rest<void>(
      `customer_tag_links?organization_id=eq.${encodeURIComponent(organizationId)}&customer_id=eq.${encodeURIComponent(customerId)}`,
      { method: 'DELETE', organizationId },
    );
    if (tagIds.length === 0) return;
    await client.rest<void>('customer_tag_links', {
      method: 'POST',
      organizationId,
      headers: { Prefer: 'return=minimal' },
      body: tagIds.map((tagId) => ({
        customer_id: customerId,
        tag_id: tagId,
        organization_id: organizationId,
      })),
    });
  }

  async function findById(
    organizationId: string,
    customerId: string,
  ): Promise<CustomerRecord | null> {
    const rows = await client.rest<CustomerRow[]>(
      `customers?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(customerId)}&deleted_at=is.null&select=${DETAIL_COLUMNS}&limit=1`,
      { organizationId },
    );
    const row = rows[0];
    if (!row) return null;
    const [decorated] = await decorate(organizationId, [row]);
    // decorate 对单行入参必然返回长度为 1 的数组，decorated 恒为定义值。
    /* v8 ignore next 1 */
    return decorated ?? null;
  }

  /**
   * 列表与导出共用的筛选参数。
   *
   * 抽出来是因为「导出必须和列表同一套筛选」不能靠两处手写保持一致。
   * 返回的 empty 表示筛选条件互斥（标签下没有客户、勾选与标签没有交集），
   * 调用方直接回空结果，不必再去问数据库。
   */
  async function buildFilterParameters(filter: {
    organizationId: string;
    keyword?: string;
    sourceId?: string;
    tagId?: string;
    customerIds?: string[];
    ownerUserId?: string;
    birthday?: CustomerBirthdayWindow;
    customerKind?: 'peer' | 'retail';
  }): Promise<{ query: URLSearchParams; empty: boolean }> {
    const query = new URLSearchParams();
    query.set('organization_id', `eq.${filter.organizationId}`);
    query.set('deleted_at', 'is.null');
    if (filter.ownerUserId) query.set('created_by', `eq.${filter.ownerUserId}`);
    if (filter.sourceId) query.set('source_id', `eq.${filter.sourceId}`);
    // 客户类型：同业/直客各自的入口按它过滤。
    if (filter.customerKind) query.set('customer_kind', `eq.${filter.customerKind}`);

    // 关键词与生日窗口都是「或组」：PostgREST 的一个 `or=` 只能表达一组并列条件，
    // 两组同时存在时必须收进 `and=(or(...),or(...))`，否则后者会覆盖前者（静默丢筛选）。
    const orGroups: string[] = [];
    const keyword = filter.keyword ? sanitizeKeyword(filter.keyword) : '';
    if (keyword) {
      const pattern = `*${keyword}*`;
      orGroups.push(`(name.ilike.${pattern},phone.ilike.${pattern},remark.ilike.${pattern})`);
    }
    if (filter.birthday) {
      const ranges = customerBirthdayRanges(filter.birthday, new Date());
      // 单个区间内部是「与」，区间之间是「或」：跨年的窗口有两段，写成扁平列表会变成永远为真。
      orGroups.push(
        `(${ranges
          .map(
            (range) =>
              `and(birthday_month_day.gte.${range.from},birthday_month_day.lte.${range.to})`,
          )
          .join(',')})`,
      );
    }
    if (orGroups.length === 1) query.set('or', orGroups[0]!);
    if (orGroups.length > 1) query.set('and', `(${orGroups.join(',')})`);

    // PostgREST 的 `id=in.(...)` 只能表达一次「属于这个集合」，所以标签筛选与勾选导出的
    // 交集必须先在应用层算好：同时写两遍 id 条件只会让后者覆盖前者。
    let scopedIds: string[] | null = null;
    if (filter.tagId) {
      const links = await client.rest<Array<{ customer_id: string }>>(
        `customer_tag_links?organization_id=eq.${encodeURIComponent(filter.organizationId)}&tag_id=eq.${encodeURIComponent(filter.tagId)}&select=customer_id`,
        { organizationId: filter.organizationId },
      );
      scopedIds = links.map((link) => link.customer_id);
      if (scopedIds.length === 0) return { query, empty: true };
    }
    if (filter.customerIds && filter.customerIds.length > 0) {
      const requested = new Set(filter.customerIds);
      scopedIds = scopedIds === null ? [...requested] : scopedIds.filter((id) => requested.has(id));
      if (scopedIds.length === 0) return { query, empty: true };
    }
    if (scopedIds) query.set('id', inList(scopedIds));

    return { query, empty: false };
  }

  async function list(
    filter: CustomerListFilter,
  ): Promise<{ items: CustomerRecord[]; total: number }> {
    const { query, empty } = await buildFilterParameters(filter);
    if (empty) return { items: [], total: 0 };
    query.set('select', LIST_COLUMNS);
    query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'created_at'}.${filter.order}`);
    query.set('limit', String(filter.pageSize));
    query.set('offset', String((filter.page - 1) * filter.pageSize));

    const page = await client.restPage<CustomerRow>(`customers?${query.toString()}`, {
      organizationId: filter.organizationId,
    });
    return { items: await decorate(filter.organizationId, page.rows), total: page.total };
  }

  /**
   * 导出：筛选与列表完全一致，只是不分页、改用上限。
   *
   * truncated 在这里算而不是交给前端：前端只有 items 与 total 两个数字，
   * 而「到上限被截断」与「刚好导出完」在 total 大于 items.length 时看起来一样。
   */
  async function exportRows(filter: CustomerExportFilter): Promise<CustomerExportResult> {
    const { query, empty } = await buildFilterParameters(filter);
    if (empty) return { items: [], total: 0, truncated: false };
    query.set('select', LIST_COLUMNS);
    query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'created_at'}.${filter.order}`);
    query.set('limit', String(EXPORT_MAX_ROWS));
    // 导出永远从第一行开始：带上分页偏移会导出一份「从第 3 页开始」的文件。
    query.set('offset', '0');

    const page = await client.restPage<CustomerRow>(`customers?${query.toString()}`, {
      organizationId: filter.organizationId,
    });
    const items = await decorate(filter.organizationId, page.rows);
    return { items, total: page.total, truncated: page.total > items.length };
  }

  /**
   * 回收站列表。
   *
   * `deleted_at=not.is.null` 是这条查询的全部语义：能看见这些行靠的是
   * `customers_select_restorable` 策略（要求 `customer.restore`），
   * 仓储层不再做权限判断——权限只在路由与服务端函数里判一次。
   */
  async function listDeleted(
    filter: CustomerRecycleBinFilter,
  ): Promise<{ items: DeletedCustomerRecord[]; total: number }> {
    const query = new URLSearchParams();
    query.set('organization_id', `eq.${filter.organizationId}`);
    query.set('deleted_at', 'not.is.null');
    query.set('select', RECYCLE_BIN_COLUMNS);
    query.set('order', 'deleted_at.desc');
    query.set('limit', String(filter.pageSize));
    query.set('offset', String((filter.page - 1) * filter.pageSize));

    const keyword = filter.keyword ? sanitizeKeyword(filter.keyword) : '';
    if (keyword) {
      const pattern = `*${keyword}*`;
      query.set('or', `(name.ilike.${pattern},phone.ilike.${pattern})`);
    }

    const page = await client.restPage<DeletedCustomerRow>(`customers?${query.toString()}`, {
      organizationId: filter.organizationId,
    });
    if (page.rows.length === 0) return { items: [], total: page.total };

    const [tags, sources] = await Promise.all([
      loadTags(
        filter.organizationId,
        page.rows.map((row) => row.id),
      ),
      loadSourceNames(filter.organizationId, page.rows),
    ]);
    const items = page.rows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: optional(row.phone),
      email: optional(row.email),
      sourceId: row.source_id ?? undefined,
      sourceName: row.source_id ? sources.get(row.source_id) : undefined,
      // 回收站只回截断值：原值需要 customer.sensitive.read，而这条路由要的是 customer.restore。
      idNumberMasked: row.id_number ? maskIdNumber(row.id_number) : undefined,
      tags: tags.get(row.id) ?? [],
      createdAt: row.created_at,
      deletedAt: row.deleted_at,
    }));
    return { items, total: page.total };
  }

  async function create(input: CustomerCreateInput): Promise<CustomerRecord> {
    let newId: string | null;
    try {
      newId = await client.rest<string | null>('rpc/create_customer_with_tags', {
        method: 'POST',
        organizationId: input.organizationId,
        body: {
          requested_name: input.name,
          requested_tag_ids: input.tagIds ?? [],
          requested_phone: input.phone ?? null,
          requested_email: input.email ?? null,
          requested_id_type: input.idType ?? null,
          requested_id_number: input.idNumber ?? null,
          requested_birthday: input.birthday ?? null,
          requested_source_id: input.sourceId ?? null,
          requested_remark: input.remark ?? null,
        },
      });
    } catch (cause) {
      if (cause instanceof RestConflictError) throw new CustomerConflictError();
      throw cause;
    }
    if (!newId) throw new Error('Customer creation returned no identifier');
    // create_customer_with_tags 的参数里没有 gender（它还要管标签事务，不动它）；
    // 性别用一次定向 PATCH 补上，只有真的填了性别时才多发这一次请求。
    if (input.gender !== undefined && input.gender !== null) {
      await client.rest<void>(
        `customers?organization_id=eq.${encodeURIComponent(input.organizationId)}&id=eq.${encodeURIComponent(newId)}`,
        {
          method: 'PATCH',
          organizationId: input.organizationId,
          headers: { Prefer: 'return=minimal' },
          body: { gender: input.gender },
        },
      );
    }
    // 同理：客户类型（customer_kind）也不在 create_customer_with_tags 的参数里，
    // 用一次定向 PATCH 补上。表上有默认值 retail，所以只有显式传了 peer 才写。
    if (input.customerKind !== undefined && input.customerKind !== null) {
      await client.rest<void>(
        `customers?organization_id=eq.${encodeURIComponent(input.organizationId)}&id=eq.${encodeURIComponent(newId)}`,
        {
          method: 'PATCH',
          organizationId: input.organizationId,
          headers: { Prefer: 'return=minimal' },
          body: { customer_kind: input.customerKind },
        },
      );
    }
    const created = await findById(input.organizationId, newId);
    if (!created) throw new Error('Created customer could not be read back');
    return created;
  }

  async function update(
    organizationId: string,
    customerId: string,
    expectedVersion: number,
    patch: CustomerUpdateInput,
  ): Promise<CustomerRecord | null> {
    const body: Record<string, unknown> = {
      version: expectedVersion + 1,
      updated_at: new Date().toISOString(),
    };
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.phone !== undefined) body.phone = patch.phone;
    if (patch.email !== undefined) body.email = patch.email;
    if (patch.idType !== undefined) body.id_type = patch.idType;
    if (patch.idNumber !== undefined) body.id_number = patch.idNumber;
    if (patch.birthday !== undefined) body.birthday = patch.birthday;
    if (patch.sourceId !== undefined) body.source_id = patch.sourceId;
    if (patch.customerKind !== undefined) body.customer_kind = patch.customerKind;
    if (patch.remark !== undefined) body.remark = patch.remark;
    if (patch.gender !== undefined) body.gender = patch.gender;

    // 乐观锁靠筛选条件实现：版本不符时 PostgREST 匹配不到行并返回空数组，
    // 因此不需要额外的事务或行锁。
    const rows = await client.rest<CustomerRow[]>(
      `customers?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(customerId)}&version=eq.${expectedVersion}&deleted_at=is.null&select=${DETAIL_COLUMNS}`,
      {
        method: 'PATCH',
        organizationId,
        headers: { Prefer: 'return=representation' },
        body,
      },
    );
    if (rows.length === 0) return null;
    if (patch.tagIds !== undefined) {
      await replaceTags(organizationId, customerId, patch.tagIds);
    }
    const [decorated] = await decorate(organizationId, rows);
    // rows 非空（上一行已判空）→ decorate 必返回同长度数组，decorated 恒为定义值。
    /* v8 ignore next 1 */
    return decorated ?? null;
  }

  async function softDelete(
    organizationId: string,
    customerId: string,
    actorId: string,
  ): Promise<boolean> {
    const target = `customers?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(customerId)}&deleted_at=is.null`;

    // 先确认存在，再提交删除。
    // 不能用 `Prefer: return=representation` 的返回行数判断成功：SELECT 策略会隐藏
    // 已软删除的行，于是 UPDATE 把 deleted_at 置上之后，RETURNING 拿到 0 行，
    // 删除明明成功却会被当成「客户不存在」而回 404。
    const existing = await client.rest<Array<{ id: string }>>(`${target}&select=id&limit=1`, {
      organizationId,
    });
    if (existing.length === 0) return false;

    await client.rest(`${target}`, {
      method: 'PATCH',
      organizationId,
      // 显式 return=minimal：不依赖 PostgREST 的返回体，也就不受读策略影响。
      headers: { Prefer: 'return=minimal' },
      body: {
        deleted_at: new Date().toISOString(),
        deleted_by: actorId,
        updated_at: new Date().toISOString(),
      },
    });
    return true;
  }

  /**
   * 从回收站恢复。
   *
   * 走 RPC 而不是像 softDelete 那样直接 PATCH：已删除的行被 SELECT 策略隐藏，
   * 直接 PATCH 连自己刚删的那一行都看不见；而 restore_customer 是 SECURITY DEFINER，
   * 权限判定在函数内部（customer.restore），绕开「看不见就读不到」的死结。
   */
  async function restore(organizationId: string, customerId: string): Promise<boolean> {
    const restoredId = await client.rest<string | null>('rpc/restore_customer', {
      method: 'POST',
      organizationId,
      body: { requested_customer_id: customerId },
    });
    return Boolean(restoredId);
  }

  /**
   * 彻底删除回收站里的客户。
   *
   * 走 RPC 而不是在仓储层拼 SELECT + DELETE：已删除的行被 SELECT 策略隐藏
   * （与 restore 同一个死结），而「只有回收站里的客户能删」「被订单引用就整批拒绝」
   * 这两条判定必须和 DELETE 在同一事务里做，否则中间插入的订单会让删除直接撞外键。
   * 权限（customer.restore + settings.manage）在 SECURITY DEFINER 函数内部再判一次。
   */
  async function purge(
    organizationId: string,
    customerIds: string[],
  ): Promise<CustomerPurgeResult> {
    const unique = [...new Set(customerIds)];
    const payload = await client.rest<PurgeCustomersPayload | null>('rpc/purge_customers', {
      method: 'POST',
      organizationId,
      body: { requested_customer_ids: unique },
    });
    return {
      purged: payload?.purged ?? [],
      blocked: (payload?.blocked ?? []).map((row) => ({
        id: row.id,
        name: row.name,
        orderCount: row.order_count,
      })),
    };
  }

  async function assertTagsBelongToOrganization(
    organizationId: string,
    tagIds: string[],
  ): Promise<void> {
    if (tagIds.length === 0) return;
    const unique = [...new Set(tagIds)];
    const rows = await client.rest<Array<{ id: string }>>(
      `customer_tags?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(unique)}&select=id`,
      { organizationId },
    );
    const found = new Set(rows.map((row) => row.id));
    const missing = unique.filter((id) => !found.has(id));
    if (missing.length > 0) throw new CustomerTagInvalidError(missing);
  }

  async function listTags(organizationId: string): Promise<CustomerTag[]> {
    const rows = await client.rest<TagRow[]>(
      `customer_tags?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,name,color&order=name.asc`,
      { organizationId },
    );
    return rows.map(toTag);
  }

  async function createTag(
    organizationId: string,
    name: string,
    color?: string,
  ): Promise<CustomerTag> {
    try {
      const rows = await client.rest<TagRow[]>('customer_tags', {
        method: 'POST',
        organizationId,
        headers: { Prefer: 'return=representation' },
        body: { organization_id: organizationId, name, color: color ?? null },
      });
      const row = rows[0];
      if (!row) throw new Error('Customer tag creation returned no row');
      return toTag(row);
    } catch (cause) {
      if (cause instanceof RestConflictError) throw new CustomerTagConflictError();
      throw cause;
    }
  }

  /* ----------------------------------------------------- 来源主数据 */

  async function listSources(
    organizationId: string,
    includeInactive = false,
  ): Promise<CustomerSource[]> {
    // 排序放在库里：根按 sort_order，子也按 sort_order；前端只负责按 parentId 分组。
    const filters = `organization_id=eq.${encodeURIComponent(organizationId)}${
      includeInactive ? '' : '&is_active=is.true'
    }`;
    const rows = await client.rest<CustomerSourceRow[]>(
      `customer_sources?${filters}&select=${SOURCE_COLUMNS}&order=sort_order.asc,name.asc`,
      { organizationId },
    );
    return rows.map(toSource);
  }

  async function createSource(input: CustomerSourceCreateInput): Promise<CustomerSource> {
    try {
      const rows = await client.rest<CustomerSourceRow[]>('customer_sources', {
        method: 'POST',
        organizationId: input.organizationId,
        headers: { Prefer: 'return=representation' },
        body: {
          organization_id: input.organizationId,
          parent_id: input.parentId ?? null,
          name: input.name,
          sort_order: input.sortOrder ?? 0,
        },
      });
      const row = rows[0];
      if (!row) throw new Error('Customer source creation returned no row');
      return toSource(row);
    } catch (cause) {
      // 唯一索引是「根按组织、子按父」两级，撞名只可能是同一层级内重名。
      if (cause instanceof RestConflictError) throw new CustomerSourceConflictError();
      throw cause;
    }
  }

  /** 只取 id / parent_id 的全量层级，用来做移动校验（数据量是「几十条」，一次读完最省事）。 */
  async function loadSourceLinks(
    organizationId: string,
  ): Promise<Array<{ id: string; parent_id: string | null }>> {
    return client.rest<Array<{ id: string; parent_id: string | null }>>(
      `customer_sources?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,parent_id`,
      { organizationId },
    );
  }

  /**
   * 移动层级的前置校验。
   *
   * 规则（来源只有两级，父级必须是根）：
   * 1. 父级不能是自己 —— 自引用；
   * 2. 父级必须存在且是根 —— 否则会出现三级；
   * 3. 自己不能带着子来源搬走 —— 子来源会随之变成三级；
   * 4. 沿 parent 链上溯不能回到自己 —— 环。
   * 第 4 条在当前数据结构下已被第 2 条挡住，但它写在这里是为了将来放开多级时仍然成立。
   */
  async function assertSourceMove(
    organizationId: string,
    sourceId: string,
    parentId: string,
  ): Promise<void> {
    validateSourceMove(await loadSourceLinks(organizationId), sourceId, parentId);
  }

  async function updateSource(
    organizationId: string,
    sourceId: string,
    patch: CustomerSourceUpdateInput,
  ): Promise<CustomerSource | null> {
    const body: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.sortOrder !== undefined) body.sort_order = patch.sortOrder;
    if (patch.isActive !== undefined) body.is_active = patch.isActive;
    if (patch.parentId !== undefined) {
      if (patch.parentId !== null) await assertSourceMove(organizationId, sourceId, patch.parentId);
      body.parent_id = patch.parentId;
    }

    try {
      const rows = await client.rest<CustomerSourceRow[]>(
        `customer_sources?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(sourceId)}`,
        {
          method: 'PATCH',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body,
        },
      );
      const row = rows[0];
      return row ? toSource(row) : null;
    } catch (cause) {
      if (cause instanceof RestConflictError) throw new CustomerSourceConflictError();
      throw cause;
    }
  }

  async function deleteSource(
    organizationId: string,
    sourceId: string,
  ): Promise<'deleted' | 'not_found' | 'in_use'> {
    try {
      const rows = await client.rest<Array<{ id: string }>>(
        `customer_sources?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(sourceId)}`,
        {
          method: 'DELETE',
          organizationId,
          headers: { Prefer: 'return=representation' },
        },
      );
      return rows.length > 0 ? 'deleted' : 'not_found';
    } catch (cause) {
      // 外键是 RESTRICT：被客户引用、或下面还有子来源，都会以 23503 冲突回来。
      if (cause instanceof RestConflictError) return 'in_use';
      throw cause;
    }
  }

  /* ----------------------------------------------------- 标签管理 */

  async function updateTag(
    organizationId: string,
    tagId: string,
    patch: CustomerTagUpdateInput,
  ): Promise<CustomerTag | null> {
    const body: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.color !== undefined) body.color = patch.color;

    try {
      const rows = await client.rest<TagRow[]>(
        `customer_tags?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(tagId)}`,
        {
          method: 'PATCH',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body,
        },
      );
      const row = rows[0];
      return row ? toTag(row) : null;
    } catch (cause) {
      // 唯一索引是 (organization_id, name)：改名撞名与新建撞名是同一种冲突。
      if (cause instanceof RestConflictError) throw new CustomerTagConflictError();
      throw cause;
    }
  }

  async function deleteTag(
    organizationId: string,
    tagId: string,
  ): Promise<'deleted' | 'not_found' | 'in_use'> {
    try {
      const rows = await client.rest<Array<{ id: string }>>(
        `customer_tags?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(tagId)}`,
        {
          method: 'DELETE',
          organizationId,
          headers: { Prefer: 'return=representation' },
        },
      );
      return rows.length > 0 ? 'deleted' : 'not_found';
    } catch (cause) {
      // customer_tag_links.tag_id 是 RESTRICT：还有客户挂这个标签就以 23503 回来。
      if (cause instanceof RestConflictError) return 'in_use';
      throw cause;
    }
  }

  async function batchTag(input: CustomerBatchTagInput): Promise<string[]> {
    const unique = [...new Set(input.customerIds)];
    // 先按可见性回读一遍 ID：RLS 对 data scope = own 的角色只放行本人的客户，
    // 而 customer_tag_links 的写策略不检查客户可见性。不回读就能给别人的客户打标。
    const visible = await client.rest<Array<{ id: string }>>(
      `customers?organization_id=eq.${encodeURIComponent(input.organizationId)}&id=${inList(unique)}&deleted_at=is.null&select=id`,
      { organizationId: input.organizationId },
    );
    const visibleIds = visible.map((row) => row.id);
    const found = new Set(visibleIds);
    const missing = unique.filter((id) => !found.has(id));
    // 校验必须在写入之前：任何一个客户读不到就整批不动，避免留下部分打标的中间态。
    if (missing.length > 0) throw new CustomerBatchScopeError(missing);
    if (visibleIds.length === 0) return [];

    const addTagIds = [...new Set(input.addTagIds ?? [])];
    const removeTagIds = [...new Set(input.removeTagIds ?? [])];

    if (removeTagIds.length > 0) {
      await client.rest<void>(
        `customer_tag_links?organization_id=eq.${encodeURIComponent(input.organizationId)}&customer_id=${inList(visibleIds)}&tag_id=${inList(removeTagIds)}`,
        {
          method: 'DELETE',
          organizationId: input.organizationId,
          headers: { Prefer: 'return=minimal' },
        },
      );
    }
    if (addTagIds.length > 0) {
      // `on_conflict` 要写全主键列：PostgREST 靠它决定 `ON CONFLICT (...)` 的目标，
      // 只给 `resolution=ignore-duplicates` 时目标由服务端推断，换版本可能变成 400。
      await client.rest<void>('customer_tag_links?on_conflict=customer_id,tag_id', {
        method: 'POST',
        organizationId: input.organizationId,
        // 客户本来就带这个标签时不该报冲突：批量打标是「让结果一致」，不是「新增关联」。
        headers: { Prefer: 'return=minimal,resolution=ignore-duplicates' },
        body: visibleIds.flatMap((customerId) =>
          addTagIds.map((tagId) => ({
            customer_id: customerId,
            tag_id: tagId,
            organization_id: input.organizationId,
          })),
        ),
      });
    }

    return visibleIds;
  }

  return {
    list,
    exportRows,
    listDeleted,
    findById,
    findDuplicatesByPhone: async (organizationId, phone) => {
      const digits = phone.replace(/\D/g, '');
      if (!digits) return [];
      const rows = await client.rest<CustomerRow[]>(
        `customers?organization_id=eq.${encodeURIComponent(organizationId)}&phone_normalized=eq.${encodeURIComponent(digits)}&deleted_at=is.null&select=${LIST_COLUMNS}&order=created_at.desc&limit=5`,
        { organizationId },
      );
      return decorate(organizationId, rows);
    },
    create,
    update,
    softDelete,
    restore,
    purge,
    assertTagsBelongToOrganization,
    listTags,
    createTag,
    updateTag,
    deleteTag,
    batchTag,
    listSources,
    createSource,
    updateSource,
    deleteSource,
  };
}

export function customerRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): CustomerRepository {
  return environment.CUSTOMER_REPOSITORY ?? createSupabaseCustomerRepository(environment, token);
}
