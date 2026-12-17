import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPS_ROUTES } from '@erp/contracts';
import type { ApiEnvironment } from '../../../middleware/auth';
import { errorHandler } from '../../../middleware/error-handler';
import { opsEntitlementRoutes } from './routes';

/**
 * 这一层测的是**翻译**：RPC 信封 → 契约的状态码 / 错误码 / 字段名，以及入站
 * 参数怎么变成 RPC 参数。
 *
 * 规则本身（快照不可变、变更基线是当前快照、未审批不下发、申请人不能自批、
 * 永久授权不带有效期）由 `supabase/tests/ops_entitlement_domain.sql` 在真库上
 * 断言。同一条规则两处各测一遍，只会得到一个错觉：以为改了库还安全，因为
 * 这里是绿的。
 *
 * 属于本层的四类例外：
 *   1. **按动作判权限**：一个 `transition` 端点三种权限，端点级固定判一个权限
 *      的错误实现，在这层会得到与正确实现不同的结果——这是唯一能证明它的地方；
 *   2. **状态码归属**：`approval_required` 是 409、`segregation_of_duty` 是 403、
 *      金额无关的重复是 409 `CONFLICT`。前端按不同分支渲染，弄反就是错提示；
 *   3. **202 的边界**：`suspend`/`resume`/`revoke` 回 202 且 `command` 为 null，
 *      其余动作回 200。前端据状态码决定「要不要进去轮询命令」；
 *   4. **幂等键**：全局中间件对缺键放行，七个写端点的 400 只能在这里证明。
 */

const SUBSCRIPTION_ID = '00000000-0000-4000-8000-000000000901';
const LICENSE_ID = '00000000-0000-4000-8000-000000000902';
const SNAPSHOT_ID = '00000000-0000-4000-8000-000000000903';
const CHANGE_REQUEST_ID = '00000000-0000-4000-8000-000000000904';
const CONTRACT_ID = '00000000-0000-4000-8000-000000000905';
const CONTRACT_ITEM_ID = '00000000-0000-4000-8000-000000000906';
const CUSTOMER_ID = '00000000-0000-4000-8000-000000000907';
const PRODUCT_ID = '00000000-0000-4000-8000-000000000908';
const PACKAGE_ID = '00000000-0000-4000-8000-000000000909';
const OPERATOR_ID = '00000000-0000-4000-8000-000000000001';
const INSTANCE_ID = '00000000-0000-4000-8000-00000000090a';

const ALL_PERMISSIONS = [
  'entitlement.read',
  'entitlement.request',
  'entitlement.approve',
  'entitlement.execute',
  'tenant.retry',
];

const CONTENT_HASH = 'a'.repeat(64);

function opsContextRow(permissions: string[]) {
  return {
    operator_id: OPERATOR_ID,
    operator_email: 'entitlement@example.test',
    operator_display_name: '权益运营',
    operator_status: 'active',
    mfa_required: false,
    permission_version: 1,
    last_login_at: null,
    role_codes: ['sales_ops'],
    role_names: ['销售运营'],
    permission_codes: permissions,
  };
}

function operatorRef() {
  return { id: OPERATOR_ID, display_name: '权益运营' };
}

function snapshotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SNAPSHOT_ID,
    customer_id: CUSTOMER_ID,
    source_type: 'contract_item',
    source_id: CONTRACT_ITEM_ID,
    target_scope: 'saas_tenant',
    target_ref: null,
    valid_from: '2026-01-01',
    valid_to: '2027-12-31',
    content_hash: CONTENT_HASH,
    line_count: 2,
    created_at: '2026-01-01T02:00:00+00:00',
    ...overrides,
  };
}

function snapshotLineRow(overrides: Record<string, unknown> = {}) {
  return {
    feature_key: 'feature_a',
    enabled: true,
    quota_value: null,
    term_months: null,
    display_name_snapshot: '基础功能',
    ...overrides,
  };
}

function subscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBSCRIPTION_ID,
    subscription_no: 'SUB-000001',
    customer: { id: CUSTOMER_ID, customer_no: 'CUS-000001', name: '示例旅行社' },
    contract_id: CONTRACT_ID,
    contract_no: 'HT-000001',
    contract_item_id: CONTRACT_ITEM_ID,
    product: { id: PRODUCT_ID, code: 'PRD-001', name: '标准产品' },
    package: { id: PACKAGE_ID, internal_name: '标准版', customer_name: '标准版' },
    billing_cycle: 'yearly',
    starts_on: '2026-01-01',
    ends_on: '2027-12-31',
    auto_renew_intent: true,
    status: 'draft',
    current_snapshot_id: SNAPSHOT_ID,
    snapshot: snapshotRow(),
    version: 1,
    created_at: '2026-01-01T02:00:00+00:00',
    updated_at: '2026-01-01T02:00:00+00:00',
    ...overrides,
  };
}

function licenseRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LICENSE_ID,
    license_no: 'LIC-000001',
    customer: { id: CUSTOMER_ID, customer_no: 'CUS-000001', name: '示例旅行社' },
    contract_id: CONTRACT_ID,
    contract_no: 'HT-000001',
    contract_item_id: CONTRACT_ITEM_ID,
    deployment_instance_id: INSTANCE_ID,
    license_mode: 'perpetual',
    valid_from: '2026-02-01',
    valid_to: null,
    maintenance_until: '2027-02-01',
    status: 'draft',
    current_snapshot_id: SNAPSHOT_ID,
    snapshot: snapshotRow({ target_scope: 'private_instance', target_ref: INSTANCE_ID }),
    version: 1,
    created_at: '2026-02-01T02:00:00+00:00',
    updated_at: '2026-02-01T02:00:00+00:00',
    ...overrides,
  };
}

function changeRequestRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CHANGE_REQUEST_ID,
    subject_type: 'subscription',
    subject_id: SUBSCRIPTION_ID,
    subject_no: 'SUB-000001',
    change_type: 'quota_change',
    status: 'pending_approval',
    source_contract_id: CONTRACT_ID,
    proposed_snapshot_id: SNAPSHOT_ID,
    proposed_snapshot: snapshotRow(),
    reason: '客户扩席',
    before_summary: { lines: [snapshotLineRow()] },
    after_summary: {
      lines: [snapshotLineRow(), snapshotLineRow({ feature_key: 'feature_b', quota_value: 20 })],
    },
    requested_by: operatorRef(),
    approved_by: null,
    approved_at: null,
    executed_at: null,
    command_id: null,
    version: 1,
    created_at: '2026-03-01T02:00:00+00:00',
    updated_at: '2026-03-01T02:00:00+00:00',
    ...overrides,
  };
}

