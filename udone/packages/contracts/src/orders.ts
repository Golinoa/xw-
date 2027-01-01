import { z } from 'zod';
import { queryBooleanSchema } from './http';
import {
  DEFAULT_PAGE_SIZE,
  listQuerySchema,
  pageNumberSchema,
  pageSizeSchema,
  pagedResponseSchema,
} from './pagination';

/**
 * 订单契约（R-ORDER-01/02/03、REQUIREMENTS.md §17）。
 *
 * 三条不可动摇的规则，写在这里而不是散落到 handler：
 * 1. 金额是 `numeric(14,2)` 语义，最多两位小数；服务端一律重算合计与利润，
 *    绝不采信前端传来的总计。
 * 2. `orderType`（正式/预订单）与 `status`（业务状态）是两个维度，不要合并：
 *    预订单确认出团后类型变 `active`，取消后状态变 `cancelled`，但类型保留。
 * 3. 状态只能通过具名动作迁移，不提供「直接改 status」的入口，否则非法跳转
 *    迟早从某个表单里漏进来。
 */

export const ORDER_TYPES = ['active', 'booking'] as const;
export const orderTypeSchema = z.enum(ORDER_TYPES);
export type OrderType = z.infer<typeof orderTypeSchema>;

export const ORDER_STATUSES = ['booking', 'active', 'completed', 'cancelled'] as const;
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

/**
 * 行程阶段：按出团日 / 回团日派生的时间维度，**不是**第五个订单状态。
 *
 * 客户文档（2026-12-18 确认稿 §三）把「未出团 / 已出团 / 团中 / 已封团 / 未封团」
 * 列成一组。这五个词横跨两个维度：
 *
 * - **时间维度**（本枚举）：未出团、团中、已回团 —— 由 `departure_date` 与本日比较得出，
 *   没有任何人「改」它，日期一到自动变；
 * - **业务维度**（`ORDER_STATUSES`）：已锁团 / 未锁团 —— 状态机的 `completed`，
 *   只能走 `lock` / `unlock` 迁移。
 *
 * 两者**正交**，可以同时成立：钱结清了但团还在路上，就是「已锁团 + 团中」。
 * 因此这里刻意不把它们合成一个下拉——合成之后必然出现「已封团但未出团」这类
 * 非法组合，需要定时任务常年纠偏，而那等于养出第二套真源。
 *
 * 与数据库实现（`public.order_trip_stage`）逐分支对应。两处都改了才算改完：
 * 契约这份给前端渲染用，DB 那份给报表聚合用，分叉会让首页与报表的数字对不上。
 */
export const ORDER_TRIP_STAGES = [
  'cancelled',
  'unscheduled',
  'not_departed',
  'in_trip',
  'returned',
] as const;
export const orderTripStageSchema = z.enum(ORDER_TRIP_STAGES);
export type OrderTripStage = z.infer<typeof orderTripStageSchema>;

/**
 * 行程阶段的纯函数版本，与 `public.order_trip_stage` 的分支顺序一字不差。
 *
 * `today` 必须由调用方传入（默认取本机日期），不接受隐式 `new Date()`：
 * 测试要能构造跨年、跨月、回团日当天这些边界，隐式时钟会让边界用例只能靠
 * 「等到那天再跑」。
 */
export function orderTripStageOf(
  order: { departureDate?: string | null; returnDate?: string | null; status: OrderStatus },
  today: string = localIsoDate(),
): OrderTripStage {
  if (order.status === 'cancelled') return 'cancelled';
  if (order.status === 'booking') return 'unscheduled';
  if (!order.departureDate) return 'unscheduled';
  if (today < order.departureDate) return 'not_departed';
  // 回团日当天仍算在团（酒店当天还在住）；缺回团日时保守地视为仍在行程中。
  if (!order.returnDate || today <= order.returnDate) return 'in_trip';
  return 'returned';
}

/** 本机日期 `YYYY-MM-DD`。导出是为了让测试与调用方共用同一份格式化。 */
export function localIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const ORDER_ACTIONS = ['confirm', 'revert', 'lock', 'unlock', 'cancel', 'restore'] as const;
export const orderActionSchema = z.enum(ORDER_ACTIONS);
export type OrderAction = z.infer<typeof orderActionSchema>;

export const ORDER_SORT_FIELDS = ['createdAt', 'departureDate', 'orderNumber'] as const;

