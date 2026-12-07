/**
 * 订单列表的列目录：键名逐字对齐后端白名单 order-column-catalog.ts。
 * 顺序就是目标站默认显示顺序，也是「全选」时的落库顺序。
 */

export interface OrderColumnDefinition {
  readonly key: string;
  readonly label: string;
}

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

export const STANDARD_ORDER_COLUMN_KEYS: readonly string[] = STANDARD_ORDER_COLUMNS.map(
  (column) => column.key,
);

export const TOUR_ORDER_COLUMN_KEYS: readonly string[] = TOUR_ORDER_COLUMNS.map(
  (column) => column.key,
);

export const ORDER_COLUMN_LABELS: Readonly<Record<string, string>> = [
  ...STANDARD_ORDER_COLUMNS,
  ...TOUR_ORDER_COLUMNS,
].reduce<Record<string, string>>((labels, column) => {
  labels[column.key] = column.label;
  return labels;
}, {});