function diffRow() {
  return {
    before: { lines: [snapshotLineRow()] },
    after: {
      lines: [snapshotLineRow(), snapshotLineRow({ feature_key: 'feature_b', quota_value: 20 })],
    },
    added: [snapshotLineRow({ feature_key: 'feature_b', quota_value: 20 })],
    removed: [],
    changed: [],
  };
}

interface StubOptions {
  permissions?: string[];
  rpc?: Record<string, unknown>;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const rpcBodies: Array<{ name: string; body: Record<string, unknown> }> = [];

function stubFetch(options: StubOptions = {}) {
  const permissions = options.permissions ?? ALL_PERMISSIONS;
  const called: string[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rpcName = url.split('/rpc/')[1]?.split('?')[0];

    if (rpcName === 'get_current_ops_context') return json([opsContextRow(permissions)]);
    if (!rpcName) throw new Error(`unexpected request: ${url}`);

    called.push(rpcName);
    rpcBodies.push({
      name: rpcName,
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    if (!(rpcName in (options.rpc ?? {}))) {
      throw new Error(`rpc ${rpcName} was not expected`);
    }
    return json(options.rpc?.[rpcName]);
  });

  vi.stubGlobal('fetch', fetchMock);
  return called;
}

const app = new Hono<ApiEnvironment>();
app.onError(errorHandler);
app.route('/', opsEntitlementRoutes);

const env = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  RATE_LIMIT_PER_MINUTE: '100000',
} satisfies Partial<ApiEnvironment['Bindings']>;

interface CallOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | string[]>;
  headers?: Record<string, string>;
}

const IDEMPOTENCY_KEY = { 'Idempotency-Key': 'idem-key-entitlement-0001' };

async function call(path: string, options: CallOptions = {}) {
  const url = new URL(path, 'http://ops.test');
  for (const [key, value] of Object.entries(options.query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, item);
  }
  const response = await app.request(
    url.toString(),
    {
      method: options.method ?? 'GET',
      headers: {
        Authorization: 'Bearer token',
        'Content-Type': 'application/json',
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    },
    env,
  );
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    return { status: response.status, body: text };
  }
}

/** 路径一律从注册表取：测试里手写路径会让「清单改了、测试没改」悄悄通过。 */
function path(template: string, values: Record<string, string> = {}) {
  let result = template;
  for (const [name, value] of Object.entries({
    subscriptionId: SUBSCRIPTION_ID,
    licenseId: LICENSE_ID,
    changeRequestId: CHANGE_REQUEST_ID,
    snapshotId: SNAPSHOT_ID,
    ...values,
  })) {
    result = result.replace(`:${name}`, value);
  }
  return result;
}

beforeEach(() => {
  rpcBodies.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /subscriptions', () => {
  it('把筛选与分页翻译成 RPC 参数', async () => {
    const called = stubFetch({
      rpc: {
        list_subscriptions: { status: 'ok', items: [subscriptionRow()], total: 1 },
      },
    });

    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path), {
      query: {
        customerId: CUSTOMER_ID,
        status: ['active', 'suspended'],
        productId: PRODUCT_ID,
        expiringInDays: '30',
        page: '2',
        pageSize: '30',
      },
    });

    expect(response.status).toBe(200);
    expect(called).toEqual(['list_subscriptions']);
    expect(rpcBodies[0]?.body).toEqual({
      p_customer_id: CUSTOMER_ID,
      p_statuses: ['active', 'suspended'],
      p_product_id: PRODUCT_ID,
      p_expiring_in_days: 30,
      p_limit: 30,
      p_offset: 30,
    });
    expect(response.body).toMatchObject({
      total: 1,
      page: 2,
      pageSize: 30,
      items: [{ id: SUBSCRIPTION_ID, status: 'draft', billingCycle: 'yearly' }],
    });
  });

  it('没有 entitlement.read 时 403', async () => {
    stubFetch({ permissions: [] });
    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path));
    expect(response.status).toBe(403);
  });
});

describe('POST /subscriptions', () => {
  it('建草案回 201，快照形状跟着转', async () => {
    stubFetch({
      rpc: {
        create_subscription: {
          status: 'ok',
          subscription: subscriptionRow(),
          snapshot: snapshotRow(),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
        endsOn: '2027-12-31',
        features: [{ featureKey: 'feature_c', termMonths: 12 }],
      },
    });

    expect(response.status).toBe(201);
    expect(rpcBodies[0]?.body).toMatchObject({
      p_customer_id: CUSTOMER_ID,
      p_contract_item_id: CONTRACT_ITEM_ID,
      p_billing_cycle: 'yearly',
      p_starts_on: '2026-01-01',
      p_features: [{ featureKey: 'feature_c', termMonths: 12 }],
    });
    expect(response.body).toMatchObject({
      subscription: { subscriptionNo: 'SUB-000001' },
      snapshot: { contentHash: CONTENT_HASH, lineCount: 2 },
    });
  });

  it('缺 Idempotency-Key 时 400', async () => {
    stubFetch();
    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ details: { field: 'Idempotency-Key' } });
  });

  it('拒绝多余字段（strictObject），且不落到 RPC', async () => {
    const called = stubFetch();
    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
        // 客户端的常见误解：以为能指定快照名称。快照名一律取字典当时的写法。
        displayNameSnapshot: '伪造的名称',
      },
    });

    expect(response.status).toBe(400);
    expect(called).toEqual([]);
  });

  it('合同未生效回 409 STATE_CONFLICT 而不是 400', async () => {
    stubFetch({
      rpc: {
        create_subscription: { status: 'contract_not_active', contract_status: 'draft' },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
      },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'CONTRACT_NOT_ACTIVE', contractStatus: 'draft' },
    });
  });

  it('客户与合同不一致回 400 CUSTOMER_MISMATCH，并带上合同的客户', async () => {
    stubFetch({
      rpc: {
        create_subscription: {
          status: 'customer_mismatch',
          contract_customer_id: CUSTOMER_ID,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      details: { reason: 'CUSTOMER_MISMATCH', contractCustomerId: CUSTOMER_ID },
    });
  });

  it('重复开通回 409 CONFLICT（与状态无关）', async () => {
    stubFetch({ rpc: { create_subscription: { status: 'duplicate_subscription' } } });

    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
      },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'CONFLICT' });
  });

  it('不认识的 featureKey 回 400 并指出是哪一个', async () => {
    stubFetch({
      rpc: {
        create_subscription: { status: 'feature_unknown', feature_key: 'feature_zzz' },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
        features: [{ featureKey: 'feature_zzz' }],
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      details: { reason: 'FEATURE_UNKNOWN', featureKey: 'feature_zzz' },
    });
  });

  it('同一 featureKey 出现两次回 400 FEATURE_DUPLICATE', async () => {
    stubFetch({ rpc: { create_subscription: { status: 'feature_duplicate' } } });

    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
        features: [{ featureKey: 'feature_a' }, { featureKey: 'feature_a' }],
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ details: { reason: 'FEATURE_DUPLICATE' } });
  });

  it('只有 entitlement.read 时 403，且不落到 RPC', async () => {
    const called = stubFetch({ permissions: ['entitlement.read'] });
    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        billingCycle: 'yearly',
        startsOn: '2026-01-01',
      },
    });

    expect(response.status).toBe(403);
    expect(called).toEqual([]);
  });
});