/**
 * 列表日期筛选取哪一列（目标站订单列表的四个日期选项）。
 *
 * 这是白名单，不是列名透传：PostgREST 的列名在标识符位置，无法像值一样参数化绑定，
 * 把用户输入拼进列名的第二条路就是注入。取值与数据库列名一致，映射仍由服务层单独维护
 * （`DATE_COLUMNS`），改列名时只改一处。
 */
export const ORDER_DATE_TYPES = [
  'departure_date',
  'created_at',
  'return_date',
  'updated_at',
] as const;
export const orderDateTypeSchema = z.enum(ORDER_DATE_TYPES);
export type OrderDateType = z.infer<typeof orderDateTypeSchema>;

/** ISO 日期（YYYY-MM-DD）。筛选与实体共用，必须先于 orderFilterShape 声明：
 * 下面的字段表在模块初始化时就求值，后置声明会被 TDZ 直接打死。 */
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be an ISO date (YYYY-MM-DD)');

/** `numeric(14,2)`：12 位整数、2 位小数。 */
const MAX_MONEY = 999_999_999_999.99;

/**
 * 金额必须精确到分。用容差而不是 `multipleOf(0.01)`，因为后者在二进制浮点下
 * 会把 `0.07` 判成非法。
 */
export const moneySchema = z
  .number()
  .min(0)
  .max(MAX_MONEY)
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
    message: 'amount must not have more than two decimal places',
  });

/** 团费类型：总团款 / 车费 / 门票 / 其他费用。空值留给历史行（未分类）。 */
export const TOUR_FEE_CATEGORIES = ['other', 'ticket', 'total', 'vehicle'] as const;
export const tourFeeCategorySchema = z.enum(TOUR_FEE_CATEGORIES);

/** 应收行：名称、金额与可选团费类型。 */
export const receivableLineInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  amount: moneySchema,
  feeCategory: tourFeeCategorySchema.nullable().optional(),
});
export type ReceivableLineInput = z.infer<typeof receivableLineInputSchema>;

/** 应付行必须指明供应商，否则无法进入结算与月结筛选（R-ORDER-01）。 */
export const payableLineInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  amount: moneySchema,
  supplierId: z.string().min(1).max(64),
});
export type PayableLineInput = z.infer<typeof payableLineInputSchema>;

/**
 * 更新请求里的金额行：`id` 是「这一行本来就存在」的凭据。
 *
 * 带 id 的行按 id 原地更新，不带 id 的行新增，数据库里有、请求里没有的行才删除。
 * 这不是为了省事：早先的「整表删掉再插入」会把 `confirmed_amount` /
 * `pending_amount` 一起清零——改一下线路名，客户已确认的收款就没了。
 *
 * id 只在这里出现，创建请求的 schema 不含 id：新建时行还不存在，
 * 允许传 id 只会得到一次「看起来生效、实际被忽略」的空操作。
 */
export const updateReceivableLineInputSchema = receivableLineInputSchema.extend({
  id: z.string().min(1).max(64).optional(),
});
export type UpdateReceivableLineInput = z.infer<typeof updateReceivableLineInputSchema>;

export const updatePayableLineInputSchema = payableLineInputSchema.extend({
  id: z.string().min(1).max(64).optional(),
});
export type UpdatePayableLineInput = z.infer<typeof updatePayableLineInputSchema>;

const orderFieldsShape = {
  customerId: z.string().min(1).max(64),
  orderType: orderTypeSchema,
  routeName: z.string().trim().max(100).nullable().optional(),
  departureDate: isoDateSchema.nullable().optional(),
  returnDate: isoDateSchema.nullable().optional(),
  /**
   * 带团导游。指向 guides 主数据，不是自由文本，也不拷贝姓名快照：
   * 排期页与报账页都要按 guide_id 聚合，文本快照做不到这件事。
   * 可以为 null——新单排导游常常在出团前才定。
   */
  guideId: z.string().min(1).max(64).nullable().optional(),
  adultCount: z.number().int().min(0).max(999),
  childCount: z.number().int().min(0).max(999),
  remark: z.string().max(2000).nullable().optional(),
  /**
   * 团号用的国家代码（两位大写字母，如 GB / FR / MU）。
   *
   * 它来自 `regions.country_code`（计调维护），这里只校验形状——
   * 具体取值是租户数据，不是固定枚举。
   */
  countryCode: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/, 'countryCode must be two uppercase letters')
    .nullable()
    .optional(),
  /**
   * 团号用的类别代码（两位数字，如 01）。
   *
   * 来自 `product_categories.code`。与 countryCode、departureDate 三者齐备时，
   * 服务端会自动生成团号（`120726-GB01-1`）；缺任何一个就保持 NULL。
   */
  productCategoryCode: z
    .string()
    .trim()
    .regex(/^[0-9]{2}$/, 'productCategoryCode must be two digits')
    .nullable()
    .optional(),
};

