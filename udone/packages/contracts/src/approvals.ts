import { z } from 'zod';

/**
 * 审批流配置（R-APPROVAL-01）。
 *
 * 数据库侧早就有 `organization_approval_flows` 与 `set_approval_flow()`，
 * 缺的一直是 HTTP 与界面：改审批级次只能进数据库，属于运维事故隐患。
 *
 * 步骤权限只允许这三个：它们是「能对财务申请做决定」的真实权限码。
 * 放开成任意字符串，配置错一次就是审批链没人能推。
 */
export const APPROVAL_STEP_PERMISSIONS = [
  'finance.approve',
  'settings.manage',
  'finance.write',
] as const;

export const approvalStepPermissionSchema = z.enum(APPROVAL_STEP_PERMISSIONS);
export type ApprovalStepPermission = z.infer<typeof approvalStepPermissionSchema>;

/**
 * 目标站审批配置用「角色 + 指定人」描述每一级由谁审（收款流与付款流各一套）。
 *
 * 复刻版保留角色作为配置入口，但判定仍走权限码：
 * 角色是可叠加的（一个人可能同时是 finance 和 admin），权限才是一一判定的东西。
 * 两者必须一致，否则配置页说「财务审」而引擎按「管理员」判，是最难查的一类 bug。
 */
export const APPROVAL_ROLES = ['admin', 'operator', 'finance', 'sales'] as const;
export const approvalRoleSchema = z.enum(APPROVAL_ROLES);
export type ApprovalRole = z.infer<typeof approvalRoleSchema>;

/** 角色 → 该级权限。角色只是配置时的说法，落库与判定统一用权限码。 */
export const APPROVAL_ROLE_PERMISSION: Record<ApprovalRole, ApprovalStepPermission> = {
  admin: 'settings.manage',
  operator: 'finance.write',
  finance: 'finance.approve',
  sales: 'finance.write',
};

/**
 * 收款流与付款流各自独立配置（目标站 `/settings/approval` 就是两栏）。
 *
 * 合成一条流会让「收款只走财务、付款要走财务+管理员」这种常见口径配不出来——
 * 而收钱和付钱的风险本来就不对称。
 */
export const APPROVAL_STREAMS = ['receipt', 'payment'] as const;
export const approvalStreamSchemaKey = z.enum(APPROVAL_STREAMS);
export type ApprovalStreamKey = z.infer<typeof approvalStreamSchemaKey>;

export const approvalStepSchema = z
  .object({
    step: z.number().int().min(1).max(3),
    permission: approvalStepPermissionSchema,
    /** 目标站的角色口径；给了就必须与 permission 对应，见下方 superRefine。 */
    role: approvalRoleSchema.optional(),
    /**
     * 指定审批人。null 表示「任何人」（只要有该级权限就能审）；
     * 给了具体成员后，这一级只认这个人——目标站下拉默认「任何人」。
     */
    userId: z.string().uuid().nullable().optional(),
  })
  .superRefine((step, ctx) => {
    if (step.role !== undefined && APPROVAL_ROLE_PERMISSION[step.role] !== step.permission) {
      ctx.addIssue({
        code: 'custom',
        message: `角色 ${step.role} 对应的权限是 ${APPROVAL_ROLE_PERMISSION[step.role]}，与 permission 不一致`,
        path: ['permission'],
      });
    }
  });
export type ApprovalStep = z.infer<typeof approvalStepSchema>;

/** 级次从 1 连续编号且不重复：`decide_finance_application` 按 current_step 顺序推进。 */
const orderedSteps = z
  .array(approvalStepSchema)
  .min(1)
  .max(3)
  .superRefine((steps, ctx) => {
    const numbers = steps.map((item) => item.step).sort((left, right) => left - right);
    if (numbers.some((value, index) => value !== index + 1)) {
      ctx.addIssue({
        code: 'custom',
        message: '审批级次必须从 1 开始连续编号',
        path: [],
      });
    }
  });

/**
 * 执行人：目标站的 executor 开关。
 *
 * 开启后该流终审通过还要落一个「谁去实际收/付」的角色，用于把审批结果分派到人。
 * 复刻版只存配置、不改记账链路——执行人是谁不改变「终审通过才计入已收」这条不变式。
 */
export const approvalExecutorSchema = z.object({
  enabled: z.boolean(),
  role: approvalRoleSchema.nullable(),
});
export type ApprovalExecutor = z.infer<typeof approvalExecutorSchema>;

export const approvalStreamSchema = z.object({
  steps: orderedSteps,
  executor: approvalExecutorSchema,
});
export type ApprovalStream = z.infer<typeof approvalStreamSchema>;

export const approvalStreamsSchema = z.object({
  receipt: approvalStreamSchema,
  payment: approvalStreamSchema,
});
export type ApprovalStreams = z.infer<typeof approvalStreamsSchema>;

export const approvalFlowSchema = z
  .object({
    /**
     * 兼容字段：早期只有一条流，存量快照与既有客户端都读这里。
     * 新客户端读 `streams`；两条流配置相同时 `steps` 与 `streams.receipt.steps` 一致。
     */
    steps: orderedSteps,
    allowSelfApproval: z.boolean(),
    /**
     * 允许组织管理员（role = admin 且 active）审核自己提交的申请。
     * 独立于 allowSelfApproval（那是全员放开自审），默认打开；
     * 关闭时管理员自己提交的待审单必须交给他人审核。
     */
    allowAdminSelfApproval: z.boolean().default(true),
    allowWithdraw: z.boolean(),
    /** 收款流与付款流。缺省时按 `steps` 补齐（见 `approvalStreamsOf`）。 */
    streams: approvalStreamsSchema.optional(),
  })
  .superRefine((flow, ctx) => {
    if (flow.streams === undefined) return;
    // steps 是对外兼容字段，必须与收款流一致，否则同一个配置有两个真相。
    const receipt = flow.streams.receipt.steps;
    const same =
      receipt.length === flow.steps.length &&
      receipt.every(
        (item, index) =>
          item.step === flow.steps[index]?.step &&
          item.permission === flow.steps[index]?.permission,
      );
    if (!same) {
      ctx.addIssue({
        code: 'custom',
        message: 'steps 必须与 streams.receipt.steps 一致',
        path: ['steps'],
      });
    }
  });

export type ApprovalFlow = z.infer<typeof approvalFlowSchema>;

/** 取某条流的配置；没有 streams 时用顶层 steps 补齐，保证老数据也能渲染。 */
export function approvalStreamOf(flow: ApprovalFlow, key: ApprovalStreamKey): ApprovalStream {
  const stream = flow.streams?.[key];
  if (stream !== undefined) return stream;
  return { steps: flow.steps, executor: { enabled: false, role: null } };
}

/** 用顶层 steps 补齐两条流，供界面初次渲染。 */
export function approvalStreamsOf(flow: ApprovalFlow): ApprovalStreams {
  return {
    receipt: approvalStreamOf(flow, 'receipt'),
    payment: approvalStreamOf(flow, 'payment'),
  };
}
