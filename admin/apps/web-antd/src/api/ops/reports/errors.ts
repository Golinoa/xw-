/**
 * 报表域错误呈现映射。
 *
 * 契约约束：前端不解析后端 `message`，只按 `code` + `details.reason` 映射中文，
 * 并且必须把 `requestId` 交给运营，便于与后端日志对账。
 */
import { OpsApiError, toOpsApiError } from '#/api/adapter/errors';

export type ReportErrorKind =
  | 'conflict'
  | 'network'
  | 'not_found'
  | 'permission'
  | 'unknown'
  | 'validation';

export interface ReportErrorView {
  canRetry: boolean;
  description: string;
  kind: ReportErrorKind;
  reason?: string;
  requestId?: string;
  title: string;
}

/** 报表筛选参数的 `details.reason` 文案（后端 routes.ts 的 invalidFilter 分支）。 */
const REASON_TEXT: Readonly<Record<string, string>> = {
  INVALID_COMMAND_TYPE: '命令类型不在可选范围内',
  INVALID_GROUP_BY: '分组方式只能是客户、合同或到期月份',
  INVALID_SUBJECT_TYPE: '权益类型只能是订阅或授权',
  INVALID_WINDOW: '临期窗口天数必须在 1 到 365 之间',
};

function build(
  view: Omit<ReportErrorView, 'canRetry'> &
    Partial<Pick<ReportErrorView, 'canRetry'>>,
): ReportErrorView {
  return { canRetry: view.canRetry ?? false, ...view };
}

export function describeReportError(error: unknown): ReportErrorView {
  const apiError = error instanceof OpsApiError ? error : toOpsApiError(error);
  const reason = apiError.reason;
  const reasonText = reason ? REASON_TEXT[reason] : undefined;
  const requestId = apiError.requestId;

  if (apiError.kind === 'network' || apiError.kind === 'timeout') {
    return build({
      canRetry: true,
      description:
        '请求没有收到服务端响应。请确认网络后重试，数据统计时间以服务端为准。',
      kind: 'network',
      requestId,
      title: '网络异常',
    });
  }

  if (apiError.status === 401) {
    return build({
      description: '登录状态已失效，请重新登录后重试。',
      kind: 'permission',
      requestId,
      title: '登录状态已失效',
    });
  }

  if (apiError.status === 403) {
    return build({
      description:
        reasonText ?? '当前账号没有执行该动作的权限，请联系运营管理员。',
      kind: 'permission',
      reason,
      requestId,
      title: '无查看权限',
    });
  }

  if (apiError.status === 400) {
    return build({
      description:
        reasonText ?? '筛选条件未通过校验，请检查日期、窗口天数与枚举取值。',
      kind: 'validation',
      reason,
      requestId,
      title: '筛选条件有误',
    });
  }

  if (apiError.status === 409) {
    return build({
      description: reasonText ?? '数据状态已变化，请刷新后重试。',
      kind: 'conflict',
      reason,
      requestId,
      title: '数据状态冲突',
    });
  }

  if (apiError.status !== undefined && apiError.status >= 500) {
    return build({
      canRetry: true,
      description:
        '服务端处理报表失败，请稍后重试；多次失败请把请求 ID 交给后端排查。',
      kind: 'unknown',
      requestId,
      title: '服务暂时不可用',
    });
  }

  return build({
    description: apiError.userMessage,
    kind: 'unknown',
    reason,
    requestId,
    title: '查询失败',
  });
}
