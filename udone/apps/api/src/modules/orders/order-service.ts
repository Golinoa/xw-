import type { OrderAction, OrderDateType, OrderStatus, OrderType, SortOrder } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { createRestClient } from '../../lib/rest-client';
import { inList, sanitizeKeyword } from '../../lib/postgrest';
import {
  describeOrderChanges,
  loadOrderAuditSnapshots,
  recordOrderAudit,
  snapshotOfOrder,
} from './order-audit';

/**
 * 订单域服务与仓储（R-ORDER-01/02/03）。
 *
 * 三条实现纪律：
 * 1. 金额合计、利润、可申请余额全部由数据库生成列或函数计算，这一层只做类型映射，
 *    绝不在 JS 里再加一遍总——浮点求和与数据库 numeric 求和迟早对不上。
 * 2. 创建、更新、状态迁移都走 RPC：它们各自需要「多表写入 + 校验」在一个事务里成立。
 * 3. 悲观判定（不存在 / 版本冲突 / 状态冲突）由函数返回 `error_code`，
 *    这一层原样上抛，由路由映射成 404 / 409 / 409。
 */

/**
 * 列表列集。导出与列表共用：导出必须与列表同源，否则「看到什么就导出什么」当场失效。
 *
 * `created_by` 在这里不是列表要展示的字段，而是导出的「创建人」列要用的键：
 * 少了它，导出的创建人只能靠猜或者逐单再查一次。
 */
const LIST_COLUMNS =
  'id,order_number,order_type,status,customer_id,sales_owner_id,departure_owner_id,guide_id,route_name,tour_code,product_details,departure_date,return_date,country_code,product_category_code,adult_count,child_count,person_count,receivable_total,payable_total,profit,reconciled_at,created_by,created_at,updated_at';
const DETAIL_COLUMNS =
  'id,order_number,order_type,status,previous_status,customer_id,sales_owner_id,departure_owner_id,guide_id,route_name,tour_code,product_details,departure_date,return_date,country_code,product_category_code,adult_count,child_count,person_count,receivable_total,payable_total,profit,reconciled_at,status_reason,remark,version,created_by,created_at,updated_at';

/**
 * 回收站列集：比列表多 `deleted_at`（回收站唯一关心的排序键）与 `previous_status`，
 * 不带明细。
 *
 * `previous_status` / `created_by` 是回收站表头「原状态」「创建人」两列的来源：
 * 恢复后回到哪个状态，是用户按下恢复前最想知道的一件事。
 */
const RECYCLE_BIN_COLUMNS =
  'id,order_number,order_type,status,previous_status,customer_id,route_name,departure_date,person_count,receivable_total,payable_total,profit,created_by,created_at,deleted_at';

/**
 * 导出的行数上限。
 *
 * 不能借用分页的 pageSize 白名单（最大 100）：导出本来就是「把这次筛选的全部拿走」，
 * 而 100 行对一张月的对账表明显不够。5000 行的 CSV 约 1 MB，浏览器解析与打开都还正常；
 * 超过上限时接口返回 `truncated: true`，让调用方知道手里这份不是全集。
 */
const EXPORT_MAX_ROWS = 5000;

const SORT_COLUMNS: Record<string, string> = {
  createdAt: 'created_at',
  departureDate: 'departure_date',
  orderNumber: 'order_number',
};

/**
 * 日期筛选的列白名单（契约里的 `dateType` 取值 → 实际列名）。
 *
 * 为什么不是 `query.set(filter.dateType, `gte.${filter.dateFrom}`)` 了事：
 * PostgREST 的列名位于标识符位置，不能绑定参数。用户输入一旦进了列名位置，
 * 拼错就是一个 400、拼对了但是别的列就是一个「筛选按了但筛错」的静默故障。
 * 映射表让非法取值退化成默认列，而不是进 URL。
 *
 * 目前四个取值与列名同名，仍然保留映射：改列名时这里改一次，
 * 契约与前端不用动。
 */
const DATE_COLUMNS: Record<string, string> = {
  departure_date: 'departure_date',
  created_at: 'created_at',
  return_date: 'return_date',
  updated_at: 'updated_at',
};
/* v8 ignore start -- DATE_COLUMNS 是常量字面量，departure_date 键必然存在，右侧永远不取 */
const DEFAULT_DATE_COLUMN = DATE_COLUMNS.departure_date ?? 'departure_date';
/* v8 ignore stop */

/**
 * 「两跳筛选」拿到空集合时用的哨兵 id。
 *
 * 供应商一条应付都没有、客户来源下没有任何客户时，如果直接省略条件，
 * 查询会退化成「没有筛选」把整张表放出来——用户看到的是「筛过了」但拿到全部。
 * 写一个合法的、永不存在的 uuid 等价于「结果为空」，且参数形状保持一致。
 */
const NO_MATCH_ID = '00000000-0000-0000-0000-000000000000';