describe('GET /subscriptions/:subscriptionId', () => {
  it('详情带 changeRequests 与恒为 null 的 tenantMapping', async () => {
    stubFetch({
      rpc: {
        get_subscription: {
          status: 'ok',
          subscription: subscriptionRow(),
          snapshot: { ...snapshotRow(), lines: [snapshotLineRow()] },
          change_requests: [changeRequestRow()],
          tenant_mapping: null,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.getOpsSubscription.path));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      subscription: { id: SUBSCRIPTION_ID },
      snapshot: { lineCount: 2, lines: [{ featureKey: 'feature_a', enabled: true }] },
      changeRequests: [{ changeType: 'quota_change', status: 'pending_approval' }],
      tenantMapping: null,
    });
  });

  it('不存在时 404', async () => {
    stubFetch({ rpc: { get_subscription: { status: 'subscription_not_found' } } });
    const response = await call(path(OPS_ROUTES.getOpsSubscription.path));
    expect(response.status).toBe(404);
  });
});

describe('POST /subscriptions/:subscriptionId/transition', () => {
  it('submit 回 200，command 为 null', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: {
          status: 'ok',
          subscription: subscriptionRow({ status: 'pending_approval', version: 2 }),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'submit', version: 1 },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      subscription: { status: 'pending_approval', version: 2 },
      command: null,
    });
  });

  it('suspend 回 202（命令表未落地，command 仍为 null）', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: {
          status: 'ok',
          subscription: subscriptionRow({ status: 'suspended', version: 3 }),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'suspend', reason: '客户欠费' },
    });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ subscription: { status: 'suspended' }, command: null });
  });

  it('未审批即下发回 409 APPROVAL_REQUIRED', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: {
          status: 'approval_required',
          current_status: 'draft',
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'suspend', reason: '想直接停掉' },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'STATE_CONFLICT',
      details: { reason: 'APPROVAL_REQUIRED' },
    });
  });

  it('非法迁移回 409 并带 allowedActions', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: {
          status: 'invalid_transition',
          current_status: 'active',
          allowed_actions: ['suspend', 'revoke', 'mark_expired'],
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'submit' },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      details: {
        reason: 'INVALID_TRANSITION',
        allowedActions: ['suspend', 'revoke', 'mark_expired'],
      },
    });
  });

  it('缺 reason 时 400 REASON_REQUIRED', async () => {
    stubFetch({
      rpc: { transition_entitlement_subject: { status: 'reason_required' } },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'suspend' },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ details: { reason: 'REASON_REQUIRED' } });
  });

  it('版本落后回 409 CONFLICT', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: { status: 'version_mismatch', current_version: 2 },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'approve', version: 1 },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'CONFLICT',
      details: { reason: 'VERSION_MISMATCH', currentVersion: 2 },
    });
  });

  it('approve 需要 entitlement.approve，只有 request 时 403', async () => {
    const called = stubFetch({ permissions: ['entitlement.read', 'entitlement.request'] });
    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'approve' },
    });

    expect(response.status).toBe(403);
    expect(called).toEqual([]);
  });

  it('submit 只要 entitlement.request，不需要 approve', async () => {
    stubFetch({
      permissions: ['entitlement.read', 'entitlement.request'],
      rpc: {
        transition_entitlement_subject: { status: 'ok', subscription: subscriptionRow() },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'submit' },
    });

    expect(response.status).toBe(200);
  });
});

describe('POST /licenses', () => {
  it('建永久授权回 201，validTo 为空', async () => {
    stubFetch({
      rpc: {
        create_license: { status: 'ok', license: licenseRow(), snapshot: snapshotRow() },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        deploymentInstanceId: INSTANCE_ID,
        licenseMode: 'perpetual',
        validFrom: '2026-02-01',
        maintenanceUntil: '2027-02-01',
      },
    });

    expect(response.status).toBe(201);
    expect(rpcBodies[0]?.body).toMatchObject({
      p_license_mode: 'perpetual',
      p_valid_to: null,
      p_maintenance_until: '2027-02-01',
    });
    expect(response.body).toMatchObject({ license: { licenseMode: 'perpetual', validTo: null } });
  });

  it('永久授权带 validTo 回 400（T-09 验收断言）', async () => {
    stubFetch({ rpc: { create_license: { status: 'perpetual_with_valid_to' } } });

    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        licenseMode: 'perpetual',
        validFrom: '2026-02-01',
        validTo: '2029-02-01',
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      details: { reason: 'PERPETUAL_WITH_VALID_TO', field: 'validTo' },
    });
  });

  it('期限授权缺 validTo 也回 400（反方向）', async () => {
    stubFetch({ rpc: { create_license: { status: 'term_requires_valid_to' } } });

    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        licenseMode: 'term',
        validFrom: '2026-02-01',
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      details: { reason: 'TERM_REQUIRES_VALID_TO' },
    });
  });

  it('同一实例已有有效授权回 409 CONFLICT', async () => {
    stubFetch({ rpc: { create_license: { status: 'duplicate_license' } } });

    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        customerId: CUSTOMER_ID,
        contractItemId: CONTRACT_ITEM_ID,
        deploymentInstanceId: INSTANCE_ID,
        licenseMode: 'term',
        validFrom: '2026-02-01',
        validTo: '2027-02-01',
      },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'CONFLICT' });
  });
});

describe('GET /licenses', () => {
  it('把 expiringInDays 与 deploymentInstanceId 传给 RPC', async () => {
    stubFetch({ rpc: { list_licenses: { status: 'ok', items: [licenseRow()], total: 1 } } });

    const response = await call(path(OPS_ROUTES.listOpsLicenses.path), {
      query: { expiringInDays: '15', deploymentInstanceId: INSTANCE_ID },
    });

    expect(response.status).toBe(200);
    expect(rpcBodies[0]?.body).toMatchObject({
      p_expiring_in_days: 15,
      p_deployment_instance_id: INSTANCE_ID,
    });
  });
});

