import type { AuditEvent } from '@erp/contracts';

/**
 * 审计日志纯逻辑：五列（时间 / 操作者 / 对象 / 动作 / 级次）、筛选参数、CSV 文本。
 *
 * 契约（udone/packages/contracts/src/audit.ts）：auditEventSchema 只有
 * id / actorName / action / entityType / entityId / summary / ipSummary /
 * deviceSummary / requestId / createdAt —— **没有审批级次、也没有独立「对象」字段**。
 * 服务端 audit-service.ts:32 的 summarize() 把 metadata 里的 orderNumber / from+to / reason
 * 拼成 summary 文本，所以：
 * - 「对象」由 entityType + entityId 组合（缺哪个就只显示有的那个）；
 * - 「级次」从 summary 里的「A → B」或 action 名推断，推断不出来就留空，
 *   不编一个「一级/二级」出来。这是契约缺口，已在汇报里列出。
 */

export type AuditLevelKind = 'amount_change' | 'approval' | 'none' | 'operation' | 'status_change';

/** action 名 → 级次分类。键取自服务端真实写入的 action（见 audit_event_enrichment 迁移）。 */
const ACTION_LEVELS: Record<string, AuditLevelKind> = {
  'finance_application.transitioned': 'approval',
  'order.amount_changed': 'amount_change',
  'order.status_changed': 'status_change',
};

/** 服务端 action 一律是「entity.action」形状；未知 action 归为「其他操作」。 */
export function classifyAction(action: string): AuditLevelKind {
  return ACTION_LEVELS[action] ?? 'operation';
}

/** 按分类给出语言包键；none 表示这条事件本身没有级次概念。 */
export function levelLabelKey(kind: AuditLevelKind): string {
  switch (kind) {
    case 'amount_change': {
      return 'audit.stageAmountChange';
    }
    case 'approval': {
      return 'audit.stageApproval';
    }
    case 'operation': {
      return 'audit.stageOperation';
    }
    case 'status_change': {
      return 'audit.stageStatusChange';
    }
    default: {
      return 'audit.stageNone';
    }
  }
}

/**
 * summary 里是否带「A → B」的迁移轨迹。
 * 服务端用 `${from} → ${to}` 拼（箭头是 U+2192 加两侧空格），也接受 '->' 写法。
 */
const TRANSITION = /(\S+)\s*(?:→|->)\s*(\S+)/u;

export function transitionOf(summary: string): null | { from: string; to: string } {
  /* v8 ignore next 1 -- summary 的形参类型是 string，`?? ''` 的右分支语言层面不可达 */
  const match = TRANSITION.exec(summary ?? '');
  if (!match) return null;
  /* v8 ignore next 1 -- TRANSITION 的第一个捕获组是 \S+，不可能为空串，`?? ''` 的右分支语言层面不可达 */
  const from = (match[1] ?? '').trim();
  /* v8 ignore next 1 -- 同上，第二个捕获组同样是 \S+，`?? ''` 的右分支不可达 */
  const to = (match[2] ?? '').trim();
  /* v8 ignore next 1 -- \S+ 捕获到的串 trim 后仍非空，from/to 必非空，这个守卫是死防御 */
  if (!from || !to) return null;
  return { from, to };
}

/**
 * 「级次」列的展示文本来源：优先 summary 里的迁移轨迹（原样），
 * 其次 action 分类（由页面翻译），两者都没有就返回空串表示「无」。
 */
export function levelSourceOf(event: AuditEvent): { kind: AuditLevelKind; text: string } {
  const kind = classifyAction(event.action ?? '');
  const transition = transitionOf(event.summary ?? '');
  if (transition) return { kind, text: `${transition.from} → ${transition.to}` };
  return { kind, text: '' };
}

/** 「对象」列：entityType + entityId；都缺时是空串（页面显示占位符）。 */
export function objectOf(event: AuditEvent): string {
  const entityType = (event.entityType ?? '').trim();
  const entityId = (event.entityId ?? '').trim();
  if (entityType && entityId) return `${entityType} ${entityId}`;
  return entityType || entityId;
}