type OrderRow = {
  id: string;
  order_number: string;
  order_type: OrderType;
  status: OrderStatus;
  previous_status: OrderStatus | null;
  customer_id: string;
  sales_owner_id: string | null;
  departure_owner_id: string | null;
  /** 只有列表 / 详情的 select 带这一列；回收站不带，所以声明成可选。 */
  guide_id?: string | null;
  route_name: string | null;
  departure_date: string | null;
  return_date: string | null;
  adult_count: number;
  child_count: number;
  person_count: number;
  receivable_total: number;
  payable_total: number;
  profit: number;
  status_reason: string | null;
  remark: string | null;
  /**
   * 团号与产品详情。只有列表 / 详情 / 导出的 select 带这两列（回收站不带），
   * 所以声明成可选：读不到与「列是 NULL」对订单记录是同一件事。
   */
  tour_code?: string | null;
  product_details?: string | null;
  /** 团号来源：国家代码与类别代码。同样只有列表/详情 select 带。 */
  country_code?: string | null;
  product_category_code?: string | null;
  version: number;
  reconciled_at: string | null;
  /** 只有 RECYCLE_BIN_COLUMNS 会带它，正常列表的 select 里没有这一列。 */
  deleted_at?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** 客户联系方式与来源：只有导出会全取，列表与详情只用 name / phone。 */
type CustomerContact = {
  name: string;
  phone: string | null;
  email?: string | null;
  idNumber?: string | null;
  sourceName?: string | null;
};

/** routes 表按名称回查出来的线路快照，只用于导出的三列。 */
type RouteSnapshot = {
  routeType: string | null;
  departureCity: string | null;
  days: number | null;
};

type ReceivableRow = {
  id: string;
  name: string;
  fee_category?: string | null;
  amount: number;
  confirmed_amount: number;
  pending_amount: number;
  available_amount: number;
};

type PayableRow = ReceivableRow & { supplier_id: string };

export interface OrderReceivableRecord {
  id: string;
  name: string;
  feeCategory: 'total' | 'vehicle' | 'ticket' | 'other' | null;
  amount: number;
  confirmedAmount: number;
  pendingAmount: number;
  availableAmount: number;
}

export interface OrderPayableRecord extends OrderReceivableRecord {
  arrangement: {
    contactAt?: string;
    contactNote?: string;
    status: 'pending' | 'contacting' | 'arranged' | 'cancelled';
    type: 'driver' | 'hotel' | 'other' | 'ticket';
  } | null;
  supplierId: string;
  supplierName: string;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  orderType: OrderType;
  status: OrderStatus;
  previousStatus?: OrderStatus;
  customerId: string;
  customerName: string;
  salesOwnerId?: string;
  departureOwnerId?: string;
  /** 带团导游 id 与姓名。姓名由 guides 表 join 回填，前端不再自己猜。 */
  guideId?: string;
  guideName?: string;
  routeName?: string;
  /**
   * 线路类型 / 出发城市 / 天数：按 route_name 回查 routes 表得到，只有导出会查。
   *
   * 名称快照会漂移：线路改名后，历史订单取不到类型/城市/天数。这是刻意的取舍——
   * routes 表刻意不与 orders 建外键（20261115000006 的注释），订单只存名称快照，
   * 为了导出三列去补外键会把「历史订单不随主数据变」这条不变式当场推翻。
   */
  routeType?: string;
  departureCity?: string;
  days?: number;
  departureDate?: string;
  returnDate?: string;
  adultCount: number;
  childCount: number;
  personCount: number;
  receivableTotal: number;
  payableTotal: number;
  profit: number;
  /** 客户电话原值：只在组织内可见，脱敏在路由边界做（与 customers 模块同一口径）。 */
  customerPhone?: string;
  /**
   * 导出专用的客户字段：邮箱、证件号原值、客户来源名称。
   *
   * 只有 exportRows 会让 decorate 去查它们（extras.customerContact 开关）。
   * 列表与详情不查——多带一个字段就是多一个泄露面，而列表并不展示它们。
   */
  customerEmail?: string;
  customerIdNumber?: string;
  customerSource?: string;
  /** 最近一次对账时间；没有就是未对账。对账不改 status。 */
  reconciledAt?: string;
  /** 软删除时间。只有回收站列表会读到它；正常列表里恒为空。 */
  deletedAt?: string;
  statusReason?: string;
  remark?: string;
  /** 团号 / 产品详情：导出第 3 列与第 17 列，来自 orders 上的同名列。 */
  tourCode?: string;
  productDetails?: string;
  /** 团号来源：国家代码与类别代码。列表/详情展示用。 */
  countryCode?: string;
  productCategoryCode?: string;
  /** 创建人显示名：走 list_member_display_names，只有导出与回收站会查。 */
  creatorName?: string;
  receivables: OrderReceivableRecord[];
  payables: OrderPayableRecord[];
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrderListFilter {
  organizationId: string;
  keyword?: string;
  status?: OrderStatus;
  orderType?: OrderType;
  customerId?: string;
  /** 旧参数：等价于 dateType=departure_date。 */
  departureFrom?: string;
  departureTo?: string;
  /** 日期列白名单；缺省按 departure_date 处理。 */
  dateType?: OrderDateType;
  dateFrom?: string;
  dateTo?: string;
  /** 存在 supplier_id 匹配的应付明细。 */
  supplierId?: string;
  /** orders.created_by。 */
  creatorId?: string;
  /** 经 customers.source_id 反查客户 id 后过滤。 */
  customerSourceId?: string;
  /** 地区 / 线路类型：契约接受，但库内无可反查的 id 载体，服务层明确不筛。 */
  regionId?: string;
  routeTypeId?: string;
  /** 对账状态：true = reconciled_at 非空。 */
  reconciled?: 'true' | 'false';
  page: number;
  pageSize: number;
  sort: string;
  order: SortOrder;
  /** own 数据范围只能看到本人创建的订单。 */
  ownerUserId?: string;
}

export interface OrderLineInput {
  /**
   * 已有明细行的 id。带 id 表示更新这一行，不带表示新增；
   * 服务端据此做增量合并，避免整表替换把已确认金额清零。
   */
  id?: string;
  name: string;
  feeCategory?: 'total' | 'vehicle' | 'ticket' | 'other' | null;
  amount: number;
}

export interface PayableLineInput extends OrderLineInput {
  supplierId: string;
}

export interface OrderWriteInput {
  customerId: string;
  orderType: OrderType;
  /**
   * 带团导游。undefined = 本次不改（更新时不传就保留原值），null = 清空。
   *
   * 它不走订单写入 RPC：那两支函数（create/update_order_with_items）的签名里
   * 没有 guide_id，硬塞参数会让 PostgREST 直接 404。导游改动走独立的
   * set_order_guide，带版本校验并自带审计。
   */
  guideId?: string | null;
  routeName?: string | null;
  /** 来源线路 id：仅创建时透传给 create_order_with_items，在同事务内快照模板行程。 */
  routeId?: string | null;
  departureDate?: string | null;
  returnDate?: string | null;
  /** 团号来源：国家代码与类别代码。三者齐备时由创建函数自动生成团号。 */
  countryCode?: string | null;
  productCategoryCode?: string | null;
  adultCount: number;
  childCount: number;
  receivables: OrderLineInput[];
  payables: PayableLineInput[];
  remark?: string | null;
}

/** 乐观结果：要么拿回订单，要么拿回一个稳定的失败原因。 */
export type OrderMutationError =
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'ORDER_STATE_CONFLICT'
  /** 请求里的行 id 不属于这张订单（或已被别处删除）。 */
  | 'LINE_NOT_FOUND'
  /** 同一行 id 在一份请求里出现两次。 */
  | 'LINE_DUPLICATE'
  /** 行上已有确认/在途金额，不能删除。 */
  | 'LINE_HAS_PAYMENTS'
  /** 新金额低于已确认 + 在途。 */
  | 'LINE_AMOUNT_CONFLICT'
  /** 转后端/锁团时缺详细行程（逐日文字或已上传图片）。 */
  | 'ITINERARY_REQUIRED'
  /** 导游不存在、已删除或已停用（不能把订单排给一个停用的导游）。 */
  | 'GUIDE_INVALID'
  /** 资源安排写到了别的组织的应付行，或状态/类型非法。 */
  | 'PAYABLE_NOT_FOUND'
  | 'INVALID_RESOURCE_TYPE'
  | 'INVALID_STATUS'
  /** 指派对象不是当前组织的对应岗位成员。 */
  | 'SALES_OWNER_INVALID'
  | 'DEPARTURE_OWNER_INVALID';

export type OrderMutationResult =
  { ok: true; order: OrderRecord } | { ok: false; errorCode: OrderMutationError };

interface RpcOutcome {
  result_order_id: string | null;
  error_code: string | null;
}

export interface OrderRepository {
  list(filter: OrderListFilter): Promise<{ items: OrderRecord[]; total: number }>;
  findById(organizationId: string, orderId: string): Promise<OrderRecord | null>;
  create(organizationId: string, input: OrderWriteInput): Promise<OrderRecord>;
  update(
    organizationId: string,
    orderId: string,
    version: number,
    input: OrderWriteInput,
  ): Promise<OrderMutationResult>;
  /**
   * confirm/lock 前置校验：行程文字与已上传图片都齐才返回 true。
   *
   * organizationId 必须显式传：库函数按 current_organization_id()（读请求头
   * X-Organization-ID）判组织，缺这层作用域时它恒返回 false，
   * 所有 confirm/lock 都会被误判成 ITINERARY_REQUIRED。
   */
  itineraryReady(organizationId: string, orderId: string): Promise<boolean>;
  /** 保存一条应付行的资源安排状态与对接记录。 */
  upsertArrangement(
    organizationId: string,
    orderId: string,
    input: {
      contactNote?: string | null;
      payableId: string;
      status: 'pending' | 'contacting' | 'arranged' | 'cancelled';
      type: 'driver' | 'hotel' | 'other' | 'ticket';
    },
  ): Promise<OrderMutationResult>;
  /** 指派销售归属与计调负责人；乐观锁冲突与角色不符都返回稳定错误码。 */
  assignOwners(
    organizationId: string,
    orderId: string,
    salesOwnerId: string | null,
    departureOwnerId: string | null,
    version: number,
  ): Promise<OrderMutationResult>;
  transition(
    organizationId: string,
    orderId: string,
    version: number,
    action: OrderAction,
    reason?: string,
  ): Promise<OrderMutationResult>;
  /**
   * 批量对账：只改标记，不动 status。
   *
   * 返回真正被改到的 id：本来就处于目标状态的、已删除的、别的组织的都不算。
   * 调用方据此提示「5 单里改了 3 单」，而不是笼统回「成功」。
   */
  reconcile(organizationId: string, orderIds: string[], reconciled: boolean): Promise<string[]>;
  /**
   * 批量进回收站（软删除）。
   *
   * 有在途或已确认收付款的单会被跳过（明细还挂着钱，删了就让报表对不上账），
   * 跳过的 id 不出现在返回值里。
   */
  softDeleteMany(organizationId: string, orderIds: string[]): Promise<string[]>;
  /**
   * 批量锁团：把选中订单里「进行中」的一批锁成已完成（active → completed）。
   *
   * 返回真正被锁上的 id。预订单、已锁、已取消、已删除、别的组织的一律不算，
   * 调用方用「请求 id − 返回 id」得出跳过清单，而不是笼统回「成功」。
   */
  batchLock(organizationId: string, orderIds: string[], reason?: string): Promise<string[]>;
  /** 从回收站恢复；没命中（不存在 / 没删过 / 别的组织）返回 null。 */
  restore(organizationId: string, orderId: string): Promise<string | null>;
  /** 回收站列表，固定「最近删的在前」。 */
  listDeleted(
    organizationId: string,
    query: { keyword?: string; page: number; pageSize: number },
  ): Promise<{ items: OrderRecord[]; total: number }>;
  /**
   * 导出用的行（不含明细行）。
   *
   * 与 list 共用筛选构造器，保证「看到什么就导出什么」；上限 EXPORT_MAX_ROWS，
   * 超出时 truncated 为 true，调用方据此提示「这次只导出了前 N 行」。
   *
   * 组织不放进 filter：它与 list / listDeleted 一样是位置参数，也是这次查询的
   * 租户边界（RLS 与 PostgREST 的 organization_id 条件都取它）。同一个值出现
   * 两个来源，早晚会有一处写错而另一处看不出来——所以 filter 里明确排除
   * organizationId，调用方只能从第一个参数给。
   */
  exportRows(
    organizationId: string,
    filter: Omit<OrderListFilter, 'organizationId' | 'page' | 'pageSize' | 'sort' | 'order'>,
  ): Promise<{ items: OrderRecord[]; total: number; truncated: boolean }>;
}

/** 客户不存在或不属于当前组织；函数侧用 23503 报出，这里映射成校验错误。 */
export class OrderCustomerInvalidError extends Error {
  constructor() {
    super('The customer does not belong to this organization');
    this.name = 'OrderCustomerInvalidError';
  }
}

/** 选中的线路不存在 / 已软删 / 不属于本组织：不能建单，也不能从模板带出行程。 */
export class OrderRouteNotAvailableError extends Error {
  constructor() {
    super('The selected route is unavailable');
    this.name = 'OrderRouteNotAvailableError';
  }
}

/** 导游不存在 / 已停用 / 已删除：订单不能排给这样一个人。 */
export class OrderGuideInvalidError extends Error {
  constructor() {
    super('The guide does not belong to this organization or is inactive');
    this.name = 'OrderGuideInvalidError';
  }
}

function toReceivable(row: ReceivableRow): OrderReceivableRecord {
  const category = row.fee_category;
  return {
    id: row.id,
    name: row.name,
    feeCategory:
      category === 'total' ||
      category === 'vehicle' ||
      category === 'ticket' ||
      category === 'other'
        ? category
        : null,
    amount: row.amount,
    confirmedAmount: row.confirmed_amount,
    pendingAmount: row.pending_amount,
    availableAmount: row.available_amount,
  };
}

function toOptional(value: string | null): string | undefined {
  return value === null || value === '' ? undefined : value;
}

export function createSupabaseOrderRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): OrderRepository {
  const client = createRestClient(environment, token);

  /**
   * 批量取客户名与电话。
   *
   * 一次查两个字段而不是「先取名字，导出时再逐单查电话」：导出一页 5000 行时，
   * 后者就是 5000 次往返。电话只在组织内可见，脱敏发生在路由边界（`maskPhone`），
   * 仓储层保留原值——否则将来要按客户联系方式核对时又得改回来。
   */
  async function loadCustomers(
    organizationId: string,
    customerIds: string[],
    extras: { contact?: boolean; source?: boolean } = {},
  ): Promise<Map<string, CustomerContact>> {
    const unique = [...new Set(customerIds)].filter(Boolean);
    if (unique.length === 0) return new Map();
    // 来源名称既给导出，也给列表的「客户来源」列；两者共用同一次 customers 查询，
    // 区别只是 select 里要不要多带 source_id（联系方式仍然只有导出才取）。
    const withContact = Boolean(extras.contact);
    const withSource = withContact || Boolean(extras.source);
    const columns = withContact
      ? 'id,name,phone,email,id_number,source_id'
      : withSource
        ? 'id,name,phone,source_id'
        : 'id,name,phone';
    const rows = await client.rest<
      Array<{
        id: string;
        name: string;
        phone: string | null;
        email?: string | null;
        id_number?: string | null;
        source_id?: string | null;
      }>
    >(
      `customers?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(unique)}&select=${columns}`,
      { organizationId },
    );
    const sourceIds = withSource
      ? ([...new Set(rows.map((row) => row.source_id).filter(Boolean))] as string[])
      : [];
    const sourceNames = new Map<string, string>();
    if (sourceIds.length > 0) {
      const sources = await client
        .rest<Array<{ id: string; name: string }>>(
          `customer_sources?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(sourceIds)}&select=id,name`,
          { organizationId },
        )
        .catch(() => []);
      for (const source of sources) sourceNames.set(source.id, source.name);
    }
    return new Map(
      rows.map((row) => [
        row.id,
        {
          name: row.name,
          phone: row.phone,
          email: row.email ?? undefined,
          idNumber: row.id_number ?? undefined,
          sourceName: row.source_id ? sourceNames.get(row.source_id) : undefined,
        },
      ]),
    );
  }

  /** 按 orders.route_name 回查 routes，拿导出的线路类型/出发城市/天数三列。 */
  async function loadRouteSnapshots(
    organizationId: string,
    routeNames: string[],
  ): Promise<Map<string, RouteSnapshot>> {
    const unique = [...new Set(routeNames)].filter((name): name is string => Boolean(name));
    if (unique.length === 0) return new Map();
    const rows = await client
      .rest<
        Array<{
          name: string;
          route_type: string | null;
          departure_city: string | null;
          days: number | null;
        }>
      >(
        `routes?organization_id=eq.${encodeURIComponent(organizationId)}&name=${inList(unique)}&select=name,route_type,departure_city,days`,
        { organizationId },
      )
      .catch(() => []);
    return new Map(
      rows.map((row) => [
        row.name,
        {
          routeType: row.route_type,
          departureCity: row.departure_city,
          days: row.days,
        },
      ]),
    );
  }

  /**
   * 导游姓名：直接查 guides（按组织 + id 集合），一次请求解决一整个列表页。
   *
   * 不退回「id 前 8 位」：导游 id 是 uuid，前 8 位对用户没有任何意义，
   * 而「这单谁带」是排期与报账两个页面的主键信息，宁可显示「（导游已删除）」。
   */
  async function loadGuideNames(
    organizationId: string,
    guideIds: string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(guideIds)].filter(Boolean);
    if (unique.length === 0) return new Map();
    const rows = await client
      .rest<Array<{ id: string; name: string }>>(
        `guides?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(unique)}&select=id,name`,
        { organizationId },
      )
      .catch(() => []);
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /** 创建人显示名：RPC 按当前组织返回，取不到时退回 id 前 8 位。 */
  async function loadCreatorNames(
    organizationId: string,
    creatorIds: string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(creatorIds)].filter(Boolean);
    if (unique.length === 0) return new Map();
    const members = await client
      .rest<Array<{ user_id: string; display_name: string | null }>>(
        'rpc/list_member_display_names',
        { organizationId },
      )
      .catch(() => []);
    const wanted = new Set(unique);
    const names = new Map<string, string>();
    for (const member of members) {
      if (!wanted.has(member.user_id)) continue;
      names.set(member.user_id, member.display_name ?? member.user_id.slice(0, 8));
    }
    return names;
  }

  /**
   * PostgREST 对「单行单列」的 RPC 直接回标量（`true`），只有多行才回数组。
   *
   * 线上真实事故：`accepted[0] !== true` 把标量 `true` 判成失败——分类其实已经写进
   * 库了，下单接口却在插入成功后抛 500，前端看到「服务暂时不可用」，订单却真的建了。
   * 单测桩一直回 `[true]`，所以本地永远绿。
   */
  function rpcBoolean(value: boolean | boolean[] | null): boolean {
    return Array.isArray(value) ? value[0] === true : value === true;
  }

  /** 订单写入 RPC 不认识 fee_category，回读行 id 后再逐行设置。 */
  async function applyFeeCategories(
    organizationId: string,
    order: OrderRecord,
    inputs: Array<{ name: string; feeCategory?: 'total' | 'vehicle' | 'ticket' | 'other' | null }>,
  ): Promise<void> {
    for (const input of inputs) {
      const category = input.feeCategory ?? null;
      const line = order.receivables.find((item) => item.name === input.name);
      if (!line || line.feeCategory === category) continue;
      const accepted = await client.rest<boolean | boolean[]>(
        'rpc/set_order_receivable_fee_category',
        {
          method: 'POST',
          organizationId,
          body: { requested_line_id: line.id, requested_category: category },
        },
      );
      if (!rpcBoolean(accepted)) {
        throw new Error('Setting the tour fee category was rejected');
      }
    }
  }

  async function loadLines(
    organizationId: string,
    orderIds: string[],
  ): Promise<{
    receivables: Map<string, OrderReceivableRecord[]>;
    payables: Map<string, OrderPayableRecord[]>;
  }> {
    const receivables = new Map<string, OrderReceivableRecord[]>();
    const payables = new Map<string, OrderPayableRecord[]>();
    /* v8 ignore start -- 唯一调用点 decorate() 在 rows 为空时已早退，orderIds 恒非空 */
    if (orderIds.length === 0) return { receivables, payables };
    /* v8 ignore stop */

    const [receivableRows, payableRows, arrangementRows] = await Promise.all([
      client.rest<Array<ReceivableRow & { order_id: string }>>(
        `order_receivables?organization_id=eq.${encodeURIComponent(organizationId)}&order_id=${inList(orderIds)}&select=id,order_id,name,fee_category,amount,confirmed_amount,pending_amount,available_amount&order=created_at.asc`,
        { organizationId },
      ),
      client.rest<Array<PayableRow & { order_id: string }>>(
        `order_payables?organization_id=eq.${encodeURIComponent(organizationId)}&order_id=${inList(orderIds)}&select=id,order_id,supplier_id,name,amount,confirmed_amount,pending_amount,available_amount&order=created_at.asc`,
        { organizationId },
      ),
      client.rest<
        Array<{
          payable_id: string;
          contact_at: string | null;
          contact_note: string | null;
          status: string;
          resource_type: string;
        }>
      >(
        `order_resource_arrangements?organization_id=eq.${encodeURIComponent(organizationId)}&order_id=${inList(orderIds)}&select=payable_id,contact_at,contact_note,status,resource_type`,
        { organizationId },
      ),
    ]);

    const supplierIds = [...new Set(payableRows.map((row) => row.supplier_id))].filter(Boolean);
    const supplierNames =
      supplierIds.length > 0
        ? new Map(
            (
              await client.rest<Array<{ id: string; name: string }>>(
                `suppliers?organization_id=eq.${encodeURIComponent(organizationId)}&id=${inList(supplierIds)}&select=id,name`,
                { organizationId },
              )
            ).map((row) => [row.id, row.name]),
          )
        : new Map<string, string>();

    for (const row of receivableRows) {
      const bucket = receivables.get(row.order_id) ?? [];
      bucket.push(toReceivable(row));
      receivables.set(row.order_id, bucket);
    }
    const arrangements = new Map(arrangementRows.map((row) => [row.payable_id, row]));
    for (const row of payableRows) {
      const bucket = payables.get(row.order_id) ?? [];
      const arrangement = arrangements.get(row.id);
      bucket.push({
        ...toReceivable(row),
        ...(arrangement
          ? {
              arrangement: {
                type: arrangement.resource_type as 'driver' | 'hotel' | 'other' | 'ticket',
                status: arrangement.status as 'pending' | 'contacting' | 'arranged' | 'cancelled',
                ...(arrangement.contact_at ? { contactAt: arrangement.contact_at } : {}),
                ...(arrangement.contact_note ? { contactNote: arrangement.contact_note } : {}),
              },
            }
          : { arrangement: null }),
        supplierId: row.supplier_id,
        supplierName: supplierNames.get(row.supplier_id) ?? '（供应商已删除）',
      });
      payables.set(row.order_id, bucket);
    }
    return { receivables, payables };
  }

  async function decorate(
    organizationId: string,
    rows: OrderRow[],
    extras: {
      customerContact?: boolean;
      customerSource?: boolean;
      routeSnapshot?: boolean;
      creatorName?: boolean;
    } = {},
  ): Promise<OrderRecord[]> {
    if (rows.length === 0) return [];
    const orderIds = rows.map((row) => row.id);
    const [customers, lines, routeSnapshots, creatorNames, guideNames] = await Promise.all([
      loadCustomers(
        organizationId,
        rows.map((row) => row.customer_id),
        {
          contact: Boolean(extras.customerContact),
          source: Boolean(extras.customerSource),
        },
      ),
      loadLines(organizationId, orderIds),
      extras.routeSnapshot
        ? loadRouteSnapshots(
            organizationId,
            rows.map((row) => row.route_name).filter((name): name is string => Boolean(name)),
          )
        : Promise.resolve(new Map<string, RouteSnapshot>()),
      extras.creatorName
        ? loadCreatorNames(
            organizationId,
            rows.map((row) => row.created_by),
          )
        : Promise.resolve(new Map<string, string>()),
      // 导游名一律查：列表要显示「这单谁带」，详情要显示同一个名字。
      // 只在有 row 真的带导游时才发这一次请求，空集合直接给空 Map。
      loadGuideNames(
        organizationId,
        rows.map((row) => row.guide_id).filter((id): id is string => Boolean(id)),
      ),
    ]);

    return rows.map((row) => {
      const customer = customers.get(row.customer_id);
      const route = routeSnapshots.get(row.route_name ?? '');
      return {
        id: row.id,
        orderNumber: row.order_number,
        orderType: row.order_type,
        status: row.status,
        previousStatus: row.previous_status ?? undefined,
        customerId: row.customer_id,
        customerName: customer?.name ?? '（客户已删除）',
        customerPhone: customer?.phone ?? undefined,
        ...(extras.customerContact
          ? {
              customerEmail: customer?.email ?? undefined,
              customerIdNumber: customer?.idNumber ?? undefined,
            }
          : {}),
        // 列表只展示来源名称，不需要联系方式：把两者绑在同一个开关上，
        // 列表就会顺带把邮箱和证件号查出来放进记录里，多一次不必要的泄露面。
        ...(extras.customerContact || extras.customerSource
          ? { customerSource: customer?.sourceName ?? undefined }
          : {}),
        salesOwnerId: toOptional(row.sales_owner_id),
        departureOwnerId: toOptional(row.departure_owner_id),
        ...(row.guide_id
          ? {
              guideId: row.guide_id,
              // 导游被停用（未删除）时仍然显示名字；只有真删了才找不到。
              guideName: guideNames.get(row.guide_id) ?? '（导游已删除）',
            }
          : {}),
        routeName: toOptional(row.route_name),
        ...(extras.routeSnapshot && route
          ? {
              routeType: route.routeType ?? undefined,
              departureCity: route.departureCity ?? undefined,
              ...(route.days !== null ? { days: route.days } : {}),
            }
          : {}),
        tourCode: toOptional(row.tour_code ?? null),
        productDetails: toOptional(row.product_details ?? null),
        countryCode: toOptional(row.country_code ?? null),
        productCategoryCode: toOptional(row.product_category_code ?? null),
        departureDate: toOptional(row.departure_date),
        returnDate: toOptional(row.return_date),
        adultCount: row.adult_count,
        childCount: row.child_count,
        personCount: row.person_count,
        receivableTotal: row.receivable_total,
        payableTotal: row.payable_total,
        profit: row.profit,
        reconciledAt: row.reconciled_at ?? undefined,
        // RECYCLE_BIN_COLUMNS 才 select deleted_at，其余查询的 select 里根本没这一列，
        // 读出来是 undefined 而不是 null。toOptional 只声明了 string | null
        //（它同时要把空串归一成 undefined），所以在调用点补 null：
        // 「列没查」与「列是 NULL」对订单记录是同一件事——没删。
        deletedAt: toOptional(row.deleted_at ?? null),
        statusReason: toOptional(row.status_reason),
        remark: toOptional(row.remark),
        receivables: lines.receivables.get(row.id) ?? [],
        payables: lines.payables.get(row.id) ?? [],
        version: row.version,
        createdBy: row.created_by,
        ...(extras.creatorName
          ? { creatorName: creatorNames.get(row.created_by) ?? row.created_by.slice(0, 8) }
          : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  async function findById(organizationId: string, orderId: string): Promise<OrderRecord | null> {
    const rows = await client.rest<OrderRow[]>(
      `orders?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(orderId)}&deleted_at=is.null&select=${DETAIL_COLUMNS}&limit=1`,
      { organizationId },
    );
    const row = rows[0];
    if (!row) return null;
    const [decorated] = await decorate(organizationId, [row]);
    /* v8 ignore start -- decorate() 对一行输入恒返回一行，解构结果不会是 undefined */
    return decorated ?? null;
    /* v8 ignore stop */
  }

  /**
   * 把订单排给导游（guideId 为 null 即清空）。
   *
   * 返回 null 表示写成功，否则是函数给出的稳定错误码。版本由调用方传「刚回读到的值」，
   * 所以这里不猜「更新后版本是几」——猜错的表现是导游静默没写进去。
   */
  async function writeGuide(
    organizationId: string,
    orderId: string,
    guideId: string | null,
    version: number,
  ): Promise<string | null> {
    const rows = await client.rest<Array<{ error_code: string | null }>>('rpc/set_order_guide', {
      method: 'POST',
      organizationId,
      body: {
        requested_order_id: orderId,
        requested_guide_id: guideId,
        requested_version: version,
      },
    });
    return rows[0]?.error_code ?? null;
  }

  async function applyGuide(
    organizationId: string,
    order: OrderRecord,
    guideId: string | null | undefined,
  ): Promise<OrderRecord> {
    if (guideId === undefined) return order;
    const code = await writeGuide(organizationId, order.id, guideId, order.version);
    if (code === 'GUIDE_INVALID') throw new OrderGuideInvalidError();
    if (code) throw new Error(`Order guide could not be assigned: ${code}`);
    const refreshed = await findById(organizationId, order.id);
    return refreshed ?? order;
  }

  function rpcBody(input: OrderWriteInput) {
    return {
      requested_customer_id: input.customerId,
      requested_order_type: input.orderType,
      // 只有更新会带 id；创建时传 null 让函数走「纯新增」分支。
      requested_receivables: input.receivables.map((line) => ({
        ...(line.id ? { id: line.id } : {}),
        name: line.name,
        amount: line.amount,
        feeCategory: line.feeCategory ?? null,
      })),
      requested_payables: input.payables.map((line) => ({
        ...(line.id ? { id: line.id } : {}),
        name: line.name,
        amount: line.amount,
        supplierId: line.supplierId,
      })),
      requested_route_name: input.routeName ?? null,
      requested_departure_date: input.departureDate ?? null,
      requested_return_date: input.returnDate ?? null,
      requested_adult_count: input.adultCount,
      requested_child_count: input.childCount,
      requested_remark: input.remark ?? null,
      // 契约的写入输入没有这两列：它们只由后端/迁移按内部口径写入（或留空）。
      // 新 RPC 签名要求参数齐全，传 null 让函数里的 coalesce 保留原值。
      requested_tour_code: null,
      requested_product_details: null,
      // 团号来源：出团日 + 国家 + 类别齐备时，创建函数会自动生成团号。
      // 这里传调用方给的值（可为 null）——null 表示「不生成」。
      requested_country_code: input.countryCode ?? null,
      requested_product_category_code: input.productCategoryCode ?? null,
    };
  }

  /**
   * 列表 / 回收站 / 导出共用的筛选串。
   *
   * 抽出来的理由不是「少写几行」，而是「看到什么就导出什么」：如果导出另写一套
   * 筛选，某天列表加了 `departureTo` 的边界处理而导出没加，用户就会拿着
   * 一份范围不同的 CSV 去对账，而且看不出来。
   *
   * 调用方各自补 select / order / limit / offset 与 deleted_at：这三处差异是
   * 真实存在的（回收站看已删除、导出不翻页），不藏在同一个函数里。
   */
  /**
   * 地区 / 线路类型 → 线路名集合。
   *
   * 订单表没有 region 列，只有下单时写下的 route_name 快照；所以筛选必须先反查线路：
   * 1) regionId 既可能是 public.regions.id（新前端从 /api/regions 取），也可能是地区名
   *    （旧前端把自由文本原样带上来）。两种都归约成「名字集合」，后者再取子树内的名字，
   *    选「亚洲」应当包含「日本 / 韩国」——这是用户对树形地区的预期；
   * 2) 再用 routes.region / routes.route_type 命中线路，得到 route_name 的取值集合。
   *
   * regions 读取受 RLS 限制（route.read）：取不到时退化成「把入参当名字」，而不是
   * 让整个列表报错——地区过滤失效比 500 更接近用户预期，但空集绝不能省略条件。
   */
  /**
   * PostgREST 的 in 列表里放中文名字必须加双引号：裸值遇到逗号 / 空格会被当成分隔符，
   * 而且 inList() 会先做一次 encodeURIComponent、URLSearchParams 再编码一次，
   * 中文会变成 %25E4… 落到服务端 —— 查的是字面量 %E4，永远命中不了。
   */
  function quotedInList(values: readonly string[]): string {
    // 不用嵌套模板字符串、也不用正则：迁移守卫脚本按字符扫描模板与注释，
    // 嵌套反引号会让它的状态机错位，把本文件后面的 rpc 调用点全吃掉。
    const quoted = values.map((value) => '"' + value.split('"').join('\\"') + '"');
    return 'in.(' + quoted.join(',') + ')';
  }

  async function routeNamesForFilter(
    organizationId: string,
    filter: { regionId?: string; routeTypeId?: string },
  ): Promise<string[]> {
    const regionNames = new Set<string>();
    if (filter.regionId) {
      let names: string[] = [filter.regionId];
      try {
        const regions = await client.rest<
          Array<{ id: string; name: string; parent_id: string | null }>
        >(
          `regions?organization_id=eq.${encodeURIComponent(organizationId)}&select=id,name,parent_id&limit=1000`,
          { organizationId },
        );
        const root = regions.find((row) => row.id === filter.regionId);
        if (root) {
          // 树很小（几十到几百行），在内存里做 BFS 比递归 RPC 稳：不会因为迁移未应用而 404。
          const childrenOf = new Map<string, Array<{ id: string; name: string }>>();
          for (const row of regions) {
            if (!row.parent_id) continue;
            const bucket = childrenOf.get(row.parent_id) ?? [];
            bucket.push(row);
            childrenOf.set(row.parent_id, bucket);
          }
          names = [];
          const seen = new Set<string>();
          let frontier = [root.id];
          while (frontier.length > 0) {
            const next: string[] = [];
            for (const id of frontier) {
              if (seen.has(id)) continue;
              seen.add(id);
              const node = regions.find((row) => row.id === id);
              /* v8 ignore start -- frontier 里的 id 全部来自 regions 行本身（root 与 parent_id），find 必然命中 */
              if (node) names.push(node.name);
              /* v8 ignore stop */
              for (const child of childrenOf.get(id) ?? []) next.push(child.id);
            }
            frontier = next;
          }
        }
      } catch {
        names = [filter.regionId];
      }
      for (const name of names) regionNames.add(name.trim());
    }

    const routes = await client.rest<
      Array<{ name: string; region: string | null; route_type: string | null }>
    >(
      `routes?organization_id=eq.${encodeURIComponent(organizationId)}&select=name,region,route_type&limit=2000`,
      { organizationId },
    );

    const matched = routes.filter((route) => {
      const regionOk =
        !filter.regionId || (route.region ? regionNames.has(route.region.trim()) : false);
      const typeOk = !filter.routeTypeId || (route.route_type ?? '').trim() === filter.routeTypeId;
      return regionOk && typeOk;
    });
    return [...new Set(matched.map((route) => route.name))];
  }

  async function buildFilter(filter: {
    organizationId: string;
    keyword?: string;
    status?: OrderStatus;
    orderType?: OrderType;
    customerId?: string;
    departureFrom?: string;
    departureTo?: string;
    dateType?: OrderDateType;
    dateFrom?: string;
    dateTo?: string;
    supplierId?: string;
    creatorId?: string;
    customerSourceId?: string;
    regionId?: string;
    routeTypeId?: string;
    reconciled?: 'true' | 'false';
    ownerUserId?: string;
  }): Promise<URLSearchParams> {
    const query = new URLSearchParams();
    query.set('organization_id', `eq.${filter.organizationId}`);
    if (filter.status) query.set('status', `eq.${filter.status}`);
    if (filter.orderType) query.set('order_type', `eq.${filter.orderType}`);
    if (filter.customerId) query.set('customer_id', `eq.${filter.customerId}`);

    // 日期区间：新参数（dateType / dateFrom / dateTo）一旦出现就以它为准，
    // 旧参数只在三者都没有时生效。叠加会让「按创建日期筛」暗中再按出团日期筛一遍，
    // 条数永远偏少，而界面上看不出第二条条件从哪里来。
    const typedRange = Boolean(filter.dateType || filter.dateFrom || filter.dateTo);
    const dateColumn = DATE_COLUMNS[filter.dateType ?? DEFAULT_DATE_COLUMN] ?? DEFAULT_DATE_COLUMN;
    const dateFrom = typedRange ? filter.dateFrom : filter.departureFrom;
    const dateTo = typedRange ? filter.dateTo : filter.departureTo;
    if (dateFrom) query.set(dateColumn, `gte.${dateFrom}`);
    if (dateTo) query.append(dateColumn, `lte.${dateTo}`);

    // 负责人（own 数据范围）：按「谁负责这张单」收窄，与 20261219000003 的 RLS 同口径。
    //
    // 判断列从 `created_by` 改成 `sales_owner_id`：订单支持转派，而「我的单」在客户口径里
    // 是「我负责的单」而不是「我建的单」。若这里仍按 created_by 收窄，会出现
    // RLS 放行、应用层却把它筛掉的撕裂——表现得就像「转给我的单我看不见」。
    //
    // `sales_owner_id IS NULL` 必须回流到 created_by，否则回填前建的、或后来被显式置空的
    // 单会同时被 RLS 和应用层判给两种人，最终谁都看不到。
    //
    // PostgREST 没有 coalesce，只能用 or= 组合表达：
    //   sales_owner_id = X  OR  (sales_owner_id IS NULL AND created_by = X)
    if (filter.ownerUserId) {
      const owner = encodeURIComponent(filter.ownerUserId);
      query.set(
        'or',
        `(sales_owner_id.eq.${owner},and(sales_owner_id.is.null,created_by.eq.${owner}))`,
      );
    }
    // creatorId 是「按创建人筛」，与负责人无关，仍落在 created_by 上。
    // 两者都给了却指向不同的人时，正确答案是「空集」——「我负责的」与「某人建的」
    // 没有交集时不该悄悄退回按后者筛出别人的单。
    if (filter.creatorId) {
      const conflicts = Boolean(filter.ownerUserId) && filter.ownerUserId !== filter.creatorId;
      query.set('created_by', conflicts ? inList([NO_MATCH_ID]) : `eq.${filter.creatorId}`);
    }

    // 供应商不在订单表上：先按应付明细收窄到 order_id 集合，再用 in 过滤订单
    //（与财务申请的 applySupplier 同一口径，两处看到的是同一批订单）。
    if (filter.supplierId) {
      const payableOrders = await client.rest<Array<{ order_id: string }>>(
        `order_payables?organization_id=eq.${encodeURIComponent(filter.organizationId)}&supplier_id=eq.${encodeURIComponent(filter.supplierId)}&select=order_id`,
        { organizationId: filter.organizationId },
      );
      const orderIds = [...new Set(payableOrders.map((row) => row.order_id))];
      query.set('id', inList(orderIds.length > 0 ? orderIds : [NO_MATCH_ID]));
    }

    // 客户来源：customers.source_id → 客户 id 集合 → orders.customer_id。
    if (filter.customerSourceId) {
      const sourceCustomers = await client.rest<Array<{ id: string }>>(
        `customers?organization_id=eq.${encodeURIComponent(filter.organizationId)}&source_id=eq.${encodeURIComponent(filter.customerSourceId)}&select=id`,
        { organizationId: filter.organizationId },
      );
      const customerIds = [...new Set(sourceCustomers.map((row) => row.id))];
      // 与 customerId 落在同一列：两个条件取交集，而不是让后写的覆盖掉前一个。
      if (filter.customerId) {
        const matched = customerIds.includes(filter.customerId);
        query.set('customer_id', matched ? `eq.${filter.customerId}` : inList([NO_MATCH_ID]));
      } else {
        query.set('customer_id', inList(customerIds.length > 0 ? customerIds : [NO_MATCH_ID]));
      }
    }

    // 地区 / 线路类型：订单表只有 route_name 快照，先反查线路名集合，再用 in 收窄。
    // 查不到线路（或地区下一张单都没有）时必须是空集——省略条件等于放出全表，
    // 这是「筛选看起来生效了」的最坏形态。
    if (filter.regionId || filter.routeTypeId) {
      const routeNames = await routeNamesForFilter(filter.organizationId, {
        regionId: filter.regionId,
        routeTypeId: filter.routeTypeId,
      });
      query.set('route_name', quotedInList(routeNames.length > 0 ? routeNames : [NO_MATCH_ID]));
    }

    // 对账状态：列可能存在也可能为空，两个方向都必须显式写，不能靠「省略 = 全部」。
    if (filter.reconciled) {
      query.set('reconciled_at', filter.reconciled === 'true' ? 'not.is.null' : 'is.null');
    }

    const keyword = filter.keyword ? sanitizeKeyword(filter.keyword) : '';
    if (keyword) {
      const pattern = `*${keyword}*`;
      // 列表里展示客户名，但客户名不在 orders 表上；不补这一段，用户按客户名搜索会得到空列表。
      // 客户查询受 customers 的 RLS 限制，没有 customer.read 的账号只是搜不到客户名，不影响订单本身。
      const matchedCustomers = await client.rest<Array<{ id: string }>>(
        `customers?organization_id=eq.${encodeURIComponent(filter.organizationId)}&deleted_at=is.null&name=ilike.${pattern}&select=id&limit=50`,
        { organizationId: filter.organizationId },
      );
      const conditions = [`order_number.ilike.${pattern}`, `route_name.ilike.${pattern}`];
      if (matchedCustomers.length > 0) {
        conditions.push(`customer_id=${inList(matchedCustomers.map((row) => row.id))}`);
      }
      query.set('or', `(${conditions.join(',')})`);
    }
    return query;
  }

  function mutationFailure(errorCode: string | null): OrderMutationResult {
    // 白名单而不是黑名单：函数新增错误码时，这里必须显式加一行，
    // 否则会被当成「订单不存在」返回 404，掩盖真正的原因。
    const known: OrderMutationError[] = [
      'VERSION_CONFLICT',
      'ORDER_STATE_CONFLICT',
      'LINE_NOT_FOUND',
      'LINE_DUPLICATE',
      'LINE_HAS_PAYMENTS',
      'LINE_AMOUNT_CONFLICT',
      'ITINERARY_REQUIRED',
      'GUIDE_INVALID',
      'PAYABLE_NOT_FOUND',
      'INVALID_RESOURCE_TYPE',
      'INVALID_STATUS',
      'SALES_OWNER_INVALID',
      'DEPARTURE_OWNER_INVALID',
    ];
    const matched = known.find((code) => code === errorCode);
    return { ok: false, errorCode: matched ?? 'NOT_FOUND' };
  }

  return {
    async itineraryReady(organizationId, orderId) {
      const ready = await client.rest<boolean | boolean[]>('rpc/order_itinerary_ready', {
        method: 'POST',
        organizationId,
        body: { requested_order_id: orderId },
      });
      return rpcBoolean(ready);
    },

    async list(filter) {
      const query = await buildFilter({
        organizationId: filter.organizationId,
        ...(filter.keyword ? { keyword: filter.keyword } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.orderType ? { orderType: filter.orderType } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        ...(filter.departureFrom ? { departureFrom: filter.departureFrom } : {}),
        ...(filter.departureTo ? { departureTo: filter.departureTo } : {}),
        ...(filter.dateType ? { dateType: filter.dateType } : {}),
        ...(filter.dateFrom ? { dateFrom: filter.dateFrom } : {}),
        ...(filter.dateTo ? { dateTo: filter.dateTo } : {}),
        ...(filter.supplierId ? { supplierId: filter.supplierId } : {}),
        ...(filter.creatorId ? { creatorId: filter.creatorId } : {}),
        ...(filter.customerSourceId ? { customerSourceId: filter.customerSourceId } : {}),
        ...(filter.regionId ? { regionId: filter.regionId } : {}),
        ...(filter.routeTypeId ? { routeTypeId: filter.routeTypeId } : {}),
        ...(filter.reconciled ? { reconciled: filter.reconciled } : {}),
        ...(filter.ownerUserId ? { ownerUserId: filter.ownerUserId } : {}),
      });
      query.set('deleted_at', 'is.null');
      query.set('select', LIST_COLUMNS);
      query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'created_at'}.${filter.order}`);
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));

      const page = await client.restPage<OrderRow>(`orders?${query.toString()}`, {
        organizationId: filter.organizationId,
      });
      // 列表要展示「未收 / 未付」（R-ORDER-03），这两个数只能从明细行算出来。
      // 明细按当前页订单批量取一次，不会退化成 N+1。
      // 复刻版列表还要「客户来源」「创建人」两列：来源复用同一次客户查询的
      // source_id，创建人走一次组织级成员名单 RPC（组织不大，一次就够）。
      return {
        items: await decorate(filter.organizationId, page.rows, {
          customerSource: true,
          creatorName: true,
        }),
        total: page.total,
      };
    },

    async listDeleted(organizationId, query) {
      const params = new URLSearchParams();
      params.set('organization_id', `eq.${organizationId}`);
      // 回收站看的是已删除的行。策略 orders_select_restorable 只对有 order.restore 的
      // 账号可见这批数据（20261115000002）；这里仍显式带 `deleted_at=not.is.null`，
      // 让查询自身自洽，而不是依赖 RLS 恰好把未删除的也过滤掉。
      params.set('deleted_at', 'not.is.null');
      params.set('select', RECYCLE_BIN_COLUMNS);
      // 顺序固定：回收站唯一合理的排序是「最近删的在前」，不接受调用方排序。
      params.set('order', 'deleted_at.desc');
      params.set('limit', String(query.pageSize));
      params.set('offset', String((query.page - 1) * query.pageSize));

      const keyword = query.keyword ? sanitizeKeyword(query.keyword) : '';
      if (keyword) {
        const pattern = `*${keyword}*`;
        const matchedCustomers = await client.rest<Array<{ id: string }>>(
          `customers?organization_id=eq.${encodeURIComponent(organizationId)}&deleted_at=is.null&name=ilike.${pattern}&select=id&limit=50`,
          { organizationId },
        );
        const conditions = [`order_number.ilike.${pattern}`, `route_name.ilike.${pattern}`];
        if (matchedCustomers.length > 0) {
          conditions.push(`customer_id=${inList(matchedCustomers.map((row) => row.id))}`);
        }
        params.set('or', `(${conditions.join(',')})`);
      }

      const page = await client.restPage<OrderRow>(`orders?${params.toString()}`, {
        organizationId,
      });
      return { items: await decorate(organizationId, page.rows), total: page.total };
    },

    async reconcile(organizationId, orderIds, reconciled) {
      const touched = await client.rest<string[]>('rpc/reconcile_orders', {
        method: 'POST',
        organizationId,
        body: { requested_order_ids: orderIds, requested_reconciled: reconciled },
      });
      return touched ?? [];
    },

    async softDeleteMany(organizationId, orderIds) {
      // 删除前取单号：删完这些行就进软删状态，普通策略查不到了，
      // 而「删了哪几张单」正是回收站与审计最需要回答的问题。
      const before = await loadOrderAuditSnapshots(client, organizationId, orderIds);
      const touched = await client.rest<string[]>('rpc/soft_delete_orders', {
        method: 'POST',
        organizationId,
        body: { requested_order_ids: orderIds },
      });
      const deleted = touched ?? [];
      await recordOrderAudit(
        client,
        organizationId,
        deleted.map((orderId) => ({
          action: 'order.delete' as const,
          entityId: orderId,
          metadata: before.get(orderId)?.orderNumber
            ? { orderNumber: before.get(orderId)?.orderNumber }
            : {},
        })),
      );
      return deleted;
    },

    async batchLock(organizationId, orderIds, reason) {
      const before = await loadOrderAuditSnapshots(client, organizationId, orderIds);
      const touched = await client.rest<string[]>('rpc/batch_lock_orders', {
        method: 'POST',
        organizationId,
        body: { requested_order_ids: orderIds, requested_reason: reason ?? null },
      });
      const locked = touched ?? [];
      // 批量锁定就是一次 action=lock 的状态迁移，日志口径与单条迁移保持一致。
      await recordOrderAudit(
        client,
        organizationId,
        locked.map((orderId) => ({
          action: 'order.transition' as const,
          entityId: orderId,
          metadata: {
            ...(before.get(orderId)?.status ? { from: before.get(orderId)?.status } : {}),
            to: 'completed',
            action: 'lock',
            ...(reason ? { reason } : {}),
          },
        })),
      );
      return locked;
    },

    async restore(organizationId, orderId) {
      // 直接 PATCH 看不见已删除的行（策略带 deleted_at IS NULL），删过的单只能走
      // restore_order 这个 SECURITY DEFINER 函数（20261115000002）。
      const restored = await client.rest<string | null>('rpc/restore_order', {
        method: 'POST',
        organizationId,
        body: { requested_order_id: orderId },
      });
      const restoredId = restored ?? null;
      if (restoredId) {
        // 恢复后行重新对普通策略可见，这时才读得到单号。
        const after = await loadOrderAuditSnapshots(client, organizationId, [restoredId]);
        await recordOrderAudit(client, organizationId, [
          {
            action: 'order.restore',
            entityId: restoredId,
            metadata: after.get(restoredId)?.orderNumber
              ? { orderNumber: after.get(restoredId)?.orderNumber }
              : {},
          },
        ]);
      }
      return restoredId;
    },

    async exportRows(organizationId, filter) {
      const query = await buildFilter({ organizationId, ...filter });
      query.set('deleted_at', 'is.null');
      query.set('select', LIST_COLUMNS);
      query.set('order', 'created_at.desc');
      query.set('limit', String(EXPORT_MAX_ROWS));
      // offset 显式写 0：导出不翻页，超出上限由 truncated 交代，而不是悄悄只给第一页。
      query.set('offset', '0');

      const page = await client.restPage<OrderRow>(`orders?${query.toString()}`, {
        organizationId,
      });
      const rows = page.rows.slice(0, EXPORT_MAX_ROWS);
      return {
        items: await decorate(organizationId, rows, {
          customerContact: true,
          routeSnapshot: true,
          creatorName: true,
        }),
        total: page.total,
        truncated: page.total > rows.length,
      };
    },

    findById,

    async create(organizationId, input) {
      let newId: string | null;
      try {
        newId = await client.rest<string | null>('rpc/create_order_with_items', {
          method: 'POST',
          organizationId,
          body: { ...rpcBody(input), requested_route_id: input.routeId ?? null },
        });
      } catch (cause) {
        // 函数用 23503 报「客户 / 供应商不属于本组织」或「线路不可用」，
        // PostgREST 会转成 409（或 400）。按函数原始消息区分，不能全部折叠成客户校验错误。
        const failure = cause as {
          status?: number;
          message?: string;
          upstream?: { code?: string; message?: string; hint?: string };
        };
        const detail = `${failure.message ?? ''} ${failure.upstream?.message ?? ''} ${failure.upstream?.hint ?? ''}`;
        if (detail.includes('route_not_available')) {
          throw new OrderRouteNotAvailableError();
        }
        if (failure.status === 409 || failure.status === 400) {
          throw new OrderCustomerInvalidError();
        }
        throw cause;
      }
      if (!newId) throw new Error('Order creation returned no identifier');
      const readBack = await findById(organizationId, newId);
      if (!readBack) throw new Error('Created order could not be read back');
      const created = await applyGuide(organizationId, readBack, input.guideId);
      await applyFeeCategories(organizationId, created, input.receivables);
      // 审计写在业务写成功之后：函数已经提交，日志失败不能让调用方以为没下单。
      await recordOrderAudit(client, organizationId, [
        {
          action: 'order.create',
          entityId: created.id,
          metadata: { orderNumber: created.orderNumber, status: created.status },
        },
      ]);
      return created;
    },

    async update(organizationId, orderId, version, input) {
      // 改前快照必须在 RPC 之前拿：函数提交后再读，只能看到「改后」，
      // 而「金额从 12000 变成 13000」这类信息一旦丢了就补不回来。
      const before = await loadOrderAuditSnapshots(client, organizationId, [orderId]);
      const rows = await client.rest<RpcOutcome[]>('rpc/update_order_with_items', {
        method: 'POST',
        organizationId,
        body: {
          requested_order_id: orderId,
          requested_version: version,
          ...rpcBody(input),
        },
      });
      const outcome = rows[0];
      if (!outcome?.result_order_id) return mutationFailure(outcome?.error_code ?? null);
      let order = await findById(organizationId, orderId);
      if (!order) return mutationFailure('NOT_FOUND');
      if (input.guideId !== undefined) {
        // 版本用刚回读的值：函数已经把 version +1，调用方给的版本这一刻已经过期。
        const guideCode = await writeGuide(organizationId, order.id, input.guideId, order.version);
        if (guideCode) return mutationFailure(guideCode);
        const refreshed = await findById(organizationId, order.id);
        if (refreshed) order = refreshed;
      }
      await applyFeeCategories(organizationId, order, input.receivables);
      const changes = describeOrderChanges(before.get(orderId), snapshotOfOrder(order));
      await recordOrderAudit(client, organizationId, [
        {
          action: 'order.update',
          entityId: orderId,
          // 空 changes 不落键：服务端摘要会退回到「订单 X」，而不是一个空数组。
          metadata: {
            orderNumber: order.orderNumber,
            ...(changes.length ? { changes } : {}),
          },
        },
      ]);
      return { ok: true, order };
    },

    async upsertArrangement(organizationId, orderId, input) {
      const result = await client.rest<Array<{ order_id: string | null; status: string | null }>>(
        'rpc/upsert_resource_arrangement',
        {
          method: 'POST',
          organizationId,
          body: {
            requested_payable_id: input.payableId,
            requested_resource_type: input.type,
            requested_status: input.status,
            requested_contact_note: input.contactNote ?? null,
          },
        },
      );
      const outcome = result[0];
      if (!outcome?.order_id) return { ok: false, errorCode: 'NOT_FOUND' };
      // RPC 只保证 payable 属于当前组织；URL 里的订单必须与之相符，防止跨订单提交。
      if (outcome.order_id !== orderId) return { ok: false, errorCode: 'NOT_FOUND' };
      const order = await findById(organizationId, outcome.order_id);
      if (!order) return { ok: false, errorCode: 'NOT_FOUND' };
      return { ok: true, order };
    },

    async assignOwners(organizationId, orderId, salesOwnerId, departureOwnerId, version) {
      const rows = await client.rest<Array<{ error_code: string | null }>>(
        'rpc/assign_order_owners',
        {
          method: 'POST',
          organizationId,
          body: {
            requested_order_id: orderId,
            requested_sales_owner_id: salesOwnerId,
            requested_departure_owner_id: departureOwnerId,
            requested_version: version,
          },
        },
      );
      const errorCode = rows[0]?.error_code ?? null;
      if (errorCode) return mutationFailure(errorCode);
      const order = await findById(organizationId, orderId);
      if (!order) return mutationFailure('NOT_FOUND');
      return { ok: true, order };
    },

    async transition(organizationId, orderId, version, action, reason) {
      // 改前状态同样只能从库里读：target 状态由 RPC 返回，source 状态没人告诉这一层。
      const before = await loadOrderAuditSnapshots(client, organizationId, [orderId]);
      const rows = await client.rest<
        Array<{
          result_order_id: string | null;
          new_status: string | null;
          error_code: string | null;
        }>
      >('rpc/transition_order_status', {
        method: 'POST',
        organizationId,
        body: {
          requested_order_id: orderId,
          requested_action: action,
          requested_version: version,
          requested_reason: reason ?? null,
        },
      });
      const outcome = rows[0];
      if (!outcome?.result_order_id) return mutationFailure(outcome?.error_code ?? null);
      const order = await findById(organizationId, orderId);
      if (!order) return mutationFailure('NOT_FOUND');
      const fromStatus = before.get(orderId)?.status;
      await recordOrderAudit(client, organizationId, [
        {
          action: 'order.transition',
          entityId: orderId,
          metadata: {
            ...(fromStatus ? { from: fromStatus } : {}),
            to: order.status,
            action,
            ...(reason ? { reason } : {}),
          },
        },
      ]);
      return { ok: true, order };
    },
  };
}

export function orderRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): OrderRepository {
  return environment.ORDER_REPOSITORY ?? createSupabaseOrderRepository(environment, token);
}