/** 回团日期不得早于出团日期；两者都缺省时不做限制。 */
function dateOrderValid(value: { departureDate?: string | null; returnDate?: string | null }) {
  if (!value.departureDate || !value.returnDate) return true;
  return value.returnDate >= value.departureDate;
}

const dateOrderIssue = {
  message: 'returnDate must not be earlier than departureDate',
  path: ['returnDate'],
};

export const createOrderRequestSchema = z
  .object({
    ...orderFieldsShape,
    /** 来源线路 id：服务端在建单同一事务内快照模板行程（owner 决策 1，方案 B）。 */
    routeId: z.uuid().nullable().optional(),
    receivables: z.array(receivableLineInputSchema).max(50),
    payables: z.array(payableLineInputSchema).max(50),
  })
  .refine(dateOrderValid, dateOrderIssue);

/** 同一条明细在一份请求里出现两次，更新时会写两次，最后哪个值生效取决于执行顺序。 */
function duplicateLineIds(lines: { id?: string }[]): string | null {
  const seen = new Set<string>();
  for (const line of lines) {
    if (!line.id) continue;
    if (seen.has(line.id)) return line.id;
    seen.add(line.id);
  }
  return null;
}

/**
 * 更新订单：金额行按 id 增量合并。
 *
 * 语义是「请求即最终状态」——请求里没有的行会被删除，但只允许删除尚未发生
 * 收付款的行（有确认/在途金额时服务端返回 `ORDER_LINE_LOCKED`，而不是默默清零）。
 * 想彻底删除一条已经收过款的行，得先把款项处理掉，这是业务流程，不该由一次
 * 表单提交顺手完成。
 */
export const updateOrderRequestSchema = z
  .object({
    ...orderFieldsShape,
    receivables: z.array(updateReceivableLineInputSchema).max(50),
    payables: z.array(updatePayableLineInputSchema).max(50),
    version: z.number().int().min(1),
  })
  .refine(dateOrderValid, dateOrderIssue)
  .refine((value) => duplicateLineIds(value.receivables) === null, {
    message: 'the same receivable line id must not appear twice',
    path: ['receivables'],
  })
  .refine((value) => duplicateLineIds(value.payables) === null, {
    message: 'the same payable line id must not appear twice',
    path: ['payables'],
  });

export const assignOrderOwnersRequestSchema = z.object({
  salesOwnerId: z.string().nullable(),
  departureOwnerId: z.string().nullable(),
  version: z.number().int().min(1),
});
export type AssignOrderOwnersRequest = z.infer<typeof assignOrderOwnersRequestSchema>;

export const transitionOrderRequestSchema = z
  .object({
    action: orderActionSchema,
    /** 锁团/解锁必须说明原因，取消同样建议填写；具体必填性由服务端按动作判定。 */
    reason: z.string().trim().max(500).optional(),
    version: z.number().int().min(1),
  })
  .refine(
    (value) =>
      !['lock', 'unlock', 'cancel'].includes(value.action) || Boolean(value.reason?.length),
    { message: 'a reason is required for this action', path: ['reason'] },
  );

/**
 * 列表与导出共用的筛选字段。
 *
 * 抽成一份的理由是「看到什么就导出什么」：两个 schema 各写一遍，早晚会出现
 * 「列表能按供应商筛、导出不能」这种用户一眼就发现、代码评审很难发现的差异。
 */