/**
 * entityType → 中文名。表格里直接印 `order 1da5bafc-…` 这种内部代号，用户读不懂；
 * 未知类型原样返回，不编造。
 */
const ENTITY_LABELS: Record<string, string> = {
  customer: '客户',
  finance_application: '收付款申请',
  lead: '线索',
  order: '订单',
  order_itinerary: '行程',
  organization: '公司',
  route: '线路',
  supplier: '供应商',
  system: '系统',
  user: '成员',
};

/**
 * action → 中文短语。服务端写的是「entity.action」形式的内部代号（见 audit_event_enrichment 等
 * 迁移里真实写入的值），直接印在表格和筛选项里用户读不懂；未收录的原样返回，方便排查新动作。
 */
const ACTION_LABELS: Record<string, string> = {
  'auth.login': '登录',
  'customer.contact_changed': '客户联系方式变更',
  'customer.created': '新建客户',
  'customer.read': '查看客户',
  'customer.restore': '恢复客户',
  'customer.transitioned': '客户阶段变更',
  'customer.updated': '编辑客户',
  'customer.write': '编辑客户',
  'finance.approve': '审批收付款',
  'finance.write': '提交收付款申请',
  'member.invitation_accepted': '接受邀请',
  'member.invited': '邀请成员',
  'member.manage': '管理成员',
  'member.role_changed': '变更成员角色',
  'order.amount_changed': '订单金额变更',
  'order.create': '新建订单',
  'order.owners_assigned': '分配订单负责人',
  'order.read': '查看订单',
  'order.resource_arranged': '安排订单资源',
  'order.restore': '恢复订单',
  'order.status_changed': '订单状态变更',
  'order.write': '编辑订单',
  'organization.read': '查看公司与成员',
  'route.read': '查看线路',
  'route.write': '编辑线路',
  'settings.item': '修改设置项',
  'settings.manage': '管理设置',
  'settings.updated': '更新设置',
  'supplier.read': '查看供应商',
  'supplier.write': '编辑供应商',
  'system.cleanup': '系统清理',
};

export function actionLabelOf(action: null | string): string {
  const key = (action ?? '').trim();
  if (!key) return '';
  return ACTION_LABELS[key] ?? key;
}

export function entityLabelOf(entityType: null | string): string {
  const type = (entityType ?? '').trim();
  if (!type) return '';
  return ENTITY_LABELS[type] ?? type;
}

/**
 * 表格「对象」列：中文类型 + 短 id（uuid 前 8 位），完整值放在 title 里。
 * 完整 id 仍由 objectOf 提供，导出 CSV 用它，避免截断后无法核对。
 */
export function objectDisplayOf(event: AuditEvent): string {
  const label = entityLabelOf(event.entityType);
  const id = (event.entityId ?? '').trim();
  const shortId = id.length > 8 ? id.slice(0, 8) : id;
  if (label && shortId) return `${label} ${shortId}`;
  return label || shortId;
}

/** 操作者缺失时服务端也给 '系统'，这里只在空串时兜底，不覆盖真名。 */
export function actorOf(event: AuditEvent): string {
  return (event.actorName ?? '').trim();
}

export interface AuditFilters {
  action: string;
  actorMode: 'all' | 'system';
  entityType: string;
  /** 起始日期（YYYY-MM-DD，按本地时区当天 00:00 起算）；空串表示不限。 */
  from?: string;
  page: number;
  pageSize: number;
  /** 结束日期（YYYY-MM-DD，按本地时区当天 23:59:59.999 止）；空串表示不限。 */
  to?: string;
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  action: '',
  actorMode: 'all',
  entityType: '',
  from: '',
  page: 1,
  pageSize: 15,
  to: '',
};

/**
 * 日期（YYYY-MM-DD）→ 契约要求的 ISO datetime。
 *
 * 页面上选的是「哪一天」，而 auditListQuerySchema 的 from/to 是 z.string().datetime()，
 * 必须补齐边界时刻：from 取当天本地 00:00:00.000，to 取当天本地 23:59:59.999，再转 UTC。
 * 若把 to 直接当 00:00 发出去，选同一天会把当天记录全排除。
 * 非法日期返回 undefined —— 宁可不过滤，也不发一个会被 zod 拒掉的串。
 */