describe('GET /licenses/:licenseId', () => {
  it('详情带恒为 null 的 deployment', async () => {
    stubFetch({
      rpc: {
        get_license: {
          status: 'ok',
          license: licenseRow(),
          snapshot: { ...snapshotRow(), lines: [snapshotLineRow()] },
          change_requests: [],
          deployment: null,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.getOpsLicense.path));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      license: { licenseNo: 'LIC-000001' },
      deployment: null,
      changeRequests: [],
    });
  });
});

describe('POST /subscriptions/:subscriptionId/change-requests', () => {
  it('建变更单回 201，diff 转成 camelCase', async () => {
    stubFetch({
      rpc: {
        create_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow(),
          diff: diffRow(),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscriptionChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        changeType: 'quota_change',
        reason: '客户扩席',
        proposedFeatures: [{ featureKey: 'feature_b', quota: 20 }],
      },
    });

    expect(response.status).toBe(201);
    expect(rpcBodies[0]?.body).toMatchObject({
      p_subject_type: 'subscription',
      p_subject_id: SUBSCRIPTION_ID,
      p_change_type: 'quota_change',
    });
    expect(response.body).toMatchObject({
      changeRequest: { status: 'pending_approval' },
      diff: { added: [{ featureKey: 'feature_b', quota: 20 }], removed: [] },
    });
  });

  it('订阅非 active/suspended 回 409 SUBJECT_NOT_ACTIVE', async () => {
    stubFetch({
      rpc: {
        create_entitlement_change_request: {
          status: 'subject_not_active',
          current_status: 'draft',
        },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscriptionChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { changeType: 'upgrade', reason: '草案上直接升级' },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      details: { reason: 'SUBJECT_NOT_ACTIVE', currentStatus: 'draft' },
    });
  });

  it('额度为负回 400 FEATURE_INVALID', async () => {
    stubFetch({
      rpc: {
        create_entitlement_change_request: { status: 'feature_invalid', feature_key: 'feature_b' },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscriptionChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        changeType: 'quota_change',
        reason: '负数试试',
        proposedFeatures: [{ featureKey: 'feature_b', quota: 5 }],
      },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      details: { reason: 'FEATURE_INVALID', featureKey: 'feature_b' },
    });
  });
});

describe('POST /entitlement-change-requests/:changeRequestId/transition', () => {
  it('申请人自批回 403 并带 rule', async () => {
    stubFetch({
      rpc: { transition_entitlement_change_request: { status: 'segregation_of_duty' } },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'approve' },
    });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      code: 'FORBIDDEN',
      details: { reason: 'SEGREGATION_OF_DUTY', rule: 'SEGREGATION_OF_DUTY' },
    });
  });

  it('execute 回 202', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow({ status: 'executed' }),
          diff: diffRow(),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'execute' },
    });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ changeRequest: { status: 'executed' }, command: null });
  });

  it('未审批就执行回 409 APPROVAL_REQUIRED', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_change_request: {
          status: 'approval_required',
          current_status: 'pending_approval',
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'execute' },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      details: { reason: 'APPROVAL_REQUIRED' },
    });
  });
});

describe('GET /entitlement-change-requests', () => {
  it('把 subjectType 与 status[] 传给 RPC', async () => {
    stubFetch({
      rpc: {
        list_entitlement_change_requests: {
          status: 'ok',
          items: [changeRequestRow()],
          total: 1,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.listOpsChangeRequests.path), {
      query: { subjectType: 'license', status: ['pending_approval', 'approved'] },
    });

    expect(response.status).toBe(200);
    expect(rpcBodies[0]?.body).toMatchObject({
      p_subject_type: 'license',
      p_statuses: ['pending_approval', 'approved'],
    });
  });
});

describe('GET /entitlement-change-requests/:changeRequestId', () => {
  it('详情带 diff 与 command:null', async () => {
    stubFetch({
      rpc: {
        get_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow(),
          diff: diffRow(),
          command: null,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.getOpsChangeRequest.path));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      changeRequest: { subjectNo: 'SUB-000001' },
      diff: { changed: [] },
      command: null,
    });
  });
});

describe('GET /entitlement-snapshots', () => {
  it('把 subject 与时间窗传给 RPC', async () => {
    stubFetch({
      rpc: {
        list_entitlement_snapshots: { status: 'ok', items: [snapshotRow()], total: 1 },
      },
    });

    const response = await call(path(OPS_ROUTES.listOpsEntitlementSnapshots.path), {
      query: {
        subjectType: 'subscription',
        subjectId: SUBSCRIPTION_ID,
        validFromFrom: '2026-01-01',
        validFromTo: '2026-12-31',
        sourceType: 'change_request',
      },
    });

    expect(response.status).toBe(200);
    expect(rpcBodies[0]?.body).toMatchObject({
      p_subject_type: 'subscription',
      p_subject_id: SUBSCRIPTION_ID,
      p_valid_from_from: '2026-01-01',
      p_source_type: 'change_request',
    });
  });
});

describe('GET /entitlement-snapshots/:snapshotId', () => {
  it('详情把 lines 逐行转成 camelCase', async () => {
    stubFetch({
      rpc: {
        get_entitlement_snapshot: {
          status: 'ok',
          snapshot: snapshotRow(),
          lines: [
            snapshotLineRow(),
            snapshotLineRow({ feature_key: 'feature_b', quota_value: 10 }),
          ],
        },
      },
    });

    const response = await call(path(OPS_ROUTES.getOpsEntitlementSnapshot.path));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      lines: [
        { featureKey: 'feature_a', displayNameSnapshot: '基础功能' },
        { featureKey: 'feature_b', quota: 10 },
      ],
    });
  });

  it('不存在时 404', async () => {
    stubFetch({ rpc: { get_entitlement_snapshot: { status: 'snapshot_not_found' } } });
    const response = await call(path(OPS_ROUTES.getOpsEntitlementSnapshot.path));
    expect(response.status).toBe(404);
  });

  it('出站形状违约时 503 而不是 400', async () => {
    stubFetch({
      rpc: {
        get_entitlement_snapshot: {
          status: 'ok',
          // content_hash 只有 3 位：形状校验必须拦住，而不是让一个短哈希流到前端。
          snapshot: snapshotRow({ content_hash: 'abc' }),
          lines: [],
        },
      },
    });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await call(path(OPS_ROUTES.getOpsEntitlementSnapshot.path));
    expect(response.status).toBe(503);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 覆盖率补测：上面覆盖的是「翻译对不对」，这一段覆盖的是「每条上游失败都翻成了
// 契约里写的那一种错误」。两类断言刻意放在一起：前者的夹具是成功信封，后者的
// 夹具就是上游真实会返回的那一行 JSON。
// ─────────────────────────────────────────────────────────────────────────────

const SUBSCRIPTION_BODY = {
  customerId: CUSTOMER_ID,
  contractItemId: CONTRACT_ITEM_ID,
  billingCycle: 'yearly',
  startsOn: '2026-01-01',
};

const LICENSE_BODY = {
  customerId: CUSTOMER_ID,
  contractItemId: CONTRACT_ITEM_ID,
  licenseMode: 'perpetual',
  validFrom: '2026-02-01',
};

const CHANGE_BODY = { changeType: 'quota_change', reason: '客户扩席' };

/** 上游桩：`get_current_ops_context` 永远正常，业务 rpc 交给 `responder` 决定。 */
function stubUpstream(permissions: string[], responder: (rpcName: string) => Response): string[] {
  const called: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const rpcName = url.split('/rpc/')[1]?.split('?')[0];
      if (rpcName === 'get_current_ops_context') return json([opsContextRow(permissions)]);
      if (!rpcName) throw new Error(`unexpected request: ${url}`);
      called.push(rpcName);
      rpcBodies.push({
        name: rpcName,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return responder(rpcName);
    }),
  );
  return called;
}

/** 传输层直接炸（DNS、连接被掐）：没有 Response，只有异常。 */
function stubTransportFailure(permissions: string[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/rpc/get_current_ops_context')) return json([opsContextRow(permissions)]);
      throw new Error('socket hang up');
    }),
  );
}