const orderFilterShape = {
  keyword: z.string().trim().max(100).optional(),
  status: orderStatusSchema.optional(),
  orderType: orderTypeSchema.optional(),
  customerId: z.string().min(1).max(64).optional(),
  /** 旧参数：等价于 `dateType=departure_date`。与 dateFrom/dateTo 同时出现时以后者为准。 */
  departureFrom: isoDateSchema.optional(),
  departureTo: isoDateSchema.optional(),
  /** 日期列。缺省按 `departure_date` 处理（由服务层决定，契约层不填默认值）。 */
  dateType: orderDateTypeSchema.optional(),
  dateFrom: isoDateSchema.optional(),
  dateTo: isoDateSchema.optional(),
  /** 该订单存在 supplier_id 匹配的应付明细。 */
  supplierId: z.string().min(1).max(64).optional(),
  /** 创建人：orders.created_by。 */
  creatorId: z.string().min(1).max(64).optional(),
  /** 客户来源：经 customers.source_id 反查客户 id 再过滤。 */
  customerSourceId: z.string().min(1).max(64).optional(),
  /**
   * 地区 / 线路类型。
   *
   * 契约先接收：复刻前端会按目标站的筛选项原样带上这两个参数，拒绝它们等于
   * 让整张列表 400。但数据库里没有对应的 id 载体（orders 无这两列，routes 表
   * 的 region / route_type 是自由文本、没有 id 也没有字典表），服务层因此
   * 明确不筛。等有了 id 载体再在服务层接上，调用方无需改动。
   */
  regionId: z.string().min(1).max(64).optional(),
  routeTypeId: z.string().min(1).max(64).optional(),
  /** 对账状态：true = reconciled_at 非空，false = 为空。字符串而非 boolean，因为查询串只有字符串。 */
  reconciled: z.enum(['true', 'false']).optional(),
} as const;

/**
 * 列表查询：分页/排序 + 复刻版筛选项。
 *
 * 放在 isoDateSchema 之后是硬要求：这个 shape 在模块初始化时就要求值，
 * 引用后面才声明的 const 会直接 TDZ 崩掉整个契约包。
 */
export const orderListQuerySchema = listQuerySchema(ORDER_SORT_FIELDS)
  .extend(orderFilterShape)
  .extend({
    /**
     * 是否显式请求成本/利润字段。
     *
     * 订单列表主表默认不返回「应付款 / 未付款 / 预估利润」（销售角色由服务端
     * 强制省略，避免仅靠前端隐藏列造成字段泄露）。业绩统计、经营分析与首页
     * 风险明细需要按订单聚合成本与利润，显式传 `includeFinancials=true` 取回；
     * 数据范围仍按当前身份（销售 own / 其余 all）收窄，不扩大行级可见范围。
     */
    includeFinancials: queryBooleanSchema.optional(),
  });
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

export const orderParamsSchema = z.object({
  orderId: z.string().min(1).max(64),
});

/**
 * 批量对账：只改对账标记，不动 status（§3.1 / §7 第 10 条）。
 *
 * 目标站把它拆成 `/orders/batch-reconcile` 与 `/orders/batch-unreconcile` 两个端点，
 * 这里合成一个端点 + 一个布尔：两件事互为反面，拆开只会让审计日志里出现两个动作名，
 * 回放时还得先把它们配成对。
 *
 * `reconciledAt` 由服务端写时间戳，调用方传不了：对账时间是事实，不是表单字段。
 */
export const orderReconcileRequestSchema = z.object({
  orderIds: z.array(z.string().min(1).max(64)).min(1).max(200),
  reconciled: z.boolean(),
});
export type OrderReconcileRequest = z.infer<typeof orderReconcileRequestSchema>;

/** 回执只给真正改到的 id：没改到的（已删 / 别人刚改过 / 不属于本组织）不算成功。 */
export const orderReconcileResponseSchema = z.object({
  reconciled: z.boolean(),
  updatedOrderIds: z.array(z.string()),
});
export type OrderReconcileResponse = z.infer<typeof orderReconcileResponseSchema>;

/**
 * 批量删除进回收站（软删除）。
 *
 * 彻底删除不在接口里：§7 第 10 条写明「彻底删除不可恢复，不执行」，这里也不留
 * 「已删除再删一次」的路径——已经删除的订单不会出现在列表里，前端拿不到它的 id。
 */
export const orderDeleteRequestSchema = z.object({
  orderIds: z.array(z.string().min(1).max(64)).min(1).max(200),
});
export type OrderDeleteRequest = z.infer<typeof orderDeleteRequestSchema>;

