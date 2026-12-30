import type { OrderAiProvider } from '@erp/contracts';
import { ERROR_CODES } from '@erp/contracts';
import { createRestClient, createServiceRestClient } from '../../lib/rest-client';
import type { ApiEnvironment } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';

/**
 * 租户级模型接入配置的存取（R-ORDER-AI-01）。
 *
 * 三件事必须同时成立，否则这套「可接入自己的模型」就是一句空话：
 *
 * 1. **密钥只写不读**。写入时在 Worker 里 AES-GCM 加密，库里只留密文和末四位；
 *    GET 永远回 `apiKeyHint`，任何一条响应、日志、前端内存里都不会出现原文。
 * 2. **读取分两级权限**。设置页的读写走 `settings.manage`；新建订单页的解析只需要
 *    `order.write`，所以另开一个只给 service_role 的解析函数，由 Worker 带着已认证
 *    用户的 organizationId 调用——普通员工拿不到密文，也拿不到别人的配置。
 * 3. **加密密钥不落库**。由 `SUPABASE_SERVICE_ROLE_KEY` 派生：换掉这个密钥等于
 *    让所有已存密文失效，重建即可，不需要改表。
 */

/** RPC 返回的原始形状：比契约多两列密文，只能在服务端出现。 */
interface ProviderRow {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyCiphertext: string | null;
  apiKeyHint: string | null;
  updatedAt: string | null;
}

/** 解析路径需要的最小集合：解出来的明文密钥只存在于这一个对象里。 */
export interface ResolvedOrderAiProvider {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}

export interface SaveOrderAiProviderInput {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey?: string | undefined;
  clearKey?: boolean | undefined;
}

const CIPHER_PREFIX = 'v1.';
const KEY_SALT = 'udone.order-ai.v1|';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  // cast 是为了满足 BufferSource：Uint8Array<ArrayBufferLike> 的 buffer 类型比 WebCrypto 要求的宽。
  return bytes.buffer as ArrayBuffer;
}

let cachedKey: { secret: string; promise: Promise<CryptoKey> } | null = null;

function encryptionKey(secret: string): Promise<CryptoKey> {
  if (cachedKey && cachedKey.secret === secret) return cachedKey.promise;
  const promise = (async () => {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(KEY_SALT + secret),
    );
    return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ]);
  })();
  cachedKey = { secret, promise };
  return promise;
}

function requireSecret(environment: ApiEnvironment['Bindings']): string {
  const secret = environment.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) {
    throw new ApiHttpError(
      503,
      ERROR_CODES.INTERNAL_ERROR,
      'Supabase service role is not configured',
    );
  }
  return secret;
}