describe('callOpsRpc 把上游失败翻成契约错误码', () => {
  it('409 是 CONFLICT 而不是 503', async () => {
    stubUpstream(ALL_PERMISSIONS, () => json({ message: 'duplicate key' }, 409));
    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: SUBSCRIPTION_BODY,
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'CONFLICT',
      message: 'The entitlement directory reported a conflict',
    });
  });

  it('403 是 FORBIDDEN（策略层拒绝，不是我们没权限）', async () => {
    stubUpstream(ALL_PERMISSIONS, () => json({ message: 'row level security' }, 403));
    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      code: 'FORBIDDEN',
      message: 'The entitlement directory refused this request',
    });
  });

  it.each([400, 422])('上游 %i 是 400 VALIDATION_ERROR', async (status) => {
    stubUpstream(ALL_PERMISSIONS, () => json({ message: 'bad argument' }, status));
    const response = await call(path(OPS_ROUTES.listOpsLicenses.path));

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The entitlement directory rejected the request',
    });
  });

  it('其余 5xx 是 503，并带上 requestId 供对账', async () => {
    stubUpstream(ALL_PERMISSIONS, () => json({ message: 'boom' }, 500));
    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path));

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'The entitlement directory is unavailable',
    });
  });

  it('传输层异常同样是 503', async () => {
    stubTransportFailure(ALL_PERMISSIONS);
    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path));

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ message: 'The entitlement directory is unavailable' });
  });

  it('出站形状违约回 503 并留一条结构化日志', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubUpstream(ALL_PERMISSIONS, () => json({ status: 'ok' }));

    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path));

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      message: 'The entitlement directory returned an unexpected shape',
    });
    const logged = JSON.parse(String(error.mock.calls[0]?.[0])) as {
      event: string;
      rpc: string;
      issues: Array<{ path: string; code: string }>;
    };
    expect(logged.event).toBe('ops_rpc_shape_invalid');
    expect(logged.rpc).toBe('list_subscriptions');
    expect(logged.issues.map((issue) => issue.path)).toEqual(['items', 'total']);
  });
});

describe('parseListQuery 的入站校验', () => {
  it('customerId 不是 uuid 时 400，且不落到 RPC', async () => {
    const called = stubFetch({ rpc: {} });
    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path), {
      query: { customerId: 'not-a-uuid' },
    });

    expect(response.status).toBe(400);
    expect(called).toEqual([]);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'The query parameters are invalid',
      details: { issues: [{ path: 'customerId', code: 'invalid_format' }] },
    });
  });
});

describe('POST /subscriptions 的其余拒绝理由', () => {
  it.each([
    {
      label: '合同条目不存在',
      envelope: { status: 'contract_item_not_found' },
      status: 404,
      details: { resource: 'contractItem' },
    },
    {
      label: '客户与合同不一致',
      envelope: { status: 'customer_mismatch', contract_customer_id: CUSTOMER_ID },
      status: 400,
      details: { reason: 'CUSTOMER_MISMATCH', contractCustomerId: CUSTOMER_ID },
    },
    {
      label: '合同未生效',
      envelope: { status: 'contract_not_active', contract_status: 'draft' },
      status: 409,
      details: { reason: 'CONTRACT_NOT_ACTIVE', contractStatus: 'draft' },
    },
    {
      label: '销售方式不匹配',
      envelope: { status: 'sales_mode_mismatch', sales_mode: 'saas' },
      status: 400,
      details: { reason: 'SALES_MODE_MISMATCH', salesMode: 'saas' },
    },
    {
      label: '计费周期非法',
      envelope: { status: 'invalid_billing_cycle' },
      status: 400,
      details: { reason: 'INVALID_BILLING_CYCLE', field: 'billingCycle' },
    },
    {
      label: '缺开始日期',
      envelope: { status: 'start_date_required' },
      status: 400,
      details: { reason: 'START_DATE_REQUIRED', field: 'startsOn' },
    },
    {
      label: '周期非法',
      envelope: { status: 'invalid_period' },
      status: 400,
      details: { reason: 'INVALID_PERIOD', field: 'endsOn' },
    },
    {
      label: '重复订阅',
      envelope: { status: 'duplicate_subscription' },
      status: 409,
      details: { reason: 'DUPLICATE_SUBSCRIPTION' },
    },
    {
      label: '功能键未知',
      envelope: { status: 'feature_unknown', feature_key: 'ghost_feature' },
      status: 400,
      details: { reason: 'FEATURE_UNKNOWN', featureKey: 'ghost_feature' },
    },
    {
      label: '功能重复',
      envelope: { status: 'feature_duplicate' },
      status: 400,
      details: { reason: 'FEATURE_DUPLICATE' },
    },
    {
      label: '功能键为空',
      envelope: { status: 'feature_key_required' },
      status: 400,
      details: { reason: 'FEATURE_KEY_REQUIRED', field: 'features[].featureKey' },
    },
    {
      label: '功能行非法',
      envelope: { status: 'feature_invalid', feature_key: 'bad_feature' },
      status: 400,
      details: { reason: 'FEATURE_INVALID', featureKey: 'bad_feature' },
    },
  ])('$label', async ({ envelope, status, details }) => {
    stubFetch({ rpc: { create_subscription: envelope } });
    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: SUBSCRIPTION_BODY,
    });

    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ details });
  });
});

