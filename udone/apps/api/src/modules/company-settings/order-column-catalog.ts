/**
 * 订单列表的列目录（目标站 /settings/order 的两块列配置）。
 *
 * 为什么要有白名单：契约里 `standardColumns` / `tourColumns` 只能表达「一串短字符串」，
 * 拼错的键（`totaL_amount`）在契约层完全合法，落库之后前端列表会静默少一列——
 * 用户看到的是「我勾了 18 列，只出来 17 列」，而没有任何一处报错。所以写入前
 * 必须对着这份目录校验键名，未知键直接 400。
 *
 * 顺序就是目标站的默认显示顺序，也是「全选」时的落库顺序；数组本身可被用户重排，
 * 这里只定默认值与合法性，不定用户当前的排列。
 *
 * 标签只用于前端兜底表头与设置页的勾选项文案：真正的表头文案由前端按 key 渲染，
 * 换文案不需要动数据库。
 */

export type OrderColumnDefinition = {
  /** 列键：落库的就是这个字符串，前端按它选渲染器。 */
  readonly key: string;
  /** 默认表头文案（中文）。 */
  readonly label: string;
};

/** 散拼列表的列（目标站实测 18 列）。 */
export const STANDARD_ORDER_COLUMNS: readonly OrderColumnDefinition[] = [
  { key: 'tour_code', label: '团号' },
  { key: 'customer_name', label: '客户名称' },
  { key: 'customer_source', label: '客户来源' },
  { key: 'product_name', label: '产品名称' },
  { key: 'departure_date', label: '出发日期' },
  { key: 'local_agent', label: '地接社' },
  { key: 'total_amount', label: '应收总额' },
  { key: 'paid_amount', label: '已收金额' },
  { key: 'unpaid_receipt', label: '未收金额' },
  { key: 'total_payable', label: '应付总额' },
  { key: 'supplier_cost', label: '供应商成本' },
  { key: 'unpaid_payment', label: '未付金额' },
  { key: 'net_profit', label: '净利润' },
  { key: 'est_margin', label: '预计毛利率' },
  { key: 'receipt_progress', label: '收款进度' },
  { key: 'status', label: '状态' },
  { key: 'creator', label: '创建人' },
  { key: 'timestamps', label: '创建/更新时间' },
];

/** 地接团期的列（目标站实测 18 列：资源六项 + 金额四项）。 */
export const TOUR_ORDER_COLUMNS: readonly OrderColumnDefinition[] = [
  { key: 'tour_code', label: '团号' },
  { key: 'tour_name', label: '团名' },
  { key: 'dates', label: '团期' },
  { key: 'resource_hotel', label: '酒店资源' },
  { key: 'resource_ticket', label: '门票资源' },
  { key: 'resource_guide', label: '导游资源' },
  { key: 'resource_insurance', label: '保险资源' },
  { key: 'resource_vehicle', label: '用车资源' },
  { key: 'resource_visa', label: '签证资源' },
  { key: 'resource_meal', label: '用餐资源' },
  { key: 'resource_other', label: '其他资源' },
  { key: 'receivable', label: '应收' },
  { key: 'cost', label: '成本' },
  { key: 'progress', label: '进度' },
  { key: 'profit', label: '利润' },
  { key: 'status', label: '状态' },
  { key: 'owner', label: '负责人' },
  { key: 'timestamps', label: '创建/更新时间' },
];

/** 校验用集合：键名唯一，重复的 key 在这里就会被压成一条。 */
export const STANDARD_ORDER_COLUMN_KEYS: ReadonlySet<string> = new Set(
  STANDARD_ORDER_COLUMNS.map((column) => column.key),
);

export const TOUR_ORDER_COLUMN_KEYS: ReadonlySet<string> = new Set(
  TOUR_ORDER_COLUMNS.map((column) => column.key),
);