export const orderDeletedResponseSchema = z.object({
  deletedOrderIds: z.array(z.string()),
});
export type OrderDeletedResponse = z.infer<typeof orderDeletedResponseSchema>;

/**
 * 批量锁团（目标站订单列表的「批量锁团」按钮）。
 *
 * 不逐单发 transition：一次选中几十单时那是几十个请求、几十条审计，
 * 而且中途失败会让界面停在「一半锁了一半没锁」。回执把真正锁上的与被跳过的
 * 分开给，跳过原因（状态不是进行中 / 已锁 / 不属于本组织）由界面汇总展示。
 */
export const orderBatchLockRequestSchema = z.object({
  orderIds: z.array(z.string().min(1).max(64)).min(1).max(200),
  /** 锁团原因：与单条 transition 同口径，写进 status_reason 供事后追溯。 */
  reason: z.string().trim().max(500).optional(),
});
export type OrderBatchLockRequest = z.infer<typeof orderBatchLockRequestSchema>;

export const orderBatchLockResponseSchema = z.object({
  lockedOrderIds: z.array(z.string()),
  skippedOrderIds: z.array(z.string()),
});
export type OrderBatchLockResponse = z.infer<typeof orderBatchLockResponseSchema>;

/** 回收站恢复回执。与客户侧同形：返回被恢复的 id，调用方据此刷新列表。 */
export const orderRestoredResponseSchema = z.object({
  restoredOrderId: z.string().min(1),
});
export type OrderRestoredResponse = z.infer<typeof orderRestoredResponseSchema>;

/**
 * 回收站条目。
 *
 * 不复用 `orderListItemSchema`：回收站关心的是「什么时候删的」(`deletedAt`)，列表项
 * 带的是 `updatedAt`；混用字段会让前端以为能按编辑时间排序。
 * 也不带明细行——回收站只用来认单和恢复，多给一次金额明细就多一次泄露面。
 */
export const orderRecycleBinItemSchema = z.object({
  id: z.string().min(1),
  orderNumber: z.string(),
  customerName: z.string(),
  orderType: orderTypeSchema,
  status: orderStatusSchema,
  routeName: z.string().optional(),
  departureDate: z.string().optional(),
  personCount: z.number().int().min(0),
  receivableTotal: z.number(),
  payableTotal: z.number(),
  profit: z.number(),
  /**
   * 删除前的业务状态与删除人。目标站回收站表头有「原状态」列，
   * 恢复后回到哪个状态是用户在按下恢复前最想知道的一件事。
   */
  previousStatus: orderStatusSchema.optional(),
  creatorName: z.string().optional(),
  createdAt: z.string(),
  deletedAt: z.string(),
});
export type OrderRecycleBinItem = z.infer<typeof orderRecycleBinItemSchema>;

/**
 * 回收站查询：只有分页与关键字，顺序固定「最近删的在前」。
 *
 * 与客户回收站同口径：这里不给排序白名单。回收站唯一合理的顺序是删除时间倒序，
 * 开放排序只会让「刚删的单在哪里」变成要靠翻页找。
 */
export const orderRecycleBinQuerySchema = z.object({
  page: pageNumberSchema.default(1),
  pageSize: pageSizeSchema.default(DEFAULT_PAGE_SIZE),
  keyword: z.string().trim().max(100).optional(),
});
export type OrderRecycleBinQuery = z.infer<typeof orderRecycleBinQuerySchema>;

export const orderRecycleBinResponseSchema = pagedResponseSchema(orderRecycleBinItemSchema);
export type OrderRecycleBinResponse = z.infer<typeof orderRecycleBinResponseSchema>;

/**
 * 导出用的一行（§7 第 18 条）。
 *
 * 服务端返回结构化行、CSV 由前端拼：出口契约是 zod，直接吐 text/csv 就绕过了
 * `respond()` 的出站校验，等于给「服务端先走形」开一个后门。列是业务对账要看的，
 * 不是目标站 31 列逐字段复制——对不上的是它那边内部字段，我们并不存。
 */
