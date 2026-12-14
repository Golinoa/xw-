import type {
  GroupTourStatus,
  ListLocalTourRegistrationsResponse,
  LocalTourRegistrationSource,
  LocalTourRegistrationStatus,
  LocalTourRosterSummary,
  SortOrder,
} from '@erp/contracts';
import { ERROR_CODES } from '@erp/contracts';
import { firstRpcRow } from '../../lib/rpc-result';
import type { RestClient } from '../../lib/rest-client';
import { createRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { maskPhone } from '../customers/customer-service';

/**
 * 报名名单的读模型。
 *
 * 名单不是新表：报名记录一直写在 `group_tour_bookings` 里，只是此前没有回读端点，
 * 页面只能提交报名看不到人。这里把「某个团期下的报名」按团期 id 过滤出来，
 * 顺带给出整集的汇总（人数/条数/已确认人数），让表格抬头和成团进度不必拿当前页去加。
 */

const ROSTER_COLUMNS = 'id,customer_name,phone,participant_count,status,source,note,created_at';

const DEPARTURE_COLUMNS = 'id,status,min_participants,max_participants';

export type LocalTourRosterSort = 'created_at' | 'customer_name' | 'participant_count';

export interface LocalTourRosterQuery {
  keyword?: string;
  order: SortOrder;
  page: number;
  pageSize: number;
  sort: LocalTourRosterSort;
  status?: LocalTourRegistrationStatus;
}

/**
 * 仓储层的报名行：字段就是数据库列，未做掩码也未做命名转换。
 *
 * 掩码留在 `toRosterResponse()` 里做，因为「要不要下发明文手机号」取决于调用者的权限，
 * 而权限只有路由知道；放进仓储会让仓储签名被迫携带一个与数据无关的布尔。
 */
export interface LocalTourRegistrationRecord {
  createdAt: string;
  customerName: string;
  id: string;
  participantCount: number;
  phone: string | null;
  remark: string | null;
  source: LocalTourRegistrationSource | null;
  status: LocalTourRegistrationStatus;
}

export interface LocalTourRosterPage {
  items: LocalTourRegistrationRecord[];
  page: number;
  pageSize: number;
  summary: LocalTourRosterSummary;
  total: number;
}

export interface LocalTourRosterRepository {
  /**
   * 团期不存在或不属于当前组织时返回 `null`（路由转 404）。
   * 返回空列表会让人以为「团期在、只是还没人报名」，两种情况的处理完全不同。
   */
  list(input: {
    organizationId: string;
    query: LocalTourRosterQuery;
    tourId: string;
  }): Promise<LocalTourRosterPage | null>;
  /**
   * 改一条报名的状态。返回 `null` 表示这条报名不在该团期下（路由转 404）：
   * 用「成功但什么也没改」表示找不到，会让取消报名看起来生效了而名单里仍是原状态。
   */
  updateStatus(input: {
    organizationId: string;
    registrationId: string;
    status: LocalTourRegistrationStatus;
    tourId: string;
  }): Promise<LocalTourRegistrationStatus | null>;
}

/**
 * 关键词清洗。
 *
 * PostgREST 的 `or=(...)` 表达式没有参数化绑定：逗号分隔条件、括号分组、`*` 与 `_`
 * 是 ilike 通配符、双引号是引用、反斜杠是转义。用户输入里带这些字符时不剥掉，
 * 轻则 400，重则把「搜人」改写成别的查询。这里只保留可见字符，长度与契约上限一致。
 */
export function sanitizeRosterKeyword(raw: string): string {
  return raw
    .replace(/[,()*"%\\_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
}

/**
 * 出参装配：掩码手机号恒有，明文按权限附带，空备注/空来源不占字段。
 *
 * `phoneMasked` 必填而不是可选：前端表格要稳定地显示一列「电话」，
 * 少字段会逼前端在每个渲染点写 `??`，而「没有手机号」是真实业务状态。
 */
export function toRosterResponse(
  page: LocalTourRosterPage,
  options: { includeSensitivePhone: boolean },
): ListLocalTourRegistrationsResponse {
  return {
    items: page.items.map((row) => ({
      id: row.id,
      customerName: row.customerName,
      phoneMasked: row.phone ? maskPhone(row.phone) : '',
      participantCount: row.participantCount,
      status: row.status,
      createdAt: row.createdAt,
      ...(options.includeSensitivePhone && row.phone ? { phone: row.phone } : {}),
      ...(row.remark ? { remark: row.remark } : {}),
      ...(row.source ? { source: row.source } : {}),
    })),
    total: page.total,
    page: page.page,
    pageSize: page.pageSize,
    summary: page.summary,
  };
}

type DepartureRow = {
  id: string;
  max_participants: number | null;
  min_participants: number;
  status: string;
};

type BookingRow = {
  created_at: string;
  customer_name: string;
  id: string;
  note: string | null;
  participant_count: number;
  phone: string | null;
  source: string | null;
  status: string;
};

type SummaryRow = {
  confirmed_participant_count: number;
  participant_count: number;
  registration_count: number;
  status: string;
};

function toRecord(row: BookingRow): LocalTourRegistrationRecord {
  return {
    id: row.id,
    customerName: row.customer_name,
    phone: row.phone,
    participantCount: row.participant_count,
    // 列上有 CHECK 约束限定取值，这里只做类型收窄；出现越界值说明迁移被改坏了。
    status: row.status as LocalTourRegistrationStatus,
    source: (row.source as LocalTourRegistrationSource | null) ?? null,
    remark: row.note,
    createdAt: row.created_at,
  };
}

/**
 * 汇总走库函数而不是再拉一遍全表：PostgREST 的聚合要 `select=count()` 分组，
 * 三种口径（条数/人数/已确认人数）凑不齐一次请求，而分页列表本来就要精确总数。
 */
async function loadSummary(
  client: RestClient,
  organizationId: string,
  departure: DepartureRow,
): Promise<LocalTourRosterSummary | null> {
  const rows = await client.rest<SummaryRow[]>('rpc/local_tour_roster_summary', {
    method: 'POST',
    organizationId,
    body: { requested_departure_id: departure.id },
  });
  const row = rows[0];
  if (!row || row.status === 'tour_not_found') return null;
  if (row.status !== 'ok') {
    throw new ApiHttpError(
      403,
      ERROR_CODES.FORBIDDEN,
      'The local tour roster is not readable for this account',
    );
  }
  return {
    registrationCount: row.registration_count,
    participantCount: row.participant_count,
    confirmedParticipantCount: row.confirmed_participant_count,
    minParticipants: departure.min_participants,
    ...(departure.max_participants === null ? {} : { maxParticipants: departure.max_participants }),
    departureStatus: departure.status as GroupTourStatus,
  };
}

export function createSupabaseLocalTourRosterRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): LocalTourRosterRepository {
  const client = createRestClient(environment, token);

  return {
    async list({ organizationId, tourId, query }) {
      const departures = await client.rest<DepartureRow[]>(
        `group_tour_departures?id=eq.${encodeURIComponent(tourId)}&organization_id=eq.${encodeURIComponent(organizationId)}&select=${DEPARTURE_COLUMNS}`,
        { organizationId },
      );
      const departure = departures[0];
      if (!departure) return null;

      const search = new URLSearchParams();
      search.set('organization_id', `eq.${organizationId}`);
      search.set('departure_id', `eq.${tourId}`);
      search.set('select', ROSTER_COLUMNS);
      // sort 来自契约白名单（真实列名），无法被调用方改写成任意标识符。
      search.set('order', `${query.sort}.${query.order}`);
      search.set('limit', String(query.pageSize));
      search.set('offset', String((query.page - 1) * query.pageSize));
      if (query.status) search.set('status', `eq.${query.status}`);
      const keyword = sanitizeRosterKeyword(query.keyword ?? '');
      if (keyword) {
        search.set('or', `(customer_name.ilike.*${keyword}*,phone.ilike.*${keyword}*)`);
      }

      const rosterPage = await client.restPage<BookingRow>(
        `group_tour_bookings?${search.toString()}`,
        { organizationId },
      );
      const summary = await loadSummary(client, organizationId, departure);
      if (!summary) return null;

      return {
        items: rosterPage.rows.map(toRecord),
        total: rosterPage.total,
        page: query.page,
        pageSize: query.pageSize,
        summary,
      };
    },

    async updateStatus({ organizationId, registrationId, status, tourId }) {
      const result = await client.rest<
        { status?: string | null } | Array<{ status?: string | null }>
      >('rpc/update_local_tour_registration_status', {
        method: 'POST',
        organizationId,
        body: {
          requested_departure_id: tourId,
          requested_registration_id: registrationId,
          requested_status: status,
        },
      });
      // 这个函数是 RETURNS jsonb，PostgREST 给的是对象；按数组取下标会永远拿到 undefined，
      // 表现成「状态已改但接口回 404」。
      const row = firstRpcRow(result);
      if (!row || row.status === 'registration_not_found') return null;
      if (row.status !== 'updated') {
        throw new ApiHttpError(
          403,
          ERROR_CODES.FORBIDDEN,
          'The registration status cannot be changed for this account',
        );
      }
      return status;
    },
  };
}

export function localTourRosterRepository(
  environment: ApiEnvironment['Bindings'],
  token: string,
): LocalTourRosterRepository {
  return (
    environment.LOCAL_TOUR_ROSTER_REPOSITORY ??
    createSupabaseLocalTourRosterRepository(environment, token)
  );
}