export function dateBoundaryOf(
  date: null | string | undefined,
  edge: 'from' | 'to',
): string | undefined {
  const text = (date ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const time = edge === 'from' ? 'T00:00:00.000' : 'T23:59:59.999';
  const parsed = new Date(`${text}${time}`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export interface AuditListQuery {
  action?: string;
  entityType?: string;
  from?: string;
  order: 'desc';
  page: number;
  pageSize: number;
  sort: 'createdAt';
  to?: string;
}

/**
 * 组装 listAuditEvents 的查询参数：空筛选不进查询串（服务端 zod 会拒空串）。
 * actorMode === 'system' 时用 actorId 表示不了「系统」——契约只有 actorId，
 * 因此这条筛选在页面上禁用，这里也不再产出参数（避免发一个查不到东西的请求）。
 * from/to 是契约里真有的字段（auditListQuerySchema），用 ISO datetime 传。
 */
export function auditQueryOf(filters: AuditFilters): AuditListQuery {
  const query: AuditListQuery = {
    order: 'desc',
    page: Math.max(1, Math.trunc(filters.page || 1)),
    pageSize: Math.max(1, Math.trunc(filters.pageSize || 15)),
    sort: 'createdAt',
  };
  const action = filters.action.trim();
  if (action) query.action = action;
  const entityType = filters.entityType.trim();
  if (entityType) query.entityType = entityType;
  const from = dateBoundaryOf(filters.from, 'from');
  if (from) query.from = from;
  const to = dateBoundaryOf(filters.to, 'to');
  if (to) query.to = to;
  return query;
}

/** CSV 单元格：双引号转义，含逗号/引号/换行一律加引号。 */
export function csvCell(value: null | number | string | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.split('"').join('""')}"`;
  return text;
}

/** CSV 行：单元格逐个转义后 join。 */
export function csvRow(cells: (null | number | string | undefined)[]): string {
  return cells.map((cell) => csvCell(cell)).join(',');
}

export interface AuditCsvRow {
  action: string;
  actor: string;
  level: string;
  object: string;
  summary: string;
  time: string;
}

/** 导出用的行：时间转本地字符串，列序与页面表格一致（时间/操作者/对象/动作/级次）。 */
export function toCsvRows(
  events: AuditEvent[],
  levelOf: (event: AuditEvent) => string,
): AuditCsvRow[] {
  return events.map((event) => {
    const time = new Date(event.createdAt);
    return {
      action: (event.action ?? '').trim(),
      actor: actorOf(event),
      level: levelOf(event),
      object: objectOf(event),
      summary: (event.summary ?? '').trim(),
      time: Number.isNaN(time.getTime()) ? event.createdAt : time.toLocaleString('zh-CN'),
    };
  });
}

/** 完整 CSV 文本：BOM + 表头 + CRLF 行（Excel 打开中文不乱码）。 */
export function buildAuditCsv(
  rows: AuditCsvRow[],
  headers: [string, string, string, string, string, string],
): string {
  const lines = [
    csvRow(headers),
    ...rows.map((row) =>
      csvRow([row.time, row.actor, row.object, row.action, row.level, row.summary]),
    ),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** 文件名带日期，避免多次导出互相覆盖。 */
export function auditCsvFilename(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `audit-events-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.csv`;
}

/**
 * 跨页导出：按当前筛选把最多 maxPages 页拉全（每页 pageSize 条），
 * 用于「导出当前筛选的全部记录」。纯函数，只负责算页码序列与终止条件。
 */
export function exportPages(total: number, pageSize: number, maxPages: number): number[] {
  const size = Math.max(1, Math.trunc(pageSize));
  const pages = Math.max(0, Math.ceil(Math.max(0, total) / size));
  const limit = Math.max(0, Math.trunc(maxPages));
  const count = Math.min(pages, limit);
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** 服务端返回的 actorName 缺失时 audit-service 填「系统」；这里只判断是否为空。 */
export function hasActor(event: AuditEvent): boolean {
  return actorOf(event) !== '';
}