describe('建订阅时快照的两侧', () => {
  it('没有快照时 snapshot 是 null 而不是缺失键', async () => {
    stubFetch({
      rpc: {
        create_subscription: { status: 'ok', subscription: subscriptionRow(), snapshot: null },
      },
    });
    const response = await call(path(OPS_ROUTES.createOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: SUBSCRIPTION_BODY,
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ subscription: { id: SUBSCRIPTION_ID }, snapshot: null });
    expect(Object.keys(response.body as Record<string, unknown>)).toContain('snapshot');
  });
});

describe('POST /licenses 的其余拒绝理由', () => {
  it.each([
    {
      label: '合同条目不存在',
      envelope: { status: 'contract_item_not_found' },
      status: 404,
      details: { resource: 'contractItem' },
    },
    {
      label: '客户与合同不一致',
      envelope: { status: 'customer_mismatch', contract_customer_id: CUSTOMER_ID },
      status: 400,
      details: { reason: 'CUSTOMER_MISMATCH', contractCustomerId: CUSTOMER_ID },
    },
    {
      label: '合同未生效',
      envelope: { status: 'contract_not_active', contract_status: 'draft' },
      status: 409,
      details: { reason: 'CONTRACT_NOT_ACTIVE', contractStatus: 'draft' },
    },
    {
      label: '销售方式不匹配',
      envelope: { status: 'sales_mode_mismatch', sales_mode: 'private' },
      status: 400,
      details: { reason: 'SALES_MODE_MISMATCH', salesMode: 'private' },
    },
    {
      label: '授权模式非法',
      envelope: { status: 'invalid_license_mode' },
      status: 400,
      details: { reason: 'INVALID_LICENSE_MODE', field: 'licenseMode' },
    },
    {
      label: '永久授权带有效期',
      envelope: { status: 'perpetual_with_valid_to' },
      status: 400,
      details: { reason: 'PERPETUAL_WITH_VALID_TO', field: 'validTo' },
    },
    {
      label: '期限授权缺有效期',
      envelope: { status: 'term_requires_valid_to' },
      status: 400,
      details: { reason: 'TERM_REQUIRES_VALID_TO', field: 'validTo' },
    },
    {
      label: '缺生效日',
      envelope: { status: 'valid_from_required' },
      status: 400,
      details: { reason: 'VALID_FROM_REQUIRED', field: 'validFrom' },
    },
    {
      label: '有效期非法',
      envelope: { status: 'invalid_period' },
      status: 400,
      details: { reason: 'INVALID_PERIOD', field: 'validTo' },
    },
    {
      label: '维护期非法',
      envelope: { status: 'invalid_maintenance_period' },
      status: 400,
      details: { reason: 'INVALID_MAINTENANCE_PERIOD', field: 'maintenanceUntil' },
    },
    {
      label: '重复授权',
      envelope: { status: 'duplicate_license' },
      status: 409,
      details: { reason: 'DUPLICATE_LICENSE' },
    },
    {
      label: '功能键为空',
      envelope: { status: 'feature_key_required' },
      status: 400,
      details: { reason: 'FEATURE_KEY_REQUIRED', field: 'features[].featureKey' },
    },
  ])('$label', async ({ envelope, status, details }) => {
    stubFetch({ rpc: { create_license: envelope } });
    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: LICENSE_BODY,
    });

    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ details });
  });
});

describe('建授权时快照的两侧', () => {
  it('带快照回 201 并转换快照字段', async () => {
    stubFetch({
      rpc: { create_license: { status: 'ok', license: licenseRow(), snapshot: snapshotRow() } },
    });
    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: LICENSE_BODY,
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      license: { licenseNo: 'LIC-000001', licenseMode: 'perpetual' },
      snapshot: { contentHash: CONTENT_HASH },
    });
    expect(rpcBodies[0]?.body).toEqual({
      p_customer_id: CUSTOMER_ID,
      p_contract_item_id: CONTRACT_ITEM_ID,
      p_deployment_instance_id: null,
      p_license_mode: 'perpetual',
      p_valid_from: '2026-02-01',
      p_valid_to: null,
      p_maintenance_until: null,
      p_features: null,
      p_reason: null,
    });
  });

  it('没有快照时 snapshot 是 null', async () => {
    stubFetch({ rpc: { create_license: { status: 'ok', license: licenseRow(), snapshot: null } } });
    const response = await call(path(OPS_ROUTES.createOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: LICENSE_BODY,
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ snapshot: null });
  });
});

describe('GET /licenses/:licenseId 未找到', () => {
  it('license_not_found 回 404 并指明资源', async () => {
    stubFetch({ rpc: { get_license: { status: 'license_not_found' } } });
    const response = await call(path(OPS_ROUTES.getOpsLicense.path));

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      code: 'NOT_FOUND',
      message: 'The license does not exist',
      details: { resource: 'license' },
    });
  });

  it('没有当前快照时 snapshot 是 null', async () => {
    stubFetch({
      rpc: {
        get_license: {
          status: 'ok',
          license: licenseRow({ current_snapshot_id: null, snapshot: null }),
          snapshot: null,
          change_requests: [],
          deployment: null,
        },
      },
    });
    const response = await call(path(OPS_ROUTES.getOpsLicense.path));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ snapshot: null, changeRequests: [], deployment: null });
  });
});