export const orderExportRowSchema = z.object({
  orderNumber: z.string(),
  status: orderStatusSchema,
  tourCode: z.string().optional(),
  customerName: z.string(),
  /**
   * 客户电话。目标站导出里这一列是空值（详情页有真实手机号也不带出），
   * 复刻版按「导出文件会离开系统」的口径出掩码，比目标站更保守也更有用：
   * 空列看不出是没填还是被抹掉，掩码列至少能用来核对是不是同一个人。
   */
  contactMasked: z.string().optional(),
  customerEmail: z.string().optional(),
  /** 证件号同样只出掩码：后四位以外全部替换，避免导出文件成为身份泄露源。 */
  idNumberMasked: z.string().optional(),
  customerSource: z.string().optional(),
  /** 目标站表头写「线路/产品」，值取订单上的线路名称快照。 */
  routeName: z.string().optional(),
  routeType: z.string().optional(),
  departureCity: z.string().optional(),
  days: z.number().int().min(0).optional(),
  departureDate: z.string().optional(),
  adultCount: z.number().int().min(0),
  childCount: z.number().int().min(0),
  personCount: z.number().int().min(0),
  productDetails: z.string().optional(),
  receivableTotal: z.number(),
  confirmedIn: z.number(),
  uncollectedAmount: z.number(),
  /**
   * 供应商应付 / 已付 / 未付：目标站把「走结算的供应商侧金额」与订单级「应付款」分成
   * 两段（21–23 列与 26 列），样例行里前者全 0、后者 4200 就是证据。
   * 复刻版没有独立结算流水时这三列恒为 0，但列位必须保留——列序就是对外契约。
   */
  supplierPayable: z.number(),
  supplierPaid: z.number(),
  supplierUnpaid: z.number(),
  /** 收款/付款笔数：对账时要数「这一单走了几笔」，光有金额看不出来。 */
  receiptCount: z.number().int().min(0),
  paymentCount: z.number().int().min(0),
  /** 订单级应付款（= payable_total），对应目标站第 26 列。 */
  payableTotal: z.number(),
  profit: z.number(),
  creatorName: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  remark: z.string().optional(),
});
export type OrderExportRow = z.infer<typeof orderExportRowSchema>;

export const orderExportQuerySchema = listQuerySchema(ORDER_SORT_FIELDS).extend(orderFilterShape);
export type OrderExportQuery = z.infer<typeof orderExportQuerySchema>;

/**
 * 导出回执。`truncated` 必须由服务端给出：前端自己比 items.length 与 total
 * 猜不出「是导出完了还是被上限截断」，而截断的 CSV 被当成完整数据拿去对账是灾难。
 */
export const orderExportResponseSchema = z.object({
  items: z.array(orderExportRowSchema),
  total: z.number().int().min(0),
  truncated: z.boolean(),
});
export type OrderExportResponse = z.infer<typeof orderExportResponseSchema>;

export const orderReceivableSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** 历史行可能为 null，界面显示「未分类」，不要把它当作某个具体类型。 */
  feeCategory: tourFeeCategorySchema.nullable().default(null),
  amount: z.number(),
  confirmedAmount: z.number(),
  pendingAmount: z.number(),
  /** 剩余可申请金额，由服务端计算，前端不要自己相减。 */
  availableAmount: z.number(),
});
export type OrderReceivable = z.infer<typeof orderReceivableSchema>;

export const RESOURCE_ARRANGEMENT_TYPES = ['driver', 'hotel', 'other', 'ticket'] as const;
export const resourceArrangementTypeSchema = z.enum(RESOURCE_ARRANGEMENT_TYPES);

export const RESOURCE_ARRANGEMENT_STATUSES = [
  'arranged',
  'cancelled',
  'contacting',
  'pending',
] as const;
export const resourceArrangementStatusSchema = z.enum(RESOURCE_ARRANGEMENT_STATUSES);

/** 安排记录挂在应付行上；没有安排时前端按 pending 显示，不额外造一条空记录。 */
export const resourceArrangementSchema = z.object({
  contactAt: z.string().optional(),
  contactNote: z.string().optional(),
  status: resourceArrangementStatusSchema,
  type: resourceArrangementTypeSchema,
});
export type ResourceArrangement = z.infer<typeof resourceArrangementSchema>;

export const orderPayableSchema = orderReceivableSchema.extend({
  arrangement: resourceArrangementSchema.nullable().default(null),
  supplierId: z.string().min(1),
  supplierName: z.string(),
});
export type OrderPayable = z.infer<typeof orderPayableSchema>;

