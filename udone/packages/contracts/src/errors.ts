import { z } from 'zod';

/**
 * 全站错误码唯一真源。新增错误码只能改这里，前端按 code 映射文案，不解析 message。
 */
export const ERROR_CODES = {
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  FORBIDDEN: 'FORBIDDEN',
  /** 请求带了组织上下文，但调用者不属于该组织或该组织不是当前会话组织。 */
  TENANT_SCOPE_DENIED: 'TENANT_SCOPE_DENIED',
  ORG_CONTEXT_REQUIRED: 'ORG_CONTEXT_REQUIRED',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  /**
   * 运营端通用状态机冲突（契约 §6.3）。
   *
   * 不复用 `ORDER_STATE_CONFLICT`：那个码属于租户侧订单状态机，前端按它渲染的
   * 文案与后续动作都不同。两个域共用一个码，症状是运营端把「不能移除最后一个
   * 管理员」显示成「订单状态不允许该操作」。
   */
  STATE_CONFLICT: 'STATE_CONFLICT',
  /** 主数据仍被业务单据引用，不能物理删除（需求 §19.2）。 */
  OBJECT_REFERENCED: 'OBJECT_REFERENCED',
  /** 订单当前状态不允许该动作，例如对已锁团订单执行确认出团。 */
  ORDER_STATE_CONFLICT: 'ORDER_STATE_CONFLICT',
  /** 订单金额行已经发生收付款，不能从编辑请求里删除。 */
  ORDER_LINE_HAS_PAYMENTS: 'ORDER_LINE_HAS_PAYMENTS',
  /** 金额行的新金额低于已确认 + 在途，会让可申请余额变成负数。 */
  ORDER_LINE_AMOUNT_CONFLICT: 'ORDER_LINE_AMOUNT_CONFLICT',
  /** 申请金额超过该明细行的可申请余额（已扣掉在途）。 */
  FINANCE_AMOUNT_EXCEEDS_AVAILABLE: 'FINANCE_AMOUNT_EXCEEDS_AVAILABLE',
  /** 申请已经不在待审状态，或者审批级次与当前进度不符。 */
  FINANCE_APPLICATION_STATE_CONFLICT: 'FINANCE_APPLICATION_STATE_CONFLICT',
  /**
   * 同一订单内已有相同「证件类型 + 证件号」的游客。
   *
   * 不复用通用 `CONFLICT`：这个名字要出现在导入结果的逐行错误里，而
   * 「数据已被他人修改」对着一份要改的 CSV 完全没有指导意义。
   */
  TOURIST_DOCUMENT_CONFLICT: 'TOURIST_DOCUMENT_CONFLICT',
  /** 创建人不能审批自己提交的申请（当前固定禁止，不做开关）。 */
  FINANCE_SELF_APPROVAL_FORBIDDEN: 'FINANCE_SELF_APPROVAL_FORBIDDEN',
  /**
   * 结算金额超过这条应付明细还能结的额度（应付金额 − 已确认结算）。
   *
   * 不复用 `FINANCE_AMOUNT_EXCEEDS_AVAILABLE`：那个码的文案是「可申请余额（已扣在途）」，
   * 而结算看的是累计已结算金额，两者不是同一个数。混用会让用户盯着错误的数字改金额。
   */
  SETTLEMENT_AMOUNT_EXCEEDS_AVAILABLE: 'SETTLEMENT_AMOUNT_EXCEEDS_AVAILABLE',
  /** 结算批次已确认或已作废，不能再确认 / 作废。 */
  SETTLEMENT_STATE_CONFLICT: 'SETTLEMENT_STATE_CONFLICT',
  /**
   * 同一个 Idempotency-Key 被用于了不一样的内容。
   *
   * 与通用 `CONFLICT` 分开是为了让调用方能区分「业务对象状态冲突」与
   * 「幂等键被复用」：后者是客户端 bug，重试永远不会成功，必须换 key。
   */
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  /**
   * 租户命令同步目标不可达/超时，结果未知（契约 §6.3，502）。
   *
   * details 固定带 `commandId` 与 `retryable`。命令本身仍以 pending 落库，
   * 运营侧不能把它显示成失败——那会让用户重试出一个重复命令。
   */
  SYNC_TARGET_UNAVAILABLE: 'SYNC_TARGET_UNAVAILABLE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /**
   * 要把订单排给一个不存在 / 已删除 / 已停用的导游。
   *
   * 不复用通用 VALIDATION_ERROR：前端要据此把人引到「导游管理」去启用他，
   * 而不是让用户对着「参数不合法」重填一遍订单表单。
   */
  GUIDE_INVALID: 'GUIDE_INVALID',
  /** 同一组织下已有同名且未删除的导游。 */
  GUIDE_NAME_CONFLICT: 'GUIDE_NAME_CONFLICT',
  /** 报账单据已经审批/驳回，不能再改结论；或请求的结论与当前状态一致。 */
  GUIDE_EXPENSE_STATE_CONFLICT: 'GUIDE_EXPENSE_STATE_CONFLICT',
  /**
   * 同一组织、同一父级下已有同名地区。
   *
   * 不复用通用 `CONFLICT`：地区的唯一键是「父级 + 名称」，前端要据此把用户引到
   * 那个已存在的兄弟地区（或改父级），而不是只显示一句「数据冲突」。
   */
  REGION_NAME_CONFLICT: 'REGION_NAME_CONFLICT',
  /**
   * 地区仍被引用，不能删除。details 固定带 `childCount` 与 `routeCount`。
   *
   * 不复用 `OBJECT_REFERENCED`：地区有两类引用（子地区 / 线路的 region 名称），
   * 两类的处理动作不同（先删子级 vs 先改线路），前端必须能分开显示。
   */
  REGION_REFERENCED: 'REGION_REFERENCED',
  /**
   * 要把公司里唯一一名启用状态的管理员改岗或停用。
   *
   * 不复用 `VALIDATION_ERROR`：这条规则不是「表单填错」，用户按提示重填一次仍然会失败，
   * 唯一出路是先把别人提成管理员。文案必须直接说出这件事。
   */
  MEMBER_LAST_ADMIN: 'MEMBER_LAST_ADMIN',
  /**
   * 前端选中的岗位在数据库里还不存在（角色白名单落后于代码）。
   *
   * 这是部署问题而不是用户输入问题：`20261202000001_role_split` 没应用时，销售 / 计调
   * 会在这里被数据库以 22023 拒掉。不复用 `VALIDATION_ERROR`，否则管理员看到的是
   * 「提交的内容不合法」，查半天也想不到是迁移没跑。
   */
  MEMBER_ROLE_UNSUPPORTED: 'MEMBER_ROLE_UNSUPPORTED',
  /**
   * 新建员工账户时邮箱已被其他账号占用。
   *
   * 不复用 `CONFLICT`：管理员需要知道该换邮箱，而不是看到一句「数据已存在或状态冲突」
   * 后反复刷新列表。
   */
  MEMBER_EMAIL_IN_USE: 'MEMBER_EMAIL_IN_USE',
  /** 管理员尝试删除自己的账号：必须由另一位管理员操作，避免把自己锁在系统外。 */
  MEMBER_SELF_DELETE: 'MEMBER_SELF_DELETE',
  /**
   * 租户 AI 积分不足以支付本次解析。
   *
   * details 固定带 `remaining` 与 `required`：前端要在提交前就显示「剩余 X，需要 Y」，
   * 而不是只给一句「操作失败」。
   */
  AI_CREDITS_INSUFFICIENT: 'AI_CREDITS_INSUFFICIENT',
  /** 账号服务（Supabase Auth）拒绝了管理员设置的新密码（如弱密码/与原密码相同）。 */
  MEMBER_PASSWORD_REJECTED: 'MEMBER_PASSWORD_REJECTED',
  /**
   * 建单/从模板导入时选的线路不存在、已软删或不属于本组织。
   *
   * 不复用 VALIDATION_ERROR：线路选择器是远程搜索，用户选到旧缓存项时应该知道
   * 重新选线路，而不是看到「参数不合法」去逐项检查表单。
   */
  ROUTE_NOT_AVAILABLE: 'ROUTE_NOT_AVAILABLE',
  /** 封团后修改申请已有未使用的批准：必须先完成本次修改，再提交新申请。 */
  MODIFY_REQUEST_ALREADY_APPROVED: 'MODIFY_REQUEST_ALREADY_APPROVED',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const errorCodeSchema = z.enum(Object.values(ERROR_CODES) as [ErrorCode, ...ErrorCode[]]);

/** 失败响应体：扁平结构，不套 success 包装层。 */
export const apiErrorBodySchema = z.object({
  code: errorCodeSchema,
  message: z.string(),
  requestId: z.string(),
  details: z.unknown().optional(),
});

export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;
