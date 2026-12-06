import { Hono } from 'hono';
import { ROUTES } from '@erp/contracts';
import type { DependencyStatus } from '@erp/contracts';
import { respond } from '../lib/contract';
import type { ApiEnvironment } from '../middleware/auth';

/**
 * service_role 是否可用。
 *
 * `auth/v1/health` 只用 publishable key，覆盖不到业务 RPC——曾经出现
 * 「health 绿、业务全 500」就是因为生产 Worker 缺 SERVICE_ROLE_KEY。
 * 这里用最小代价探一次：只校验凭据存在且能作为 JWT Bearer 被接受，
 * 调一个无害的 RPC；失败一律 degraded，不泄漏凭据内容。
 */
async function checkServiceRole(
  environment: ApiEnvironment['Bindings'],
): Promise<DependencyStatus> {
  const key = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return 'missing_configuration';
  try {
    const base = environment.SUPABASE_URL?.replace(/\/$/, '');
    if (!base) return 'missing_configuration';
    // 只读且无业务数据：rpc/get_company_settings 需要组织上下文，不适合探活；
    // rest/v1/ 根路径能验证 service_role 是否被网关接受，不返回任何表数据。
    const response = await fetch(`${base}/rest/v1/`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(2_000),
    });
    await response.body?.cancel();
    return response.ok ? 'available' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** 从 Worker 的 assets binding 读部署时盖上的 release.json，拿到语义版本。 */
async function loadRelease(
  environment: ApiEnvironment['Bindings'],
): Promise<{ version: string; tag: string; commit: string; releasedAt: string } | null> {
  const assets = environment.ASSETS;
  if (!assets) return null;
  try {
    const response = await assets.fetch('http://assets/release.json');
    if (!response.ok) return null;
    const body = (await response.json()) as {
      version?: unknown;
      tag?: unknown;
      commit?: unknown;
      releasedAt?: unknown;
    };
    if (
      typeof body.version !== 'string' ||
      typeof body.tag !== 'string' ||
      typeof body.commit !== 'string' ||
      typeof body.releasedAt !== 'string'
    ) {
      return null;
    }
    return {
      version: body.version,
      tag: body.tag,
      commit: body.commit,
      releasedAt: body.releasedAt,
    };
  } catch {
    return null;
  }
}

async function checkSupabase(environment: ApiEnvironment['Bindings']): Promise<DependencyStatus> {
  if (!environment.SUPABASE_URL || !environment.SUPABASE_PUBLISHABLE_KEY)
    return 'missing_configuration';
  try {
    const response = await fetch(`${environment.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/health`, {
      headers: { apikey: environment.SUPABASE_PUBLISHABLE_KEY },
      signal: AbortSignal.timeout(2_000),
    });
    await response.body?.cancel();
    return response.ok ? 'available' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export const healthRoutes = new Hono<ApiEnvironment>().get(ROUTES.health.path, async (context) => {
  const [supabase, serviceRole, release] = await Promise.all([
    checkSupabase(context.env),
    checkServiceRole(context.env),
    loadRelease(context.env),
  ]);
  // service_role 缺失会让所有业务 RPC 500，但 publishable key 探活照样绿——
  // 所以它必须一起决定 ready，不能再出现「health 绿、业务全挂」。
  const ready = supabase === 'available' && serviceRole === 'available';

  return respond(
    context,
    'health',
    {
      status: ready ? 'ok' : 'degraded',
      version: context.env.CF_VERSION_METADATA?.id ?? context.env.APP_VERSION ?? 'development',
      requestId: context.get('requestId'),
      release,
      dependencies: { supabase, serviceRole },
    },
    ready ? 200 : 503,
  );
});