export const upsertResourceArrangementRequestSchema = z.object({
  contactNote: z.string().trim().max(1000).nullable().optional(),
  payableId: z.string().min(1),
  status: resourceArrangementStatusSchema,
  type: resourceArrangementTypeSchema,
});
export type UpsertResourceArrangementRequest = z.infer<
  typeof upsertResourceArrangementRequestSchema
>;

export const orderListItemSchema = z.object({
  id: z.string().min(1),
  orderNumber: z.string(),
  customerId: z.string().min(1),
  customerName: z.string(),
  orderType: orderTypeSchema,
  status: orderStatusSchema,
  /** 归属与指派只存 user_id；姓名由前端从成员列表映射，避免跨用户读 profiles。 */
  salesOwnerId: z.string().optional(),
  departureOwnerId: z.string().optional(),
  /** 带团导游 id / 姓名。姓名由后端 join guides 回填，前端不必再猜。 */
  guideId: z.string().optional(),
  guideName: z.string().optional(),
  routeName: z.string().optional(),
  departureDate: z.string().optional(),
  returnDate: z.string().optional(),
  /**
   * 团号（`120726-GB01-1`）。由出团日 + 国家 + 类别自动生成，或建单时显式传入。
   * 可空：历史单没有团号，要素不齐的新单也不生成。
   */
  tourCode: z.string().optional(),
  /** 团号用的国家代码与类别代码。列表/详情展示用，也是团号的来源。 */
  countryCode: z.string().optional(),
  productCategoryCode: z.string().optional(),
  adultCount: z.number().int().min(0),
  childCount: z.number().int().min(0),
  personCount: z.number().int().min(0),
  receivableTotal: z.number(),
  /**
   * 应付款 / 未付款 / 预估利润：列表主表只对计调、管理员、财务岗位返回；
   * 销售角色在列表接口里由服务端省略（不是前端隐藏列），因此契约里可选。
   * 详情、导出与统计口径调用方仍返回完整值（详情 schema 覆盖为必填）。
   */
  payableTotal: z.number().optional(),
  profit: z.number().optional(),
  /**
   * 未收 / 未付金额（R-ORDER-03 要求列表直接展示）。由明细行算出，
   * 不是订单表上的列——订单表只有合计，`合计 − 已确认` 必须在算完之后才知道。
   */
  uncollectedAmount: z.number(),
  unpaidAmount: z.number().optional(),
  /**
   * 对账标记时间。对账只改这个字段，不动 status（目标站语义，§3.1）。
   * 存在列表上而不是只在详情：运营是靠列表扫「这单对过没」的。
   */
  reconciledAt: z.string().optional(),
  /**
   * 复刻版列表的三列展示值。三者都不是 orders 表上的列：
   * 客户来源来自 customers→customer_sources、供应商来自应付明细、创建人来自成员显示名。
   * 全部 optional——详情、回收站、导出是另外三个组装函数，只有列表会带它们。
   */
  customerSource: z.string().optional(),
  /** 该订单应付明细里的首个供应商；涉及多个不同供应商时后端统一回「多家供应商」。 */
  supplierName: z.string().optional(),
  creatorName: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrderListItem = z.infer<typeof orderListItemSchema>;

export const orderDetailSchema = orderListItemSchema.extend({
  /** 详情页面向本人/有权限岗位展示完整成本与利润，不沿用列表的可选投影。 */
  payableTotal: z.number(),
  profit: z.number(),
  unpaidAmount: z.number(),
  /** 取消前的业务状态。没有它，界面上无法说明「恢复」会回到哪个状态。 */
  previousStatus: orderStatusSchema.optional(),
  remark: z.string().optional(),
  /** 锁团原因，解锁后保留最后一次说明，便于追溯。 */
  statusReason: z.string().optional(),
  receivables: z.array(orderReceivableSchema),
  payables: z.array(orderPayableSchema),
  version: z.number().int().min(1),
});
export type OrderDetail = z.infer<typeof orderDetailSchema>;

export const orderListResponseSchema = pagedResponseSchema(orderListItemSchema);
export const orderResponseSchema = z.object({ order: orderDetailSchema });

export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;
export type UpdateOrderRequest = z.infer<typeof updateOrderRequestSchema>;
export type TransitionOrderRequest = z.infer<typeof transitionOrderRequestSchema>;
export type OrderListResponse = z.infer<typeof orderListResponseSchema>;
export type OrderResponse = z.infer<typeof orderResponseSchema>;