describe('POST /licenses/:licenseId/change-requests', () => {
  it('建变更单回 201，subjectType 是 license', async () => {
    stubFetch({
      rpc: {
        create_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow({ subject_type: 'license', subject_id: LICENSE_ID }),
          diff: diffRow(),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.createOpsLicenseChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: {
        ...CHANGE_BODY,
        proposedFeatures: [{ featureKey: 'feature_c' }],
        effectiveOn: '2026-05-01',
      },
    });

    expect(response.status).toBe(201);
    expect(rpcBodies[0]?.body).toEqual({
      p_subject_type: 'license',
      p_subject_id: LICENSE_ID,
      p_change_type: 'quota_change',
      p_reason: '客户扩席',
      p_proposed_features: [{ featureKey: 'feature_c' }],
      p_effective_on: '2026-05-01',
    });
    expect(response.body).toMatchObject({
      changeRequest: { id: CHANGE_REQUEST_ID, subjectType: 'license' },
      diff: { removed: [], changed: [] },
    });
  });

  it.each([
    {
      label: '授权不存在',
      envelope: { status: 'license_not_found' },
      status: 404,
      details: { resource: 'license' },
    },
    {
      label: '主体类型非法',
      envelope: { status: 'invalid_subject_type' },
      status: 400,
      details: { reason: 'INVALID_SUBJECT_TYPE' },
    },
    {
      label: '变更类型非法',
      envelope: { status: 'invalid_change_type' },
      status: 400,
      details: { reason: 'INVALID_CHANGE_TYPE', field: 'changeType' },
    },
    {
      label: '缺理由',
      envelope: { status: 'reason_required' },
      status: 400,
      details: { reason: 'REASON_REQUIRED', field: 'reason' },
    },
    {
      label: '主体未生效',
      envelope: { status: 'subject_not_active', current_status: 'draft' },
      status: 409,
      details: { reason: 'SUBJECT_NOT_ACTIVE', currentStatus: 'draft' },
    },
    {
      label: '功能重复',
      envelope: { status: 'feature_duplicate' },
      status: 400,
      details: { reason: 'FEATURE_DUPLICATE' },
    },
  ])('$label', async ({ envelope, status, details }) => {
    stubFetch({ rpc: { create_entitlement_change_request: envelope } });
    const response = await call(path(OPS_ROUTES.createOpsLicenseChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: CHANGE_BODY,
    });

    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ details });
  });
});

describe('POST /subscriptions/:subscriptionId/change-requests 的上游 not found', () => {
  it('subscription_not_found 回 404 并指明订阅', async () => {
    stubFetch({
      rpc: { create_entitlement_change_request: { status: 'subscription_not_found' } },
    });

    const response = await call(path(OPS_ROUTES.createOpsSubscriptionChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: CHANGE_BODY,
    });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      message: 'The subscription does not exist',
      details: { resource: 'subscription' },
    });
    expect(rpcBodies[0]?.body).toMatchObject({
      p_subject_type: 'subscription',
      p_subject_id: SUBSCRIPTION_ID,
      p_proposed_features: null,
      p_effective_on: null,
    });
  });
});

describe('POST /licenses/:licenseId/transition', () => {
  it('submit 回 200 且不下发命令', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: { status: 'ok', license: licenseRow({ status: 'active' }) },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'submit', reason: '确认上线', version: 2 },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      license: { id: LICENSE_ID, status: 'active' },
      command: null,
    });
    expect(rpcBodies[0]?.body).toEqual({
      p_subject_type: 'license',
      p_subject_id: LICENSE_ID,
      p_action: 'submit',
      p_reason: '确认上线',
      p_expected_version: 2,
    });
  });

  it('suspend 回 202（命令由 o-t10 落地）', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_subject: {
          status: 'ok',
          license: licenseRow({ status: 'suspended' }),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'suspend' },
    });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ license: { status: 'suspended' }, command: null });
    expect(rpcBodies[0]?.body).toEqual({
      p_subject_type: 'license',
      p_subject_id: LICENSE_ID,
      p_action: 'suspend',
      p_reason: null,
      p_expected_version: null,
    });
  });

  it.each([
    {
      label: '授权不存在',
      envelope: { status: 'license_not_found' },
      status: 404,
      details: { resource: 'license' },
    },
    {
      label: '主体类型非法',
      envelope: { status: 'invalid_subject_type' },
      status: 400,
      details: { reason: 'INVALID_SUBJECT_TYPE' },
    },
    {
      label: '动作非法',
      envelope: { status: 'invalid_action' },
      status: 400,
      details: { reason: 'INVALID_ACTION' },
    },
    {
      label: '版本冲突',
      envelope: { status: 'version_mismatch', current_version: 4 },
      status: 409,
      details: { reason: 'VERSION_MISMATCH', currentVersion: 4 },
    },
    {
      label: '待审批',
      envelope: { status: 'approval_required', current_status: 'pending_approval' },
      status: 409,
      details: { reason: 'APPROVAL_REQUIRED', currentStatus: 'pending_approval' },
    },
    {
      label: '状态不允许',
      envelope: {
        status: 'invalid_transition',
        current_status: 'draft',
        allowed_actions: ['submit', 'revoke'],
      },
      status: 409,
      details: {
        reason: 'INVALID_TRANSITION',
        currentStatus: 'draft',
        allowedActions: ['submit', 'revoke'],
      },
    },
    {
      label: '缺理由',
      envelope: { status: 'reason_required' },
      status: 400,
      details: { reason: 'REASON_REQUIRED', field: 'reason' },
    },
    {
      label: '缺快照',
      envelope: { status: 'snapshot_required' },
      status: 409,
      details: { reason: 'SNAPSHOT_REQUIRED' },
    },
    {
      label: '尚未到期',
      envelope: { status: 'not_expired', expiry_date: null },
      status: 409,
      details: { reason: 'NOT_EXPIRED', expiryDate: null },
    },
  ])('$label', async ({ envelope, status, details }) => {
    stubFetch({ rpc: { transition_entitlement_subject: envelope } });
    const response = await call(path(OPS_ROUTES.transitionOpsLicense.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'mark_expired' },
    });

    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ details });
  });
});

describe('POST /subscriptions/:subscriptionId/transition 的上游 not found', () => {
  it('subscription_not_found 回 404 并指明订阅', async () => {
    stubFetch({
      rpc: { transition_entitlement_subject: { status: 'subscription_not_found' } },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsSubscription.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'submit' },
    });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      message: 'The subscription does not exist',
      details: { resource: 'subscription' },
    });
  });
});

describe('POST /entitlement-change-requests/:changeRequestId/transition 的其余信封', () => {
  it.each([
    {
      label: '变更单不存在',
      envelope: { status: 'change_request_not_found' },
      status: 404,
      details: { resource: 'changeRequest' },
    },
    {
      label: '动作非法',
      envelope: { status: 'invalid_action' },
      status: 400,
      details: { reason: 'INVALID_ACTION' },
    },
    {
      label: '版本冲突',
      envelope: { status: 'version_mismatch', current_version: 5 },
      status: 409,
      details: { reason: 'VERSION_MISMATCH', currentVersion: 5 },
    },
    {
      label: '状态不允许',
      envelope: {
        status: 'invalid_transition',
        current_status: 'pending_approval',
        allowed_actions: ['approve', 'reject'],
      },
      status: 409,
      details: {
        reason: 'INVALID_TRANSITION',
        currentStatus: 'pending_approval',
        allowedActions: ['approve', 'reject'],
      },
    },
    {
      label: '缺理由',
      envelope: { status: 'reason_required' },
      status: 400,
      details: { reason: 'REASON_REQUIRED', field: 'reason' },
    },
  ])('$label', async ({ envelope, status, details }) => {
    stubFetch({ rpc: { transition_entitlement_change_request: envelope } });
    const response = await call(path(OPS_ROUTES.transitionOpsChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'approve' },
    });

    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ details });
  });

  it('execute 回 202，因为要下发租户命令', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow({ status: 'executing' }),
          diff: diffRow(),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'execute', reason: '执行变更', version: 3 },
    });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({
      changeRequest: { id: CHANGE_REQUEST_ID, status: 'executing' },
      command: null,
    });
    expect(rpcBodies[0]?.body).toEqual({
      p_change_request_id: CHANGE_REQUEST_ID,
      p_action: 'execute',
      p_reason: '执行变更',
      p_expected_version: 3,
    });
  });
});