/** 加密 API Key。返回值形如 `v1.<iv>.<密文>`，全部 base64。 */
export async function sealApiKey(
  plain: string,
  environment: ApiEnvironment['Bindings'],
): Promise<string> {
  const key = await encryptionKey(requireSecret(environment));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plain),
  );
  return `${CIPHER_PREFIX}${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
}

/**
 * 解密。任何异常都返回 null 而不是抛出：密钥轮换过、密文被手工改坏，都只该让这一次
 * 解析退回规则引擎并提示「模型配置不可用」，不该让新建订单页整体 500。
 */
export async function openApiKey(
  sealed: string,
  environment: ApiEnvironment['Bindings'],
): Promise<string | null> {
  if (!sealed.startsWith(CIPHER_PREFIX)) return null;
  const [ivPart, payloadPart] = sealed.slice(CIPHER_PREFIX.length).split('.');
  if (!ivPart || !payloadPart) return null;
  try {
    const key = await encryptionKey(requireSecret(environment));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(ivPart) },
      key,
      fromBase64(payloadPart),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/** 末四位提示：既让用户确认「填的是哪把 key」，又不给出可用的秘密。 */
export function apiKeyHint(plain: string): string {
  const tail = plain.slice(-4);
  return `••••${tail}`;
}

function toView(row: ProviderRow): OrderAiProvider {
  return {
    enabled: Boolean(row.enabled),
    baseUrl: row.baseUrl,
    model: row.model,
    hasKey: Boolean(row.apiKeyCiphertext),
    apiKeyHint: row.apiKeyHint,
    updatedAt: row.updatedAt,
  };
}

function firstRow(value: ProviderRow | ProviderRow[] | null): ProviderRow | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

/** 设置页读取：需要 `settings.manage`，由 SQL 函数自己判定。 */
export async function readOrderAiProvider(
  environment: ApiEnvironment['Bindings'],
  token: string,
  organizationId: string,
): Promise<OrderAiProvider> {
  const row = await createRestClient(environment, token).rest<ProviderRow | ProviderRow[]>(
    'rpc/get_order_ai_provider',
    { method: 'POST', organizationId },
  );
  const value = firstRow(row);
  if (!value) {
    // 函数里 COALESCE 了默认值，走到这里说明返回值形状变了——宁可报错也不要编一份配置。
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'order ai provider is unavailable');
  }
  return toView(value);
}

/**
 * 设置页保存。
 *
 * 校验放在这里而不是只依赖 SQL：SQL 抛的异常经过 PostgREST 只剩一句
 * 「Supabase request failed (400)」，用户看不出是缺 key 还是 baseUrl 写错了。
 */
export async function saveOrderAiProvider(
  environment: ApiEnvironment['Bindings'],
  params: {
    token: string;
    organizationId: string;
    actorId: string;
    input: SaveOrderAiProviderInput;
  },
): Promise<OrderAiProvider> {
  const current = await readOrderAiProvider(environment, params.token, params.organizationId);
  const { input } = params;
  if (input.enabled && !current.hasKey && !input.apiKey && !input.clearKey) {
    throw new ApiHttpError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      '启用 AI 智能填写前必须先保存 API Key',
    );
  }

  const sealed = input.apiKey ? await sealApiKey(input.apiKey, environment) : null;
  const hint = input.apiKey ? apiKeyHint(input.apiKey) : null;
  const row = await createRestClient(environment, params.token).rest<ProviderRow | ProviderRow[]>(
    'rpc/set_order_ai_provider',
    {
      method: 'POST',
      organizationId: params.organizationId,
      body: {
        requested_enabled: input.enabled,
        requested_base_url: input.baseUrl,
        requested_model: input.model,
        requested_api_key_ciphertext: sealed,
        requested_api_key_hint: hint,
        requested_clear_key: input.clearKey === true,
        requested_actor: params.actorId,
      },
    },
  );
  const value = firstRow(row);
  if (!value) {
    throw new ApiHttpError(500, ERROR_CODES.INTERNAL_ERROR, 'order ai provider is unavailable');
  }
  return toView(value);
}

/** 平台级模型配置（运营后台维护），解析时作为租户未自配模型时的默认来源。 */
export interface ResolvedPlatformAiProvider {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  pointsPerParse: number;
}

interface PlatformProviderRow {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyCiphertext: string | null;
  apiKeyHint: string | null;
  pointsPerParse: number;
  updatedAt: string | null;
}

/** 默认单次扣分：与 contracts 的 ORDER_AI_DEFAULT_POINTS_PER_PARSE 和迁移种子保持一致。 */
export const DEFAULT_POINTS_PER_PARSE = 10;

/**
 * 读取平台模型配置（service_role 专用）。解密失败/行缺失都退回「未启用」，
 * 让解析路由决定是走本地规则还是提示未配置，而不是在这里 500。
 */
export async function resolvePlatformOrderAiProvider(
  environment: ApiEnvironment['Bindings'],
): Promise<ResolvedPlatformAiProvider> {
  const row = await createServiceRestClient(environment).rest<
    PlatformProviderRow | PlatformProviderRow[] | null
  >('rpc/resolve_platform_order_ai_provider', { method: 'POST' });
  const value = Array.isArray(row) ? (row[0] ?? null) : row;
  if (!value) {
    return {
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: null,
      pointsPerParse: DEFAULT_POINTS_PER_PARSE,
    };
  }
  const apiKey = value.apiKeyCiphertext
    ? await openApiKey(value.apiKeyCiphertext, environment)
    : null;
  return {
    enabled: Boolean(value.enabled) && Boolean(apiKey),
    baseUrl: value.baseUrl,
    model: value.model,
    apiKey,
    pointsPerParse: value.pointsPerParse,
  };
}

/**
 * 解析路径读取：service_role 专用函数，只回本租户。
 *
 * 不用用户令牌是因为 `order.write` 的普通员工没有 `settings.manage`，
 * 直接调设置函数会被 FORBIDDEN 顶回来；而不能因为「他要下单」就把设置权限发给他。
 */
export async function resolveOrderAiProvider(
  environment: ApiEnvironment['Bindings'],
  organizationId: string,
): Promise<ResolvedOrderAiProvider> {
  const row = await createServiceRestClient(environment).rest<ProviderRow | ProviderRow[]>(
    'rpc/resolve_order_ai_provider',
    { method: 'POST', body: { requested_organization: organizationId } },
  );
  const value = firstRow(row);
  const fallback: ResolvedOrderAiProvider = {
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: null,
  };
  if (!value) return fallback;
  const apiKey = value.apiKeyCiphertext
    ? await openApiKey(value.apiKeyCiphertext, environment)
    : null;
  return {
    enabled: Boolean(value.enabled) && Boolean(apiKey),
    baseUrl: value.baseUrl,
    model: value.model,
    apiKey,
  };
}
