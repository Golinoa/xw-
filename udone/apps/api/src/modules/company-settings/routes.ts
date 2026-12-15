import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  ERROR_CODES,
  PERMISSIONS,
  ROUTES,
  autoLockOrdersRequestSchema,
  updateCompanySettingsRequestSchema,
  updatePaymentMethodsRequestSchema,
} from '@erp/contracts';
import { parseJson, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { ApiHttpError } from '../../middleware/error-handler';
import { companySettingsRepository } from './company-settings-service';
import { STANDARD_ORDER_COLUMN_KEYS, TOUR_ORDER_COLUMN_KEYS } from './order-column-catalog';

/**
 * 影响财务或权限的配置必须先看到二次确认（R-SETTING-01）。
 *
 * operationRules 也算敏感：它决定「敏感操作要不要验密码」，能随手关掉就等于没有校验。
 */
const SENSITIVE_KEYS = ['approvalRules', 'operationRules', 'orderRules'] as const;

/**
 * 前端算密码摘要用的算法（SHA-256 hex）。
 *
 * 后端只做比对，不做加盐与迭代——这不是登录口令，是「同一台设备上确认是本人」的
 * 一道闸；真正的权限判定仍然在 requirePermission 与 RLS 上。
 */
async function digestOperationPassword(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * 组织已开启操作密码时，改动敏感配置必须先给出正确密码。
 *
 * 为什么放在路由而不是数据层：这是「这一次操作」的授权，不是配置内容，
 * 落库没有意义；而写库的 RPC 只关心数据本身。
 */
async function assertOperationPassword(
  body: { operationPassword?: string },
  previous: Record<string, unknown>,
  data: Record<string, unknown>,
  changedSensitiveKey: string | undefined,
) {
  const rules = (previous.operationRules ?? {}) as Record<string, unknown>;
  if (rules.operationPasswordRequired !== true || !changedSensitiveKey) return;
  const digest = typeof rules.passwordDigest === 'string' ? rules.passwordDigest : '';
  const provided = body.operationPassword?.trim() ?? '';
  const matched =
    digest.length > 0 &&
    provided.length > 0 &&
    (await digestOperationPassword(provided)) === digest;
  if (matched) return;
  throw new ApiHttpError(
    400,
    ERROR_CODES.VALIDATION_ERROR,
    'The operation password is required to change sensitive settings',
    { field: 'operationPassword', key: changedSensitiveKey },
  );
}

/**
 * 列配置里的键必须在目录里。
 *
 * 契约只能表达「一串 ≤40 字的字符串」，拼错的键（`totaL_amount`）在契约层合法；
 * 落库后前端按 key 找渲染器找不到，列表就静默少一列 —— 用户看到的是
 * 「勾了 18 列只出来 17 列」，没有任何一处报错。所以在这里挡住。
 */
function assertKnownColumns(
  field: 'standardColumns' | 'tourColumns',
  columns: readonly string[] | undefined,
  allowed: ReadonlySet<string>,
) {
  if (!columns) return;
  const unknown = columns.filter((key) => !allowed.has(key));
  if (unknown.length === 0) return;
  throw new ApiHttpError(
    400,
    ERROR_CODES.VALIDATION_ERROR,
    'The order column configuration contains unknown column keys',
    { field: `orderRules.${field}`, unknown },
  );
}

export const companySettingsRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

function repository(context: ApiContext) {
  return (
    context.env.COMPANY_SETTINGS_REPOSITORY ??
    companySettingsRepository(context.env, context.get('authToken'))
  );
}

companySettingsRoutes.get(ROUTES.getCompanySettings.path, requireAuth(), async (context) => {
  const settings = await repository(context).get(context.get('auth').organizationId);
  return respond(context, 'getCompanySettings', settings);
});

companySettingsRoutes.patch(
  ROUTES.updatePaymentMethods.path,
  requireAuth(),
  requirePermission(PERMISSIONS.FINANCE_WRITE),
  async (context) => {
    const body = await parseJson(context, updatePaymentMethodsRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const current = await repository(context).get(organizationId);
    // 只替换 paymentMethods，其它键原样带回：整体覆盖的配置表不能被一个财务表单抹掉。
    const data = { ...current.data, paymentMethods: body.paymentMethods };
    const result = await repository(context).update(organizationId, data, body.expectedVersion);
    if (result.error === 'VERSION_CONFLICT') {
      throw new ApiHttpError(
        409,
        ERROR_CODES.STATE_CONFLICT,
        'Company settings were changed by someone else; reload before saving',
        { reason: 'VERSION_MISMATCH', currentVersion: current.version },
      );
    }
    if (result.error === 'INVALID_DATA') {
      throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid payment methods payload');
    }
    return respond(context, 'updatePaymentMethods', result.settings!);
  },
);

companySettingsRoutes.patch(
  ROUTES.updateCompanySettings.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    const body = await parseJson(context, updateCompanySettingsRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const current = await repository(context).get(organizationId);
    const data = body.data as Record<string, unknown>;
    const previous = current.data as Record<string, unknown>;

    // 列键白名单：必须在写库之前挡，否则拼错的键会被静默接受，列表少一列没人报错。
    const orderRules = body.data.orderRules;
    assertKnownColumns('standardColumns', orderRules?.standardColumns, STANDARD_ORDER_COLUMN_KEYS);
    assertKnownColumns('tourColumns', orderRules?.tourColumns, TOUR_ORDER_COLUMN_KEYS);

    const changedSensitiveKey = SENSITIVE_KEYS.find(
      (key) => key in data && JSON.stringify(data[key]) !== JSON.stringify(previous[key]),
    );
    if (changedSensitiveKey && !body.confirmed) {
      throw new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Changing financial or permission settings requires confirmation',
        { field: 'confirmed', key: changedSensitiveKey },
      );
    }

    // 操作密码闸门在确认闸门之后：先让前端看到「这是敏感变更」，再要求给口令。
    await assertOperationPassword(body, previous, data, changedSensitiveKey);

    const result = await repository(context).update(
      organizationId,
      body.data,
      body.expectedVersion,
    );
    if (result.error === 'VERSION_CONFLICT') {
      throw new ApiHttpError(
        409,
        ERROR_CODES.STATE_CONFLICT,
        'Company settings were changed by someone else; reload before saving',
        { reason: 'VERSION_MISMATCH', currentVersion: current.version },
      );
    }
    if (result.error === 'INVALID_DATA') {
      throw new ApiHttpError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid company settings payload');
    }
    return respond(context, 'updateCompanySettings', result.settings!);
  },
);

/**
 * 手动补跑「收付款均达 100% 后自动锁团」。
 *
 * 目标站是后台按 `orderRules.autoLockOnComplete` 扫一遍；复刻版没有可用的 cron 绑定，
 * 所以先提供这个可调用的幂等入口，判定口径与后台完全一致（见迁移
 * 20261208000001_order_auto_lock.sql）。
 *
 * 开关没开时回 400 而不是 200 + 0：回 200 会让前端以为「跑过了、只是没有单要锁」，
 * 而真实原因是这个组织根本没启用自动锁团——两件事必须能被区分。
 */
companySettingsRoutes.post(
  ROUTES.autoLockOrders.path,
  requireAuth(),
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  async (context) => {
    // 请求体是空对象且 strict：这个动作没有参数，传了没被用上的字段就是调用方误解。
    await parseJson(context, autoLockOrdersRequestSchema);
    const organizationId = context.get('auth').organizationId;
    const settings = await repository(context).get(organizationId);
    if (settings.data.orderRules?.autoLockOnComplete !== true) {
      throw new ApiHttpError(
        400,
        ERROR_CODES.VALIDATION_ERROR,
        'Auto lock on completion is disabled for this organization',
        { field: 'orderRules.autoLockOnComplete' },
      );
    }
    const lockedCount = await repository(context).autoLock(organizationId);
    return respond(context, 'autoLockOrders', { lockedCount });
  },
);