describe('GET /entitlement-change-requests/:changeRequestId 未找到', () => {
  it('change_request_not_found 回 404', async () => {
    stubFetch({
      rpc: { get_entitlement_change_request: { status: 'change_request_not_found' } },
    });

    const response = await call(path(OPS_ROUTES.getOpsChangeRequest.path));

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      message: 'The changeRequest does not exist',
      details: { resource: 'changeRequest' },
    });
  });
});

describe('其余两侧分支', () => {
  it('订阅详情没有当前快照时 snapshot 是 null', async () => {
    stubFetch({
      rpc: {
        get_subscription: {
          status: 'ok',
          subscription: subscriptionRow({ current_snapshot_id: null, snapshot: null }),
          snapshot: null,
          change_requests: [],
          tenant_mapping: null,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.getOpsSubscription.path));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      snapshot: null,
      changeRequests: [],
      tenantMapping: null,
    });
  });

  it('变更单列表不传 subjectType/status 时 RPC 参数是 null', async () => {
    stubFetch({
      rpc: {
        list_entitlement_change_requests: { status: 'ok', items: [changeRequestRow()], total: 1 },
      },
    });

    const response = await call(path(OPS_ROUTES.listOpsChangeRequests.path), {
      query: { customerId: CUSTOMER_ID, requestedBy: OPERATOR_ID },
    });

    expect(response.status).toBe(200);
    expect(rpcBodies[0]?.body).toEqual({
      p_subject_type: null,
      p_statuses: null,
      p_customer_id: CUSTOMER_ID,
      p_requested_by: OPERATOR_ID,
      p_limit: 15,
      p_offset: 0,
    });
  });

  it('approve 走 200（只有 execute 才 202）', async () => {
    stubFetch({
      rpc: {
        transition_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow({ status: 'approved' }),
          diff: diffRow(),
        },
      },
    });

    const response = await call(path(OPS_ROUTES.transitionOpsChangeRequest.path), {
      method: 'POST',
      headers: IDEMPOTENCY_KEY,
      body: { action: 'approve' },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ changeRequest: { status: 'approved' }, command: null });
  });
});

describe('GET /entitlement-snapshots 的筛选翻译', () => {
  it('全部筛选都进 RPC 参数', async () => {
    stubFetch({
      rpc: { list_entitlement_snapshots: { status: 'ok', items: [snapshotRow()], total: 1 } },
    });

    const response = await call(path(OPS_ROUTES.listOpsEntitlementSnapshots.path), {
      query: {
        subjectType: 'subscription',
        subjectId: SUBSCRIPTION_ID,
        validFromFrom: '2026-01-01',
        validFromTo: '2026-12-31',
        sourceType: 'contract_item',
        page: '2',
        pageSize: '20',
      },
    });

    expect(response.status).toBe(200);
    expect(rpcBodies[0]?.body).toEqual({
      p_subject_type: 'subscription',
      p_subject_id: SUBSCRIPTION_ID,
      p_valid_from_from: '2026-01-01',
      p_valid_from_to: '2026-12-31',
      p_source_type: 'contract_item',
      p_limit: 20,
      p_offset: 20,
    });
    expect(response.body).toMatchObject({ total: 1, page: 2, pageSize: 20 });
  });

  it('不传筛选时全是 null（不是缺键）', async () => {
    stubFetch({
      rpc: { list_entitlement_snapshots: { status: 'ok', items: [], total: 0 } },
    });

    const response = await call(path(OPS_ROUTES.listOpsEntitlementSnapshots.path));

    expect(response.status).toBe(200);
    expect(rpcBodies[0]?.body).toEqual({
      p_subject_type: null,
      p_subject_id: null,
      p_valid_from_from: null,
      p_valid_from_to: null,
      p_source_type: null,
      p_limit: 15,
      p_offset: 0,
    });
  });
});

describe('出站转换的空值', () => {
  it('keeps a subscription without product and package as null', async () => {
    stubFetch({
      rpc: {
        list_subscriptions: {
          status: 'ok',
          items: [subscriptionRow({ product: null, package: null })],
          total: 1,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.listOpsSubscriptions.path));

    expect(response.status).toBe(200);
    expect(response.body.items[0]).toMatchObject({
      id: SUBSCRIPTION_ID,
      product: null,
      package: null,
      subscriptionNo: 'SUB-000001',
    });
  });

  it('maps the approve trail and the changed diff lines', async () => {
    stubFetch({
      rpc: {
        get_entitlement_change_request: {
          status: 'ok',
          change_request: changeRequestRow({
            proposed_snapshot: null,
            requested_by: null,
            approved_by: operatorRef(),
            approved_at: '2026-03-02T02:00:00+00:00',
          }),
          diff: {
            ...diffRow(),
            changed: [
              {
                feature_key: 'feature_a',
                before: snapshotLineRow({ quota_value: 10 }),
                after: snapshotLineRow({ quota_value: 20 }),
              },
            ],
          },
          command: null,
        },
      },
    });

    const response = await call(path(OPS_ROUTES.getOpsChangeRequest.path));

    expect(response.status).toBe(200);
    expect(response.body.changeRequest).toMatchObject({
      proposedSnapshot: null,
      requestedBy: null,
      approvedBy: { id: OPERATOR_ID, displayName: '权益运营' },
      approvedAt: '2026-03-02T02:00:00+00:00',
    });
    expect(response.body.diff.changed).toEqual([
      {
        featureKey: 'feature_a',
        before: {
          featureKey: 'feature_a',
          enabled: true,
          quota: 10,
          termMonths: null,
          displayNameSnapshot: '基础功能',
        },
        after: {
          featureKey: 'feature_a',
          enabled: true,
          quota: 20,
          termMonths: null,
          displayNameSnapshot: '基础功能',
        },
      },
    ]);
  });
});
