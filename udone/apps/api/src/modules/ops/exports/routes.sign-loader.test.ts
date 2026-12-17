import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPS_ROUTES } from '@erp/contracts';
import type { ApiEnvironment } from '../../../middleware/auth';
import { errorHandler } from '../../../middleware/error-handler';
import { opsExportsRoutes } from './routes';

/**
 * `getOpsExport` 的 catch 只降级 **`StorageSignError`**：存储暂时签不出地址时
 * 仍然给详情、`downloadUrl` 为 null。别的异常必须原样上抛。
 *
 * 这条边界在真实后端下打不到，因为 `supabase.ts` 与 `qiniu.ts` 把**每条**失败
 * 都包成了 `StorageSignError`（见两文件里逐个 `catch` 的包装）。所以这里替掉
 * `createSignedDownload` 本身，让签名实现抛一个「编程错误」型的异常，检查它
 * **没有**被当成「存储不可用」吞掉——否则一个 TypeError 会变成一张永远点不动
 * 的详情页，日志里还什么都没有。
 *
 * 这条用例同时是那个 catch 的哨兵：若有人把它放宽成 `catch { return null }`，
 * 这里立刻变红。
 */
vi.mock('../storage/sign', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../storage/sign')>();
  return {
    ...actual,
    createSignedDownload: vi.fn(async () => {
      throw new TypeError('signer is not a function');
    }),
  };
});

const OPERATOR_ID = '00000000-0000-4000-8000-000000000001';
const EXPORT_ID = '00000000-0000-4000-8000-0000000000f1';

function opsContextRow(permissions: string[]) {
  return {
    operator_id: OPERATOR_ID,
    operator_email: 'admin@example.test',
    operator_display_name: '平台管理员',
    operator_status: 'active',
    mfa_required: false,
    permission_version: 1,
    last_login_at: null,
    role_codes: ['platform_admin'],
    role_names: ['平台管理员'],
    permission_codes: permissions,
  };
}

function exportRow(overrides: Record<string, unknown> = {}) {
  return {
    id: EXPORT_ID,
    export_no: 'EXP-000001',
    export_type: 'customers',
    filters: {},
    status: 'queued',
    row_count: null,
    storage_path: null,
    requested_by: { id: OPERATOR_ID, display_name: '平台管理员' },
    created_at: '2026-10-31T08:00:00+00:00',
    completed_at: null,
    expires_at: null,
    ...overrides,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const rpcNames: string[] = [];

/** 一份「本该可以下载」的详情：走到签名那一步才炸。 */
function stubFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rpcName = url.split('/rpc/')[1]?.split('?')[0];
    if (rpcName === 'get_current_ops_context') {
      return json([opsContextRow(['export.read', 'export.create'])]);
    }
    if (!rpcName) throw new Error('unexpected request: ' + url);
    rpcNames.push(rpcName);
    if (rpcName === 'claim_export') return json({ status: 'empty' });
    if (rpcName === 'get_export') {
      return json({
        status: 'ok',
        export: exportRow({
          status: 'succeeded',
          row_count: 2,
          storage_path: 'exports/EXP-000001.csv',
          completed_at: '2026-10-31T08:00:00+00:00',
          expires_at: '2027-01-29T08:00:00+00:00',
        }),
        can_download: true,
      });
    }
    throw new Error('rpc ' + rpcName + ' was not expected');
  });
  vi.stubGlobal('fetch', fetchMock);
}

const app = new Hono<ApiEnvironment>();
app.onError(errorHandler);
app.route('/', opsExportsRoutes);

const env = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_PUBLISHABLE_KEY: 'publishable',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  RATE_LIMIT_PER_MINUTE: '100000',
} satisfies Partial<ApiEnvironment['Bindings']>;

afterEach(() => {
  rpcNames.length = 0;
  vi.unstubAllGlobals();
});

describe('GET /api/v1/ops/exports/{exportId} — 非 StorageSignError 不被降级', () => {
  it('签名实现抛编程错误时上抛成 500，而不是给一张空链接的详情页', async () => {
    stubFetch();

    const response = await app.request(
      OPS_ROUTES.getOpsExport.path.replace(':exportId', EXPORT_ID),
      { headers: { Authorization: 'Bearer token' } },
      env,
    );
    const text = await response.text();

    // 500 而不是 200：这一条与「存储 404」的降级必须分开。若两者混同，运维会
    // 看到一页 200 的空链接，而真正的原因（这里是 TypeError）连日志都没有。
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    });
    // 非 ApiHttpError 的通道不带 details，也不许把异常原文泄漏给前端。
    expect(text).not.toContain('signer is not a function');
    expect(text).not.toContain('downloadUrl');
    expect(response.headers.get('X-Request-Id')).toBeTruthy();
    // 先推进再读，与列表端点同序；期间没有额外的存储请求。
    expect(rpcNames).toEqual(['claim_export', 'get_export']);
  });
});
