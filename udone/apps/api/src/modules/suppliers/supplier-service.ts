import type { SortOrder, SupplierSettlement, SupplierSubType, SupplierType } from '@erp/contracts';
import type { ApiEnvironment } from '../../middleware/auth';
import { RestConflictError, createRestClient } from '../../lib/rest-client';
import { loadMemberDisplayNames, toNumber } from '../../lib/member-names';

/**
 * 供应商仓储（R-SUPPLIER-01）。
 *
 * 列表 / 新建 / 删除。**不做编辑与停用**：停用属于主数据任务的开关，
 * 而删除的引用校验直接交给外键（`order_payables.supplier_id` 是 RESTRICT），
 * 不在这里自己数引用 —— 自己数会和真实约束产生两套口径。
 */

const COLUMNS =
  'id,name,type,sub_type,contact_name,phone,settlement,is_active,remark,created_by,created_at,updated_at';

/** 回收站列：只带列表要展示的字段，不带联系人手机号——已删记录不需要展示联系方式。 */
const RECYCLE_BIN_COLUMNS = 'id,name,type,settlement,deleted_at';

const SORT_COLUMNS: Record<string, string> = {
  createdAt: 'created_at',
  name: 'name',
};

type SupplierRow = {
  id: string;
  name: string;
  type: SupplierType;
  sub_type?: SupplierSubType | null;
  contact_name: string | null;
  phone: string | null;
  settlement: SupplierSettlement;
  is_active: boolean;
  remark: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export interface SupplierRecord {
  id: string;
  name: string;
  type: SupplierType;
  /** 视图内细分（地接四类 / 门票三渠道）。 */
  subType?: SupplierSubType | null;
  contactName?: string;
  phone?: string;
  settlement: SupplierSettlement;
  isActive: boolean;
  remark?: string;
  /** 添加人显示名；历史数据没有创建人时为 undefined，前端显示「-」。 */
  createdByName?: string;
  /** 关联订单数：未删除订单里带这家供应商应付行的去重订单数。 */
  orderCount: number;
  /** 累计成本：应付行 confirmed_amount 合计。 */
  costTotal: number;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierListFilter {
  organizationId: string;
  keyword?: string;
  settlement?: SupplierSettlement;
  /** 资源类型筛选：供应商管理左侧「机票/地接/酒店/门票」四个视图靠它。 */
  type?: SupplierType;
  /** 视图内细分筛选（地接四类 / 门票三渠道）。 */
  subType?: SupplierSubType;
  activeOnly: boolean;
  page: number;
  pageSize: number;
  sort: string;
  order: SortOrder;
}

/** 回收站列表过滤：不排序、不带 settlement——已删记录只按删除时间倒序看。 */
export interface SupplierRecycleBinFilter {
  organizationId: string;
  keyword?: string;
  page: number;
  pageSize: number;
}

export interface SupplierRecycleBinItem {
  id: string;
  name: string;
  type: SupplierType;
  settlement: SupplierSettlement;
  deletedAt: string;
}

type SupplierRecycleBinRow = {
  id: string;
  name: string;
  type: SupplierType;
  settlement: SupplierSettlement;
  deleted_at: string;
};

export interface SupplierCreateInput {
  name: string;
  type: SupplierType;
  /** 视图内细分（地接四类 / 门票三渠道）。 */
  subType?: SupplierSubType | null;
  contactName?: string | null;
  phone?: string | null;
  settlement: SupplierSettlement;
  remark?: string | null;
}

export interface SupplierUpdateInput {
  name?: string;
  type?: SupplierType;
  /** 视图内细分。undefined = 不改，null = 清空。 */
  subType?: SupplierSubType | null;
  contactName?: string | null;
  phone?: string | null;
  settlement?: SupplierSettlement;
  isActive?: boolean;
  remark?: string | null;
}

export interface SupplierRepository {
  list(filter: SupplierListFilter): Promise<{ items: SupplierRecord[]; total: number }>;
  create(organizationId: string, input: SupplierCreateInput): Promise<SupplierRecord>;
  /** `not_found` 表示该供应商不在当前组织（或已被删）。 */
  update(
    organizationId: string,
    supplierId: string,
    input: SupplierUpdateInput,
  ): Promise<SupplierRecord | 'not_found'>;
  /** `in_use` 表示被应付行引用，不能删（软删，行还留着供恢复）。 */
  delete(organizationId: string, supplierId: string): Promise<'deleted' | 'not_found' | 'in_use'>;
  /** 回收站：只列 deleted_at 不为空的供应商，按删除时间倒序。 */
  listDeleted(filter: SupplierRecycleBinFilter): Promise<{
    items: SupplierRecycleBinItem[];
    total: number;
  }>;
  /** `false` 表示该供应商不在回收站（不存在、已恢复、或不属于当前组织）。 */
  restore(organizationId: string, supplierId: string): Promise<boolean>;
}

/**
 * 关键词清洗：PostgREST 的 `ilike` 模式里，逗号会切断 in-list、括号与 `*` 是操作符、
 * `%` 是通配符、反斜杠是转义符。把它们换成空格，既不会让语法坏掉，
 * 也不会把用户输入的 `%` 当成「匹配一切」——那样搜「%」会返回整张表。
 */
export function sanitizeSupplierKeyword(value: string): string {
  return value
    .replace(/[,()*%\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class SupplierNameConflictError extends Error {
  constructor() {
    super('A supplier with this name already exists');
    this.name = 'SupplierNameConflictError';
  }
}

function optional(value: string | null): string | undefined {
  return value === null || value === '' ? undefined : value;
}

type SupplierMetrics = { orderCount: number; costTotal: number };

function toRecord(
  row: SupplierRow,
  metrics?: SupplierMetrics,
  createdByName?: string,
): SupplierRecord {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    subType: row.sub_type ?? null,
    contactName: optional(row.contact_name),
    phone: optional(row.phone),
    settlement: row.settlement,
    isActive: row.is_active,
    remark: optional(row.remark),
    createdByName,
    orderCount: metrics?.orderCount ?? 0,
    costTotal: metrics?.costTotal ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 一次取整页的聚合列。
 *
 * 不在 PostgREST 里做嵌套嵌入：supplier → order_payables → orders 是两层，
 * 嵌入写法会变成 `order_payables(...orders(...))` 再把结果在应用层展平，
 * 既难读也无法用 `count(distinct)`；RPC 里的 `group by supplier.id` 才是一次算完。
 * 空数组直接返回，避免 `p_supplier_ids = '{}'` 这种没意义的请求。
 */
export async function loadSupplierMetrics(
  client: ReturnType<typeof createRestClient>,
  organizationId: string,
  supplierIds: string[],
): Promise<Map<string, SupplierMetrics>> {
  const metrics = new Map<string, SupplierMetrics>();
  if (supplierIds.length === 0) return metrics;
  const rows = await client.rest<
    Array<{ supplier_id: string; order_count: number | string; cost_total: number | string }>
  >('rpc/list_supplier_metrics', {
    method: 'POST',
    organizationId,
    body: { p_supplier_ids: supplierIds },
  });
  for (const row of rows ?? []) {
    metrics.set(row.supplier_id, {
      orderCount: toNumber(row.order_count),
      costTotal: toNumber(row.cost_total),
    });
  }
  return metrics;
}

/** 单测入口：row → 契约类型 的纯映射（新增列都在这里，见 *_metrics.test.ts）。 */
export { toRecord as mapSupplierRow };

export function createSupabaseSupplierRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): SupplierRepository {
  const client = createRestClient(environment, token);

  /** 列表 / 新建 / 更新共用：一次补齐聚合列与添加人，避免逐行发请求。 */
  async function decorate(organizationId: string, rows: SupplierRow[]): Promise<SupplierRecord[]> {
    if (rows.length === 0) return [];
    const [metrics, names] = await Promise.all([
      loadSupplierMetrics(
        client,
        organizationId,
        rows.map((row) => row.id),
      ),
      loadMemberDisplayNames(
        client,
        organizationId,
        rows.map((row) => row.created_by),
      ),
    ]);
    return rows.map((row) =>
      toRecord(row, metrics.get(row.id), row.created_by ? names.get(row.created_by) : undefined),
    );
  }

  return {
    async list(filter) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${filter.organizationId}`);
      /**
       * 软删除后必须显式过滤：RLS 的 suppliers_select_reader 已经带 deleted_at IS NULL，
       * 但这里再写一次，语义就不依赖策略里那一行的存在（回收站策略是另加的一条 SELECT）。
       */
      query.set('deleted_at', 'is.null');
      query.set('select', COLUMNS);
      query.set('order', `${SORT_COLUMNS[filter.sort] ?? 'name'}.${filter.order}`);
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.activeOnly) query.set('is_active', 'eq.true');
      if (filter.settlement) query.set('settlement', `eq.${filter.settlement}`);
      // 资源类型：供应商管理左侧「机票/地接/酒店/门票」四个视图靠它。
      // 用 eq 精确匹配而不是 ilike——类型是公司配置里的短码，模糊匹配会把
      // 「名字里带酒店」的餐饮供应商误筛进来（keyword 就是这么做的）。
      if (filter.type) query.set('type', `eq.${filter.type}`);
      // 视图内细分筛选：地接页按四类、门票页按三渠道。
      if (filter.subType) query.set('sub_type', `eq.${filter.subType}`);
      if (filter.keyword) {
        const cleaned = sanitizeSupplierKeyword(filter.keyword);
        if (cleaned) query.set('name', `ilike.*${cleaned}*`);
      }

      const page = await client.restPage<SupplierRow>(`suppliers?${query.toString()}`, {
        organizationId: filter.organizationId,
      });
      const items = await decorate(filter.organizationId, page.rows);
      return { items, total: page.total };
    },

    async create(organizationId, input) {
      try {
        const rows = await client.rest<SupplierRow[]>('suppliers', {
          method: 'POST',
          organizationId,
          headers: { Prefer: 'return=representation' },
          body: {
            organization_id: organizationId,
            name: input.name,
            type: input.type,
            sub_type: input.subType ?? null,
            contact_name: input.contactName ?? null,
            phone: input.phone ?? null,
            settlement: input.settlement,
            remark: input.remark ?? null,
          },
        });
        const row = rows[0];
        if (!row) throw new Error('Supplier creation returned no row');
        // decorate 对非空 rows 必然返回同长度数组，[0] 永远存在，?? 右侧不可达
        /* v8 ignore next 1 */
        return (await decorate(organizationId, [row]))[0] ?? toRecord(row);
      } catch (cause) {
        if (cause instanceof RestConflictError) throw new SupplierNameConflictError();
        throw cause;
      }
    },

    async update(organizationId, supplierId, input) {
      /**
       * 只把**传了的**字段放进 PATCH。
       *
       * 这里不能用 `?? null` 统一兜底：`undefined` 的语义是「不修改」，
       * 兜成 null 会把没传的备注、联系人全部清空——一次改名顺手抹掉三条信息。
       */
      const body: Record<string, unknown> = {};
      if (input.name !== undefined) body.name = input.name;
      if (input.type !== undefined) body.type = input.type;
      if (input.subType !== undefined) body.sub_type = input.subType;
      if (input.contactName !== undefined) body.contact_name = input.contactName;
      if (input.phone !== undefined) body.phone = input.phone;
      if (input.settlement !== undefined) body.settlement = input.settlement;
      if (input.isActive !== undefined) body.is_active = input.isActive;
      if (input.remark !== undefined) body.remark = input.remark;

      try {
        const rows = await client.rest<SupplierRow[]>(
          `suppliers?organization_id=eq.${encodeURIComponent(organizationId)}&id=eq.${encodeURIComponent(supplierId)}`,
          {
            method: 'PATCH',
            organizationId,
            headers: { Prefer: 'return=representation' },
            body,
          },
        );
        const row = rows[0];
        if (!row) return 'not_found';
        // decorate 对非空 rows 必然返回同长度数组，[0] 永远存在，?? 右侧不可达
        /* v8 ignore next 1 */
        return (await decorate(organizationId, [row]))[0] ?? toRecord(row);
      } catch (cause) {
        if (cause instanceof RestConflictError) throw new SupplierNameConflictError();
        throw cause;
      }
    },

    async delete(organizationId, supplierId) {
      try {
        /**
         * 软删除走 SECURITY DEFINER 的 soft_delete_supplier：
         * 引用检查（order_payables / settlement_batches）与 deleted_by = auth.uid()
         * 都在函数里做，路由层拿不到也不需要拿当前用户 id。
         * 返回值是文本：deleted / not_found / in_use。
         */
        const result = await client.rest<string>('rpc/soft_delete_supplier', {
          method: 'POST',
          organizationId,
          body: { requested_supplier_id: supplierId },
        });
        if (result === 'in_use') return 'in_use';
        return result === 'deleted' ? 'deleted' : 'not_found';
      } catch (cause) {
        // 函数内的引用检查之外，外键仍是 RESTRICT：万一漏判也按占用处理。
        if (cause instanceof RestConflictError) return 'in_use';
        throw cause;
      }
    },

    async listDeleted(filter) {
      const query = new URLSearchParams();
      query.set('organization_id', `eq.${filter.organizationId}`);
      query.set('deleted_at', 'not.is.null');
      query.set('select', RECYCLE_BIN_COLUMNS);
      query.set('order', 'deleted_at.desc');
      query.set('limit', String(filter.pageSize));
      query.set('offset', String((filter.page - 1) * filter.pageSize));
      if (filter.keyword) {
        const cleaned = sanitizeSupplierKeyword(filter.keyword);
        if (cleaned) query.set('name', `ilike.*${cleaned}*`);
      }

      const page = await client.restPage<SupplierRecycleBinRow>(`suppliers?${query.toString()}`, {
        organizationId: filter.organizationId,
      });
      return {
        items: page.rows.map((row) => ({
          id: row.id,
          name: row.name,
          type: row.type,
          settlement: row.settlement,
          deletedAt: row.deleted_at,
        })),
        total: page.total,
      };
    },

    async restore(organizationId, supplierId) {
      const restoredId = await client.rest<string | null>('rpc/restore_supplier', {
        method: 'POST',
        organizationId,
        body: { requested_supplier_id: supplierId },
      });
      return Boolean(restoredId);
    },
  };
}

export function supplierRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): SupplierRepository {
  return environment.SUPPLIER_REPOSITORY ?? createSupabaseSupplierRepository(environment, token);
}
