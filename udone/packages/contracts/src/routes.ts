import { z } from 'zod';
import { approvalFlowSchema } from './approvals';
import { auditFacetsResponseSchema, auditListQuerySchema, auditListResponseSchema } from './audit';
import { authContextSchema } from './auth';
import {
  convertLeadResponseSchema,
  convertLeadToOrderRequestSchema,
  convertLeadToOrderResponseSchema,
  leadFunnelQuerySchema,
  leadFunnelResponseSchema,
  createLeadRequestSchema,
  createLeadResponseSchema,
  followUpLeadRequestSchema,
  leadActionRequestSchema,
  leadDetailResponseSchema,
  leadListQuerySchema,
  leadListResponseSchema,
  leadSettingsSchema,
  updateLeadSettingsRequestSchema,
} from './crm';
import {
  orderAiCreditBalanceSchema,
  orderAiProviderSchema,
  orderAiProviderTestResponseSchema,
  orderAiSuggestRequestSchema,
  orderAiSuggestResponseSchema,
  updateOrderAiProviderRequestSchema,
} from './order-ai';
import {
  rolePermissionsResponseSchema,
  updateRolePermissionsRequestSchema,
} from './role-permissions';
import { reportQuerySchema, reportResponseSchema, supplierReportResponseSchema } from './reports';
import {
  createOrderModifyRequestSchema,
  createOrderModifyRequestResponseSchema,
  decideOrderModifyRequestSchema,
  decideOrderModifyRequestResponseSchema,
  orderModifyRequestListResponseSchema,
} from './order-modify-requests';
import { dashboardOverviewQuerySchema, dashboardOverviewResponseSchema } from './dashboard';
import { dashboardRolesQuerySchema, dashboardRolesResponseSchema } from './dashboard-roles';
import { homeRemindersQuerySchema, homeRemindersResponseSchema } from './home-reminders';
import {
  createRegionRequestSchema,
  regionDeletedResponseSchema,
  regionListQuerySchema,
  regionListResponseSchema,
  regionParamsSchema,
  regionResponseSchema,
  updateRegionRequestSchema,
} from './regions';
import {
  createProductCategoryRequestSchema,
  productCategoryDeletedResponseSchema,
  productCategoryListQuerySchema,
  productCategoryListResponseSchema,
  productCategoryParamsSchema,
  productCategoryResponseSchema,
  updateProductCategoryRequestSchema,
} from './product-categories';
import {
  accountBalanceListResponseSchema,
  adjustBalanceRequestSchema,
  adjustBalanceResponseSchema,
  createFundAccountRequestSchema,
  createFundAccountResponseSchema,
} from './balances';
import {
  autoLockOrdersRequestSchema,
  autoLockOrdersResponseSchema,
  companySettingsSchema,
  updateCompanySettingsRequestSchema,
  updatePaymentMethodsRequestSchema,
} from './company-settings';
import {
  accessTenantAttachmentResponseSchema,
  completeTenantAttachmentRequestSchema,
  completeTenantAttachmentResponseSchema,
  createTenantAttachmentRequestSchema,
  createTenantAttachmentResponseSchema,
  deleteTenantAttachmentRequestSchema,
  deleteTenantAttachmentResponseSchema,
  listTenantAttachmentsQuerySchema,
  listTenantAttachmentsResponseSchema,
  reorderTenantAttachmentsRequestSchema,
  reorderTenantAttachmentsResponseSchema,
} from './tenant-attachments';
import {
  listOrderItineraryResponseSchema,
  orderItineraryDiffResponseSchema,
  orderItineraryFromRouteRequestSchema,
  orderItineraryFromRouteResponseSchema,
  replaceOrderItineraryRequestSchema,
  replaceOrderItineraryResponseSchema,
  saveOrderItineraryAsRouteRequestSchema,
  saveOrderItineraryAsRouteResponseSchema,
} from './order-itinerary';
import {
  replaceRouteItineraryRequestSchema,
  routeItineraryParamsSchema,
  routeItineraryResponseSchema,
} from './route-itinerary';
import {
  createShareLinkRequestSchema,
  createShareLinkResponseSchema,
  listShareLinksQuerySchema,
  listShareLinksResponseSchema,
  publicSharedImageParamsSchema,
  publicSharedParamsSchema,
  publicSharedPayloadSchema,
  revokeShareLinkResponseSchema,
  shareLinkParamsSchema,
} from './share-links';
import {
  markAllNotificationsReadResponseSchema,
  markNotificationsReadRequestSchema,
  markNotificationsReadResponseSchema,
  notificationListQuerySchema,
  notificationListResponseSchema,
  notificationUnreadResponseSchema,
} from './notifications';
import {
  createCustomerRequestSchema,
  createCustomerResponseSchema,
  createCustomerTagRequestSchema,
  batchCustomerTagsRequestSchema,
  batchCustomerTagsResponseSchema,
  customerDeletedResponseSchema,
  customerExportQuerySchema,
  customerExportResponseSchema,
  customerListQuerySchema,
  customerListResponseSchema,
  customerParamsSchema,
  customerPurgeRequestSchema,
  customerPurgeResponseSchema,
  customerRecycleBinQuerySchema,
  customerRecycleBinResponseSchema,
  customerResponseSchema,
  customerRestoredResponseSchema,
  customerSourceDeletedResponseSchema,
  customerSourceListQuerySchema,
  customerSourceListResponseSchema,
  customerSourceParamsSchema,
  customerSourceResponseSchema,
  createCustomerSourceRequestSchema,
  updateCustomerSourceRequestSchema,
  customerTagDeletedResponseSchema,
  customerTagListResponseSchema,
  customerTagParamsSchema,
  customerTagResponseSchema,
  updateCustomerRequestSchema,
  updateCustomerTagRequestSchema,
} from './customers';
import type { HttpMethod } from './http';
import {
  opsAuditEventListQuerySchema,
  opsAuditEventListResponseSchema,
  opsOperatorInvitationRequestSchema,
  opsOperatorInvitationResponseSchema,
  opsOperatorListQuerySchema,
  opsOperatorListResponseSchema,
  opsOperatorUpdateRequestSchema,
  opsOperatorUpdateResponseSchema,
  opsRoleCreateRequestSchema,
  opsRoleCreateResponseSchema,
  opsRoleListResponseSchema,
  opsRoleUpdateRequestSchema,
  opsRoleUpdateResponseSchema,
} from './ops/accounts';
import { opsLoginRequestSchema, opsLogoutResponseSchema, opsTokenResponseSchema } from './ops/auth';
import {
  opsFeatureCreateRequestSchema,
  opsFeatureListQuerySchema,
  opsFeatureListResponseSchema,
  opsFeatureResponseSchema,
  opsFeatureUpdateRequestSchema,
  opsPackageCreateRequestSchema,
  opsPackageCreateResponseSchema,
  opsPackageDetailResponseSchema,
  opsPackageListQuerySchema,
  opsPackageListResponseSchema,
  opsPackagePriceVersionCreateRequestSchema,
  opsPackagePriceVersionCreateResponseSchema,
  opsPackageTransitionRequestSchema,
  opsPackageTransitionResponseSchema,
  opsPackageUpdateRequestSchema,
  opsPackageUpdateResponseSchema,
  opsPriceVersionListResponseSchema,
  opsProductCreateRequestSchema,
  opsProductListQuerySchema,
  opsProductListResponseSchema,
  opsProductResponseSchema,
  opsProductUpdateRequestSchema,
} from './ops/catalog';
import {
  opsContractAmendmentCreateRequestSchema,
  opsContractAmendmentCreateResponseSchema,
  opsContractAmendmentTransitionRequestSchema,
  opsContractAmendmentTransitionResponseSchema,
  opsContractAttachmentAccessResponseSchema,
  opsContractAttachmentCompleteRequestSchema,
  opsContractAttachmentCompleteResponseSchema,
  opsContractAttachmentCreateRequestSchema,
  opsContractAttachmentCreateResponseSchema,
  opsContractAttachmentListResponseSchema,
  opsContractCreateRequestSchema,
  opsContractCreateResponseSchema,
  opsContractDetailResponseSchema,
  opsContractEntitlementPreviewResponseSchema,
  opsContractListQuerySchema,
  opsContractListResponseSchema,
  opsContractRenewalRequestSchema,
  opsContractRenewalResponseSchema,
  opsContractTransitionRequestSchema,
  opsContractTransitionResponseSchema,
  opsContractUpdateRequestSchema,
  opsContractUpdateResponseSchema,
  opsContractVersionListResponseSchema,
} from './ops/contracts';
import {
  opsCustomerContactCreateRequestSchema,
  opsCustomerContactDeleteResponseSchema,
  opsCustomerContactListResponseSchema,
  opsCustomerContactResponseSchema,
  opsCustomerContactUpdateRequestSchema,
  opsCustomerCreateRequestSchema,
  opsCustomerCreateResponseSchema,
  opsCustomerDetailResponseSchema,
  opsCustomerDuplicateCheckRequestSchema,
  opsCustomerDuplicateCheckResponseSchema,
  opsCustomerListQuerySchema,
  opsCustomerListResponseSchema,
  opsCustomerOverviewResponseSchema,
  opsCustomerTransitionRequestSchema,
  opsCustomerTransitionResponseSchema,
  opsCustomerUpdateRequestSchema,
  opsCustomerUpdateResponseSchema,
} from './ops/customers';
import {
  opsChangeRequestCreateRequestSchema,
  opsChangeRequestCreateResponseSchema,
  opsChangeRequestDetailResponseSchema,
  opsChangeRequestListQuerySchema,
  opsChangeRequestListResponseSchema,
  opsChangeRequestTransitionRequestSchema,
  opsChangeRequestTransitionResponseSchema,
  opsLicenseCreateRequestSchema,
  opsLicenseCreateResponseSchema,
  opsLicenseDetailResponseSchema,
  opsLicenseListQuerySchema,
  opsLicenseListResponseSchema,
  opsLicenseTransitionResponseSchema,
  opsSnapshotDetailResponseSchema,
  opsSnapshotListQuerySchema,
  opsSnapshotListResponseSchema,
  opsSubjectTransitionRequestSchema,
  opsSubscriptionCreateRequestSchema,
  opsSubscriptionCreateResponseSchema,
  opsSubscriptionDetailResponseSchema,
  opsSubscriptionListQuerySchema,
  opsSubscriptionListResponseSchema,
  opsSubscriptionTransitionResponseSchema,
} from './ops/entitlements';
import {
  opsDeploymentCreateRequestSchema,
  opsDeploymentCreateResponseSchema,
  opsDeploymentDetailResponseSchema,
  opsDeploymentListQuerySchema,
  opsDeploymentListResponseSchema,
  opsDeploymentTransitionRequestSchema,
  opsDeploymentTransitionResponseSchema,
  opsDeploymentUpdateRequestSchema,
  opsDeploymentUpdateResponseSchema,
  opsDeploymentVersionRecordCreateRequestSchema,
  opsDeploymentVersionRecordCreateResponseSchema,
  opsDeploymentVersionRecordListQuerySchema,
  opsDeploymentVersionRecordListResponseSchema,
} from './ops/deployment';
import { opsOverviewQuerySchema, opsOverviewResponseSchema } from './ops/overview';
import {
  opsAiCreditGrantRequestSchema,
  opsAiCreditGrantResponseSchema,
  opsAiCreditLedgerQuerySchema,
  opsAiCreditLedgerResponseSchema,
  opsAiCreditListQuerySchema,
  opsAiCreditListResponseSchema,
  opsAiProviderSchema,
  opsAiProviderTestResponseSchema,
  updateOpsAiProviderRequestSchema,
} from './ops/ai';
import {
  opsDeploymentVersionReportQuerySchema,
  opsDeploymentVersionReportResponseSchema,
  opsExpiringEntitlementReportQuerySchema,
  opsExpiringEntitlementReportResponseSchema,
  opsReceivableReportQuerySchema,
  opsReceivableReportResponseSchema,
  opsTenantSyncFailureReportQuerySchema,
  opsTenantSyncFailureReportResponseSchema,
} from './ops/reports';
import {
  opsDictionaryItemCreateRequestSchema,
  opsDictionaryItemCreateResponseSchema,
  opsDictionaryItemUpdateRequestSchema,
  opsDictionaryItemUpdateResponseSchema,
  opsDictionaryListQuerySchema,
  opsDictionaryListResponseSchema,
  opsSettingsResponseSchema,
  opsSettingsUpdateRequestSchema,
} from './ops/settings';
import {
  opsExportCreateRequestSchema,
  opsExportCreateResponseSchema,
  opsExportDetailResponseSchema,
  opsExportListQuerySchema,
  opsExportListResponseSchema,
} from './ops/exports';
import {
  opsTenantCommandAttemptListResponseSchema,
  opsTenantCommandCreateRequestSchema,
  opsTenantCommandCreateResponseSchema,
  opsTenantCommandDetailResponseSchema,
  opsTenantCommandListQuerySchema,
  opsTenantCommandListResponseSchema,
  opsTenantCommandTransitionRequestSchema,
  opsTenantCommandTransitionResponseSchema,
  opsTenantMappingCreateRequestSchema,
  opsTenantMappingCreateResponseSchema,
  opsTenantMappingDetailResponseSchema,
  opsTenantMappingListQuerySchema,
  opsTenantMappingListResponseSchema,
  opsTenantMappingUpdateRequestSchema,
  opsTenantMappingUpdateResponseSchema,
} from './ops/tenant-integration';
import {
  opsReceivableDetailResponseSchema,
  opsReceivableExtensionCreateRequestSchema,
  opsReceivableExtensionCreateResponseSchema,
  opsReceivableListQuerySchema,
  opsReceivableListResponseSchema,
  opsReceivablePlanCreateRequestSchema,
  opsReceivablePlanCreateResponseSchema,
} from './ops/receivables';
import {
  opsReceiptAllocationCreateRequestSchema,
  opsReceiptAllocationCreateResponseSchema,
  opsReceiptAllocationReverseRequestSchema,
  opsReceiptAllocationReverseResponseSchema,
  opsReceiptCreateRequestSchema,
  opsReceiptCreateResponseSchema,
  opsReceiptDetailResponseSchema,
  opsReceiptListResponseSchema,
  opsReceiptReverseRequestSchema,
  opsReceiptReverseResponseSchema,
  opsReceiptTransitionRequestSchema,
  opsReceiptTransitionResponseSchema,
  opsRefundCreateRequestSchema,
  opsRefundCreateResponseSchema,
  opsRefundListResponseSchema,
  opsRefundTransitionRequestSchema,
  opsRefundTransitionResponseSchema,
} from './ops/receipts';
import {
  opsTicketAssignRequestSchema,
  opsTicketAssignableOperatorsResponseSchema,
  opsTicketCreateRequestSchema,
  opsTicketDetailResponseSchema,
  opsTicketEventCreateRequestSchema,
  opsTicketEventCreateResponseSchema,
  opsTicketListQuerySchema,
  opsTicketListResponseSchema,
  opsTicketReferenceCreateRequestSchema,
  opsTicketReferenceCreateResponseSchema,
  opsTicketResponseSchema,
  opsTicketTimelineResponseSchema,
  opsTicketTransitionRequestSchema,
  opsTicketUpdateRequestSchema,
  opsTicketWriteResponseSchema,
} from './ops/tickets';
import { opsMetaResponseSchema } from './ops/meta';
import { opsPermissionListResponseSchema, opsSessionResponseSchema } from './ops/session';
import {
  createFinanceApplicationRequestSchema,
  createFinanceRefundRequestSchema,
  decideFinanceApplicationRequestSchema,
  financeApplicationBatchRequestSchema,
  financeApplicationBatchResponseSchema,
  financeApplicationDetailResponseSchema,
  financeApplicationListQuerySchema,
  financeApplicationListResponseSchema,
  financeApplicationParamsSchema,
  financeApplicationReasonRequestSchema,
  financeApplicationResponseSchema,
  resubmitFinanceApplicationRequestSchema,
} from './finance-applications';
import {
  financeListQuerySchema,
  orderFinanceResponseSchema,
  payableListQuerySchema,
  payableListResponseSchema,
  receivableListResponseSchema,
} from './finance';
import {
  createGroupTourBookingRequestSchema,
  groupTourListResponseSchema,
  upsertGroupTourDepartureRequestSchema,
  upsertGroupTourProductRequestSchema,
} from './group-tours';
import {
  listLocalTourRegistrationsQuerySchema,
  listLocalTourRegistrationsResponseSchema,
  updateLocalTourRegistrationStatusRequestSchema,
  updateLocalTourRegistrationStatusResponseSchema,
} from './local-tours';
import {
  assignOrderOwnersRequestSchema,
  createOrderRequestSchema,
  orderDeleteRequestSchema,
  orderBatchLockRequestSchema,
  orderBatchLockResponseSchema,
  orderDeletedResponseSchema,
  orderExportQuerySchema,
  orderExportResponseSchema,
  orderListQuerySchema,
  orderListResponseSchema,
  orderParamsSchema,
  orderRecycleBinQuerySchema,
  orderRecycleBinResponseSchema,
  orderReconcileRequestSchema,
  orderReconcileResponseSchema,
  orderResponseSchema,
  orderRestoredResponseSchema,
  transitionOrderRequestSchema,
  updateOrderRequestSchema,
  upsertResourceArrangementRequestSchema,
} from './orders';
import { orderCalendarQuerySchema, orderCalendarResponseSchema } from './order-calendar';
import {
  createSupplierRequestSchema,
  supplierDeletedResponseSchema,
  supplierListQuerySchema,
  supplierListResponseSchema,
  supplierParamsSchema,
  supplierRecycleBinQuerySchema,
  supplierRecycleBinResponseSchema,
  supplierResponseSchema,
  supplierRestoredResponseSchema,
  updateSupplierRequestSchema,
} from './suppliers';
import {
  cancelSettlementRequestSchema,
  createSettlementRequestSchema,
  settlementBatchDetailResponseSchema,
  settlementCandidateListQuerySchema,
  settlementCandidateListResponseSchema,
  settlementListQuerySchema,
  settlementListResponseSchema,
  settlementTransitionResponseSchema,
} from './settlements';
import {
  createTourRouteRequestSchema,
  routeCoverParamsSchema,
  routeCoverResponseSchema,
  setRouteCoverRequestSchema,
  tourRouteDeletedResponseSchema,
  tourRouteListQuerySchema,
  tourRouteListResponseSchema,
  tourRouteParamsSchema,
  tourRouteRecycleBinQuerySchema,
  tourRouteRecycleBinResponseSchema,
  tourRouteResponseSchema,
  tourRouteRestoredResponseSchema,
  updateTourRouteRequestSchema,
} from './tour-routes';
import { healthResponseSchema } from './health';
import {
  createTouristRequestSchema,
  orderTouristParamsSchema,
  touristDeletedResponseSchema,
  touristImportPreviewResponseSchema,
  touristImportRequestSchema,
  touristImportResultSchema,
  touristParamsSchema,
  touristResponseSchema,
  touristRosterResponseSchema,
  touristTemplateResponseSchema,
  updateTouristRequestSchema,
} from './tourists';
import {
  createGuideExpenseRequestSchema,
  createGuideRequestSchema,
  guideDeletedResponseSchema,
  guideExpenseDecideRequestSchema,
  guideExpenseListQuerySchema,
  guideExpenseListResponseSchema,
  guideExpenseResponseSchema,
  guideListQuerySchema,
  guideListResponseSchema,
  guideParamsSchema,
  guideResponseSchema,
  guideScheduleQuerySchema,
  guideScheduleResponseSchema,
  updateGuideRequestSchema,
} from './guides';
import {
  acceptInvitationResponseSchema,
  createOrganizationInvitationRequestSchema,
  createOrganizationMemberRequestSchema,
  invitationParamsSchema,
  invitationResponseSchema,
  memberCreatedResponseSchema,
  memberDeletedResponseSchema,
  memberDetailResponseSchema,
  memberListResponseSchema,
  memberPasswordResetResponseSchema,
  memberUpdateResponseSchema,
  organizationInvitationListResponseSchema,
  resetMemberPasswordRequestSchema,
  revokeInvitationResponseSchema,
  updateOrganizationMemberRequestSchema,
} from './members';
import { meResponseSchema, memberParamsSchema } from './organizations';
import {
  profileResponseSchema,
  updateMyProfileRequestSchema,
  updateMyProfileResponseSchema,
} from './profile';

/**
 * 单个 HTTP 端点的契约定义。
 *
 * `request` 是入站校验（API 侧解析、前端发送前自检），`response` 是出站校验
 * （API 侧由 respond() 校验、前端由 api client 解析）。两端共用同一份 schema，
 * 字段增删只改一处。
 */
export interface RouteContract {
  readonly method: HttpMethod;
  readonly path: string;
  readonly request?: z.ZodType;
  readonly response: z.ZodType;
}

export function defineRoute<T extends RouteContract>(contract: T): T {
  return contract;
}

/**
 * 所有对外端点的唯一清单。新增端点必须先在 `ROUTES` 注册，否则
 * `tests/contracts/route-parity.test.ts` 会因路由与清单不一致而失败。
 */
export const ROUTES = {
  health: defineRoute({
    method: 'GET',
    path: '/api/health',
    response: healthResponseSchema,
  }),
  me: defineRoute({
    method: 'GET',
    path: '/api/me',
    response: meResponseSchema,
  }),
  /**
   * 公司由运营端开通（/api/v1/ops/*），租户侧没有自助建组织入口。
   * 这条端点已于 2026-12-18 下线：任何登录用户都能无限建租户，既没有 UI 也没有配额。
   */
  switchOrganization: defineRoute({
    method: 'POST',
    path: '/api/organizations/:id/switch',
    response: authContextSchema,
  }),
  listLeads: defineRoute({
    method: 'GET',
    path: '/api/leads',
    request: leadListQuerySchema,
    response: leadListResponseSchema,
  }),
  /** 线索设置：读当前组织的公海回收规则（缺行返回默认值）。 */
  getLeadSettings: defineRoute({
    method: 'GET',
    path: '/api/leads/settings',
    response: leadSettingsSchema,
  }),
  /** 写设置要 settings.manage；返回落库后的整份设置，前端直接回读。 */
  updateLeadSettings: defineRoute({
    method: 'PUT',
    path: '/api/leads/settings',
    request: updateLeadSettingsRequestSchema,
    response: leadSettingsSchema,
  }),
  getLead: defineRoute({
    method: 'GET',
    path: '/api/leads/:leadId',
    request: z.object({ leadId: z.string().min(1) }),
    response: leadDetailResponseSchema,
  }),
  createLead: defineRoute({
    method: 'POST',
    path: '/api/leads',
    request: createLeadRequestSchema,
    response: createLeadResponseSchema,
  }),
  followUpLead: defineRoute({
    method: 'POST',
    path: '/api/leads/follow-up',
    request: followUpLeadRequestSchema,
    response: z.object({ success: z.boolean() }),
  }),
  claimLead: defineRoute({
    method: 'POST',
    path: '/api/leads/claim',
    request: leadActionRequestSchema,
    response: z.object({ success: z.boolean() }),
  }),
  assignLead: defineRoute({
    method: 'POST',
    path: '/api/leads/assign',
    request: leadActionRequestSchema,
    response: z.object({ success: z.boolean() }),
  }),
  convertLeadToOrder: defineRoute({
    method: 'POST',
    path: '/api/leads/convert-order',
    request: convertLeadToOrderRequestSchema,
    response: convertLeadToOrderResponseSchema,
  }),
  getLeadFunnel: defineRoute({
    method: 'GET',
    path: '/api/leads/funnel',
    request: leadFunnelQuerySchema,
    response: leadFunnelResponseSchema,
  }),
  convertLead: defineRoute({
    method: 'POST',
    path: '/api/leads/convert',
    request: z.object({ leadId: z.string().min(1) }),
    response: convertLeadResponseSchema,
  }),
  getTenantReport: defineRoute({
    method: 'GET',
    path: '/api/reports/tenant',
    request: reportQuerySchema,
    response: reportResponseSchema,
  }),
  getDashboardOverview: defineRoute({
    method: 'GET',
    path: '/api/dashboard/overview',
    request: dashboardOverviewQuerySchema,
    response: dashboardOverviewResponseSchema,
  }),
  /**
   * 首页岗位视图指标（销售/计调/财务各自的卡片数字）。
   *
   * 与 overview 分开：那个是图表数据（按日收支 + 状态分布），这个是岗位指标
   * （订单数、收付款、已封团/未封团、行程阶段）。两者共用同一套口径函数。
   */
  getDashboardRoles: defineRoute({
    method: 'GET',
    path: '/api/dashboard/roles',
    request: dashboardRolesQuerySchema,
    response: dashboardRolesResponseSchema,
  }),
  /**
   * 首页提醒（当周出团/下团、已付/未付）。
   *
   * 与 `getDashboardRoles` 同一套统计（都是按岗位/数据范围），
   * 但它是「今天该看什么」的现算值，日期一翻就变。
   */
  getHomeReminders: defineRoute({
    method: 'GET',
    path: '/api/dashboard/reminders',
    request: homeRemindersQuerySchema,
    response: homeRemindersResponseSchema,
  }),
  getSupplierReport: defineRoute({
    method: 'GET',
    path: '/api/reports/suppliers',
    request: reportQuerySchema,
    response: supplierReportResponseSchema,
  }),
  listAccountBalances: defineRoute({
    method: 'GET',
    path: '/api/account-balances',
    response: accountBalanceListResponseSchema,
  }),
  createFundAccount: defineRoute({
    method: 'POST',
    path: '/api/fund-accounts',
    request: createFundAccountRequestSchema,
    response: createFundAccountResponseSchema,
  }),
  adjustAccountBalance: defineRoute({
    method: 'POST',
    path: '/api/account-balances/adjust',
    request: adjustBalanceRequestSchema,
    response: adjustBalanceResponseSchema,
  }),
  listAuditEvents: defineRoute({
    method: 'GET',
    path: '/api/audit-events',
    request: auditListQuerySchema,
    response: auditListResponseSchema,
  }),
  listAuditFacets: defineRoute({
    method: 'GET',
    path: '/api/audit-events/facets',
    response: auditFacetsResponseSchema,
  }),
  listNotifications: defineRoute({
    method: 'GET',
    path: '/api/notifications',
    request: notificationListQuerySchema,
    response: notificationListResponseSchema,
  }),
  notificationUnreadCount: defineRoute({
    method: 'GET',
    path: '/api/notifications/unread-count',
    response: notificationUnreadResponseSchema,
  }),
  markNotificationsRead: defineRoute({
    method: 'PATCH',
    path: '/api/notifications/read',
    request: markNotificationsReadRequestSchema,
    response: markNotificationsReadResponseSchema,
  }),
  markAllNotificationsRead: defineRoute({
    method: 'PATCH',
    path: '/api/notifications/read-all',
    response: markAllNotificationsReadResponseSchema,
  }),
  getCompanySettings: defineRoute({
    method: 'GET',
    path: '/api/company-settings',
    response: companySettingsSchema,
  }),
  updatePaymentMethods: defineRoute({
    method: 'PATCH',
    path: '/api/company-settings/payment-methods',
    request: updatePaymentMethodsRequestSchema,
    response: companySettingsSchema,
  }),
  updateCompanySettings: defineRoute({
    method: 'PATCH',
    path: '/api/company-settings',
    request: updateCompanySettingsRequestSchema,
    response: companySettingsSchema,
  }),
  /** 手动补跑自动锁团：只处理「已满额但还没锁」的订单，返回实际锁了几单。 */
  autoLockOrders: defineRoute({
    method: 'POST',
    path: '/api/company-settings/auto-lock',
    request: autoLockOrdersRequestSchema,
    response: autoLockOrdersResponseSchema,
  }),
  /** 审批流配置：读生效值（未配置时是默认两级），写只接受完整形状。 */
  getApprovalFlow: defineRoute({
    method: 'GET',
    path: '/api/approvals/flow',
    response: approvalFlowSchema,
  }),
  updateApprovalFlow: defineRoute({
    method: 'PATCH',
    path: '/api/approvals/flow',
    request: approvalFlowSchema,
    response: approvalFlowSchema,
  }),
  listMembers: defineRoute({
    method: 'GET',
    path: '/api/organizations/:id/members',
    response: memberListResponseSchema,
  }),
  /**
   * 管理员直接创建员工账户：邮箱 + 初始密码（不发送邀请邮件/验证码）。
   * 返回的 member 带 email/createdAt/displayName，密码永不回显。
   */
  createMember: defineRoute({
    method: 'POST',
    path: '/api/organizations/:id/members',
    request: createOrganizationMemberRequestSchema,
    response: memberCreatedResponseSchema,
  }),
  /** 员工账户详情：邮箱仅对 member.manage 可见。 */
  getMember: defineRoute({
    method: 'GET',
    path: '/api/organizations/:id/members/:userId',
    request: memberParamsSchema,
    response: memberDetailResponseSchema,
  }),
  /** 管理员重置他人密码：只写 Auth，密码永不回显/落审计。 */
  resetMemberPassword: defineRoute({
    method: 'POST',
    path: '/api/organizations/:id/members/:userId/reset-password',
    request: resetMemberPasswordRequestSchema,
    response: memberPasswordResetResponseSchema,
  }),
  /** 软删除员工账户：成员行保留历史（deleted_at），历史业务数据不断链。 */
  deleteMember: defineRoute({
    method: 'DELETE',
    path: '/api/organizations/:id/members/:userId',
    request: memberParamsSchema,
    response: memberDeletedResponseSchema,
  }),
  /** 组织级角色权限矩阵：读优先租户覆盖，回退全局默认。 */
  getRolePermissions: defineRoute({
    method: 'GET',
    path: '/api/organizations/:id/role-permissions',
    response: rolePermissionsResponseSchema,
  }),
  updateRolePermissions: defineRoute({
    method: 'PATCH',
    path: '/api/organizations/:id/role-permissions',
    request: updateRolePermissionsRequestSchema,
    response: rolePermissionsResponseSchema,
  }),
  inviteMember: defineRoute({
    method: 'POST',
    path: '/api/organizations/:id/invitations',
    request: createOrganizationInvitationRequestSchema,
    response: invitationResponseSchema,
  }),
  updateMember: defineRoute({
    method: 'PATCH',
    path: '/api/organizations/:id/members/:userId',
    request: updateOrganizationMemberRequestSchema,
    response: memberUpdateResponseSchema,
  }),
  acceptInvitation: defineRoute({
    method: 'POST',
    path: '/api/invitations/:invitationId/accept',
    response: acceptInvitationResponseSchema,
  }),
  /**
   * 邀请历史。没有这个端点时邀请建完就等于消失：管理员看不到自己在等谁接受，
   * 被邀请人说没收到邮件也无从核对。
   */
  listInvitations: defineRoute({
    method: 'GET',
    path: '/api/organizations/:id/invitations',
    response: organizationInvitationListResponseSchema,
  }),
  /** 撤销邀请：只对 pending 有效，已接受的在数据库层就会被拒（23514）。 */
  revokeInvitation: defineRoute({
    method: 'DELETE',
    path: '/api/organizations/:id/invitations/:invitationId',
    request: invitationParamsSchema,
    response: revokeInvitationResponseSchema,
  }),
  /**
   * 重发邀请。账号不存在就现建一个并回一次性密码；已存在则回一条可转发的登录链接。
   * 两种情况都不依赖 SMTP，也就不再受「生产没配邮件」影响。
   */
  resendInvitation: defineRoute({
    method: 'POST',
    path: '/api/organizations/:id/invitations/:invitationId/resend',
    request: invitationParamsSchema,
    response: invitationResponseSchema,
  }),
  /** 当前用户资料 + 服务有效期（有效期来自运营侧订阅，见 profile 契约注释）。 */
  getProfile: defineRoute({
    method: 'GET',
    path: '/api/profile',
    response: profileResponseSchema,
  }),
  updateProfile: defineRoute({
    method: 'PATCH',
    path: '/api/profile',
    request: updateMyProfileRequestSchema,
    response: updateMyProfileResponseSchema,
  }),
  listCustomers: defineRoute({
    method: 'GET',
    path: '/api/customers',
    request: customerListQuerySchema,
    response: customerListResponseSchema,
  }),
  createCustomer: defineRoute({
    method: 'POST',
    path: '/api/customers',
    request: createCustomerRequestSchema,
    response: createCustomerResponseSchema,
  }),
  /**
   * 客户导出。与列表同一套筛选条件，但不回分页字段：
   * 导出要的是「当前筛选下的全部」，分页参数在导出里没有意义（orders 的导出同理）。
   *
   * 静态段必须排在 `/api/customers/:customerId` 之前，否则 `export` 会被当成客户 ID。
   */
  exportCustomers: defineRoute({
    method: 'GET',
    path: '/api/customers/export',
    request: customerExportQuerySchema,
    response: customerExportResponseSchema,
  }),
  /**
   * 回收站列表。独立路径而不是给 `listCustomers` 加 `includeDeleted`：
   * 「能读已删除」绑定的是 `customer.restore`，与列表的 `customer.read` 是两种权限，
   * 塞进同一个端点就得在服务端按权限分流同一个查询。
   *
   * 注册顺序也有讲究：必须排在 `/api/customers/:customerId` 之前，
   * 否则 `recycle-bin` 会被当成客户 ID。
   */
  listDeletedCustomers: defineRoute({
    method: 'GET',
    path: '/api/customers/recycle-bin',
    request: customerRecycleBinQuerySchema,
    response: customerRecycleBinResponseSchema,
  }),
  /**
   * 回收站彻底删除。集合上的动作 + POST：一次请求处理用户勾选的一批客户，
   * 与 `batchTagCustomers` 同形。同样是静态段，必须排在 `/api/customers/:customerId` 之前。
   */
  purgeCustomers: defineRoute({
    method: 'POST',
    path: '/api/customers/purge',
    request: customerPurgeRequestSchema,
    response: customerPurgeResponseSchema,
  }),
  getCustomer: defineRoute({
    method: 'GET',
    path: '/api/customers/:customerId',
    request: customerParamsSchema,
    response: customerResponseSchema,
  }),
  updateCustomer: defineRoute({
    method: 'PATCH',
    path: '/api/customers/:customerId',
    request: updateCustomerRequestSchema,
    response: customerResponseSchema,
  }),
  deleteCustomer: defineRoute({
    method: 'DELETE',
    path: '/api/customers/:customerId',
    request: customerParamsSchema,
    response: customerDeletedResponseSchema,
  }),
  /**
   * 回收站恢复。与删除对称，用 POST + 子路径表达「对既有资源施加一个动作」，
   * 而不是把已删除资源当成可 PATCH 的对象 —— 后者会让「改已删数据」也走同一条路。
   */
  restoreCustomer: defineRoute({
    method: 'POST',
    path: '/api/customers/:customerId/restore',
    request: customerParamsSchema,
    response: customerRestoredResponseSchema,
  }),
  listCustomerTags: defineRoute({
    method: 'GET',
    path: '/api/customer-tags',
    response: customerTagListResponseSchema,
  }),
  createCustomerTag: defineRoute({
    method: 'POST',
    path: '/api/customer-tags',
    request: createCustomerTagRequestSchema,
    response: customerTagResponseSchema,
  }),
  updateCustomerTag: defineRoute({
    method: 'PATCH',
    path: '/api/customer-tags/:tagId',
    request: updateCustomerTagRequestSchema,
    response: customerTagResponseSchema,
  }),
  deleteCustomerTag: defineRoute({
    method: 'DELETE',
    path: '/api/customer-tags/:tagId',
    request: customerTagParamsSchema,
    response: customerTagDeletedResponseSchema,
  }),
  /**
   * 批量打标。用子路径而不是 `PATCH /api/customers/:customerId` 循环调用：
   * 循环会在第 N 个失败时留下「前 N-1 个已改」的中间态，用户重试又会重复打标。
   */
  batchTagCustomers: defineRoute({
    method: 'POST',
    path: '/api/customers/batch-tags',
    request: batchCustomerTagsRequestSchema,
    response: batchCustomerTagsResponseSchema,
  }),
  listCustomerSources: defineRoute({
    method: 'GET',
    path: '/api/customer-sources',
    // 管理页要 `includeInactive=1` 才看得到停用项，否则停用即失踪。
    request: customerSourceListQuerySchema,
    response: customerSourceListResponseSchema,
  }),
  createCustomerSource: defineRoute({
    method: 'POST',
    path: '/api/customer-sources',
    request: createCustomerSourceRequestSchema,
    response: customerSourceResponseSchema,
  }),
  updateCustomerSource: defineRoute({
    method: 'PATCH',
    path: '/api/customer-sources/:sourceId',
    request: updateCustomerSourceRequestSchema,
    response: customerSourceResponseSchema,
  }),
  deleteCustomerSource: defineRoute({
    method: 'DELETE',
    path: '/api/customer-sources/:sourceId',
    request: customerSourceParamsSchema,
    response: customerSourceDeletedResponseSchema,
  }),
  listGroupTours: defineRoute({
    method: 'GET',
    path: '/api/group-tours',
    response: groupTourListResponseSchema,
  }),
  upsertGroupTourProduct: defineRoute({
    method: 'POST',
    path: '/api/group-tours/products',
    request: upsertGroupTourProductRequestSchema,
    response: groupTourListResponseSchema,
  }),
  upsertGroupTourDeparture: defineRoute({
    method: 'POST',
    path: '/api/group-tours/departures',
    request: upsertGroupTourDepartureRequestSchema,
    response: groupTourListResponseSchema,
  }),
  createGroupTourBooking: defineRoute({
    method: 'POST',
    path: '/api/group-tours/bookings',
    request: createGroupTourBookingRequestSchema,
    response: groupTourListResponseSchema,
  }),
  /**
   * 报名名单（某个团期下的报名记录）。
   *
   * 路径挂在团期下而不是 `/api/group-tours/bookings`：名单是团期的子资源，
   * 「所有团期的报名」不是任何页面的需求，放成顶层列表会让租户级全表扫描变成默认可调用。
   */
  listLocalTourRegistrations: defineRoute({
    method: 'GET',
    path: '/api/local-tours/:tourId/registrations',
    request: listLocalTourRegistrationsQuerySchema,
    response: listLocalTourRegistrationsResponseSchema,
  }),
  /** 报名状态流转（待确认/已确认/已取消）。名单的「状态」列靠它才是真数据。 */
  updateLocalTourRegistrationStatus: defineRoute({
    method: 'PATCH',
    path: '/api/local-tours/:tourId/registrations/:registrationId',
    request: updateLocalTourRegistrationStatusRequestSchema,
    response: updateLocalTourRegistrationStatusResponseSchema,
  }),
  listOrders: defineRoute({
    method: 'GET',
    path: '/api/orders',
    request: orderListQuerySchema,
    response: orderListResponseSchema,
  }),
  /**
   * 订单日历（复刻目标站 `GET /orders/calendar-data`，§7 第 17 条）。
   *
   * 路径同样不能带参数：`/api/orders/calendar` 一旦挂在 `/api/orders/:orderId` 之后，
   * Hono 会把它当成 orderId = "calendar" 的详情请求。契约表里排在 getOrder 之前，
   * 后端挂载顺序也必须一致。
   *
   * 返回按日期升序的天数组而不是「日期 → {dep, ret}」的 map：JSON 键顺序不是语义、
   * 空日期表达不出来，前端还得再转一次。
   */
  getOrderCalendar: defineRoute({
    method: 'GET',
    path: '/api/orders/calendar',
    request: orderCalendarQuerySchema,
    response: orderCalendarResponseSchema,
  }),
  createOrder: defineRoute({
    method: 'POST',
    path: '/api/orders',
    request: createOrderRequestSchema,
    response: orderResponseSchema,
  }),
  /**
   * 回收站列表。
   *
   * 路径里没有 `/:orderId`，但注册顺序仍然是硬约束：Hono 的匹配是有序的，
   * `/api/orders/:orderId` 一旦先挂上，`/api/orders/recycle-bin` 就会被当成
   * orderId = "recycle-bin" 命中详情接口。契约表里把它放在 getOrder 之前，
   * 后端挂载时也必须照这个顺序。
   */
  listDeletedOrders: defineRoute({
    method: 'GET',
    path: '/api/orders/recycle-bin',
    request: orderRecycleBinQuerySchema,
    response: orderRecycleBinResponseSchema,
  }),
  /**
   * 导出（§7 第 18 条）。
   *
   * 返回结构化行而不是 CSV 文本：`respond()` 只做 zod 出站校验，吐 text/csv 就绕过
   * 了这道门。CSV 在前端拼（`order-export.ts`），列顺序、BOM、文件名都归前端管。
   */
  exportOrders: defineRoute({
    method: 'GET',
    path: '/api/orders/export',
    request: orderExportQuerySchema,
    response: orderExportResponseSchema,
  }),
  /**
   * 批量对账：只改标记，不动状态（§7 第 10 条）。
   *
   * 用 POST 而不是 PATCH `/:orderId`：一次的目标是 N 张单，语义是「把这批单
   * 标记成已对账」这个动作，不是逐字段编辑。
   */
  reconcileOrders: defineRoute({
    method: 'POST',
    path: '/api/orders/reconcile',
    request: orderReconcileRequestSchema,
    response: orderReconcileResponseSchema,
  }),
  /**
   * 批量锁团（目标站订单列表的「批量锁团」按钮）。
   *
   * 与批量对账分开成两个端点而不是一个「批量改状态」：对账只改标记、锁团改业务状态，
   * 权限也不同（对账 order.write，锁团同单条 transition）。合成一个端点就得在 body 里
   * 再放一个动作字段，审计日志里出现一个语义含糊的动作名。
   */
  batchLockOrders: defineRoute({
    method: 'POST',
    path: '/api/orders/batch-lock',
    request: orderBatchLockRequestSchema,
    response: orderBatchLockResponseSchema,
  }),
  /** 批量删除进回收站（软删除）。body 传 id 列表，DELETE 不要求有请求体语义的端点路径。 */
  deleteOrders: defineRoute({
    method: 'DELETE',
    path: '/api/orders',
    request: orderDeleteRequestSchema,
    response: orderDeletedResponseSchema,
  }),
  /** 从回收站恢复。权限是 order.restore，不是 order.write（与客户侧一致）。 */
  restoreOrder: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/restore',
    request: orderParamsSchema,
    response: orderRestoredResponseSchema,
  }),
  getOrder: defineRoute({
    method: 'GET',
    path: '/api/orders/:orderId',
    request: orderParamsSchema,
    response: orderResponseSchema,
  }),
  updateOrder: defineRoute({
    method: 'PATCH',
    path: '/api/orders/:orderId',
    request: updateOrderRequestSchema,
    response: orderResponseSchema,
  }),
  transitionOrder: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/transition',
    request: transitionOrderRequestSchema,
    response: orderResponseSchema,
  }),
  /**
   * 封团后修改申请（客户确认稿 订单管理 第 101 行）。
   *
   * 销售提交申请、老板审批；批准后放行一次修改（改完即 consumed）。
   * 与 `transitionOrder` 分开：那是状态机迁移（lock/unlock/...），
   * 这是「封团后能不能改」的授权流程——两者不该混在一个动作里。
   */
  createOrderModifyRequest: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/modify-requests',
    request: createOrderModifyRequestSchema,
    response: createOrderModifyRequestResponseSchema,
  }),
  listOrderModifyRequests: defineRoute({
    method: 'GET',
    path: '/api/orders/:orderId/modify-requests',
    request: z.object({}),
    response: orderModifyRequestListResponseSchema,
  }),
  decideOrderModifyRequest: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/modify-requests/:requestId/decide',
    request: decideOrderModifyRequestSchema,
    response: decideOrderModifyRequestResponseSchema,
  }),
  /**
   * AI 辅助下单：只产出建议，不写库（`order-ai.ts` 头注释解释了为什么不照搬目标站
   * 的「解析即建档案」）。
   *
   * 挂 `/api/orders/ai-suggest` 而不是目标站的 `/api/orders/ai-parse`：名字必须
   * 说清它没有副作用，否则下一个人会照旧以为调用它就等于建好了订单。
   */
  suggestOrderDraft: defineRoute({
    method: 'POST',
    path: '/api/orders/ai-suggest',
    request: orderAiSuggestRequestSchema,
    response: orderAiSuggestResponseSchema,
  }),
  /** 读取本租户的模型接入配置（不含密钥，只有末四位提示）。 */
  getOrderAiProvider: defineRoute({
    method: 'GET',
    path: '/api/orders/ai-provider',
    response: orderAiProviderSchema,
  }),
  /** 保存模型接入配置。key 只写不读：缺省 apiKey 表示不改已存的值。 */
  updateOrderAiProvider: defineRoute({
    method: 'PUT',
    path: '/api/orders/ai-provider',
    request: updateOrderAiProviderRequestSchema,
    response: orderAiProviderSchema,
  }),
  /** 用已保存（或本次提交）的配置发一次最小请求，验证 key 与服务连通。 */
  testOrderAiProvider: defineRoute({
    method: 'POST',
    path: '/api/orders/ai-provider/test',
    request: updateOrderAiProviderRequestSchema,
    response: orderAiProviderTestResponseSchema,
  }),
  /** 读取本租户的 AI 解析积分余额与单次消耗（新建订单页提交前拦截用）。 */
  getOrderAiCredits: defineRoute({
    method: 'GET',
    path: '/api/orders/ai-credits',
    response: orderAiCreditBalanceSchema,
  }),
  upsertResourceArrangement: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/arrangements',
    request: upsertResourceArrangementRequestSchema,
    response: orderResponseSchema,
  }),
  assignOrderOwners: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/owners',
    request: assignOrderOwnersRequestSchema,
    response: orderResponseSchema,
  }),
  /**
   * 游客名单（R-TOURIST-01），挂在订单下的子资源。
   *
   * 名单不分页：一个团的游客是有限集合（几十人），而分页会让「在订单详情里
   * 直接看到全团」这件事变成翻页操作。订单的应收/应付明细也是同样处理。
   */
  listTourists: defineRoute({
    method: 'GET',
    path: '/api/orders/:orderId/tourists',
    request: orderTouristParamsSchema,
    response: touristRosterResponseSchema,
  }),
  createTourist: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/tourists',
    request: createTouristRequestSchema,
    response: touristResponseSchema,
  }),
  /**
   * 导入的两步都挂在游客集合下，且都用 POST：预览与提交的请求体完全相同
   * （还是那份 CSV），差别只在服务端「写不写」。把预览做成 GET 会让人以为
   * 它没有副作用是理所当然的，而它其实要读一遍现有名单去做重复检查。
   */
  previewTouristImport: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/tourists/import-preview',
    request: touristImportRequestSchema,
    response: touristImportPreviewResponseSchema,
  }),
  importTourists: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/tourists/import',
    request: touristImportRequestSchema,
    response: touristImportResultSchema,
  }),
  updateTourist: defineRoute({
    method: 'PATCH',
    path: '/api/orders/:orderId/tourists/:touristId',
    request: updateTouristRequestSchema,
    response: touristResponseSchema,
  }),
  deleteTourist: defineRoute({
    method: 'DELETE',
    path: '/api/orders/:orderId/tourists/:touristId',
    request: touristParamsSchema,
    response: touristDeletedResponseSchema,
  }),
  /**
   * 模板下载。路径不在订单下：模板与具体订单无关，挂在订单下会让人以为
   * 「这份模板属于这一团」。
   */
  getTouristImportTemplate: defineRoute({
    method: 'GET',
    path: '/api/tourists/import-template',
    response: touristTemplateResponseSchema,
  }),
  /**
   * 导游（R-GUIDE-01 主数据 / R-GUIDE-02 报账）。
   *
   * 三条固定路径必须排在 `/:guideId` 之前：`/api/guides/schedule`、
   * `/api/guides/expenses/:expenseId/decide` 和 `/api/guides/:guideId` 在同层
   * 段数上会撞车，Hono 按注册顺序匹配，倒过来注册会把 `schedule` 当成 guideId
   * 解析（与 `/api/orders/calendar` 完全同一个坑）。
   */
  getGuideSchedule: defineRoute({
    method: 'GET',
    path: '/api/guides/schedule',
    request: guideScheduleQuerySchema,
    response: guideScheduleResponseSchema,
  }),
  listGuides: defineRoute({
    method: 'GET',
    path: '/api/guides',
    request: guideListQuerySchema,
    response: guideListResponseSchema,
  }),
  createGuide: defineRoute({
    method: 'POST',
    path: '/api/guides',
    request: createGuideRequestSchema,
    response: guideResponseSchema,
  }),
  /** 审批 / 驳回。结论只走这里，PATCH 单据改不了 status。 */
  decideGuideExpense: defineRoute({
    method: 'POST',
    path: '/api/guides/expenses/:expenseId/decide',
    request: guideExpenseDecideRequestSchema,
    response: guideExpenseResponseSchema,
  }),
  listGuideExpenses: defineRoute({
    method: 'GET',
    path: '/api/guides/:guideId/expenses',
    request: guideExpenseListQuerySchema,
    response: guideExpenseListResponseSchema,
  }),
  createGuideExpense: defineRoute({
    method: 'POST',
    path: '/api/guides/:guideId/expenses',
    request: createGuideExpenseRequestSchema,
    response: guideExpenseResponseSchema,
  }),
  updateGuide: defineRoute({
    method: 'PATCH',
    path: '/api/guides/:guideId',
    request: updateGuideRequestSchema,
    response: guideResponseSchema,
  }),
  deleteGuide: defineRoute({
    method: 'DELETE',
    path: '/api/guides/:guideId',
    request: guideParamsSchema,
    response: guideDeletedResponseSchema,
  }),
  listSuppliers: defineRoute({
    method: 'GET',
    path: '/api/suppliers',
    request: supplierListQuerySchema,
    response: supplierListResponseSchema,
  }),
  createSupplier: defineRoute({
    method: 'POST',
    path: '/api/suppliers',
    request: createSupplierRequestSchema,
    response: supplierResponseSchema,
  }),
  updateSupplier: defineRoute({
    method: 'PATCH',
    path: '/api/suppliers/:supplierId',
    request: updateSupplierRequestSchema,
    response: supplierResponseSchema,
  }),
  deleteSupplier: defineRoute({
    method: 'DELETE',
    path: '/api/suppliers/:supplierId',
    request: supplierParamsSchema,
    response: supplierDeletedResponseSchema,
  }),
  /**
   * 供应商回收站。独立路径而不是给 listSuppliers 加 includeDeleted：
   * 「能读已删除」与「能恢复」是同一个能力（supplier.restore），
   * 混进普通列表会让只有读权限的岗位也看到已删行。
   * 注册顺序必须排在 /api/suppliers/:supplierId 之前，否则 recycle-bin 会被当成 ID。
   */
  listSupplierRecycleBin: defineRoute({
    method: 'GET',
    path: '/api/suppliers/recycle-bin',
    request: supplierRecycleBinQuerySchema,
    response: supplierRecycleBinResponseSchema,
  }),
  restoreSupplier: defineRoute({
    method: 'POST',
    path: '/api/suppliers/:supplierId/restore',
    request: supplierParamsSchema,
    response: supplierRestoredResponseSchema,
  }),
  listRoutes: defineRoute({
    method: 'GET',
    path: '/api/routes',
    request: tourRouteListQuerySchema,
    response: tourRouteListResponseSchema,
  }),
  createRoute: defineRoute({
    method: 'POST',
    path: '/api/routes',
    request: createTourRouteRequestSchema,
    response: tourRouteResponseSchema,
  }),
  updateRoute: defineRoute({
    method: 'PATCH',
    path: '/api/routes/:routeId',
    request: updateTourRouteRequestSchema,
    response: tourRouteResponseSchema,
  }),
  deleteRoute: defineRoute({
    method: 'DELETE',
    path: '/api/routes/:routeId',
    request: tourRouteParamsSchema,
    response: tourRouteDeletedResponseSchema,
  }),
  /** 线路回收站，口径同 listSupplierRecycleBin：读已删除绑定 route.restore。 */
  listRouteRecycleBin: defineRoute({
    method: 'GET',
    path: '/api/routes/recycle-bin',
    request: tourRouteRecycleBinQuerySchema,
    response: tourRouteRecycleBinResponseSchema,
  }),
  restoreRoute: defineRoute({
    method: 'POST',
    path: '/api/routes/:routeId/restore',
    request: tourRouteParamsSchema,
    response: tourRouteRestoredResponseSchema,
  }),
  /** 线路模板行程（M1）：读 route.read / 写 route.write；整份覆盖 + expectedVersion 乐观锁。 */
  getRouteItinerary: defineRoute({
    method: 'GET',
    path: '/api/routes/:routeId/itinerary',
    request: routeItineraryParamsSchema,
    response: routeItineraryResponseSchema,
  }),
  replaceRouteItinerary: defineRoute({
    method: 'PUT',
    path: '/api/routes/:routeId/itinerary',
    request: replaceRouteItineraryRequestSchema,
    response: routeItineraryResponseSchema,
  }),
  getRouteCover: defineRoute({
    method: 'GET',
    path: '/api/routes/:routeId/cover',
    request: routeCoverParamsSchema,
    response: routeCoverResponseSchema,
  }),
  setRouteCover: defineRoute({
    method: 'PUT',
    path: '/api/routes/:routeId/cover',
    request: setRouteCoverRequestSchema,
    response: routeCoverResponseSchema,
  }),
  /** 对外分享链接（M5）：鉴权内创建/列表/撤销；公开读取见 getPublicShared / getPublicSharedImage。 */
  listShareLinks: defineRoute({
    method: 'GET',
    path: '/api/share-links',
    request: listShareLinksQuerySchema,
    response: listShareLinksResponseSchema,
  }),
  createShareLink: defineRoute({
    method: 'POST',
    path: '/api/share-links',
    request: createShareLinkRequestSchema,
    response: createShareLinkResponseSchema,
  }),
  revokeShareLink: defineRoute({
    method: 'DELETE',
    path: '/api/share-links/:linkId',
    request: shareLinkParamsSchema,
    response: revokeShareLinkResponseSchema,
  }),
  getPublicShared: defineRoute({
    method: 'GET',
    path: '/api/public/shared/:token',
    request: publicSharedParamsSchema,
    response: publicSharedPayloadSchema,
  }),
  getPublicSharedImage: defineRoute({
    method: 'GET',
    path: '/api/public/shared/:token/images/:attachmentId',
    request: publicSharedImageParamsSchema,
    // 302 到短时签名 URL，不经 respond()；契约只为路由清单与入参校验而登记。
    response: z.unknown(),
  }),
  /**
   * 地区主数据（R-REGION-01）。四条端点合起来就是 /regions 页的整棵树：
   * 列表给扁平行（前端拼树，理由见 ./regions.ts 的注释），增删改各一条。
   *
   * 列表写在增删改之前只是可读性——它们的路径不同（`/api/regions` vs
   * `/api/regions/:regionId`），不像 `/api/routes/recycle-bin` 那样存在被 `:routeId`
   * 吃掉的顺序依赖，所以注册顺序不承载正确性。
   */
  listRegions: defineRoute({
    method: 'GET',
    path: '/api/regions',
    request: regionListQuerySchema,
    response: regionListResponseSchema,
  }),
  createRegion: defineRoute({
    method: 'POST',
    path: '/api/regions',
    request: createRegionRequestSchema,
    response: regionResponseSchema,
  }),
  updateRegion: defineRoute({
    method: 'PATCH',
    path: '/api/regions/:regionId',
    request: updateRegionRequestSchema,
    response: regionResponseSchema,
  }),
  deleteRegion: defineRoute({
    method: 'DELETE',
    path: '/api/regions/:regionId',
    request: regionParamsSchema,
    response: regionDeletedResponseSchema,
  }),
  /**
   * 产品类别主数据。团号规则（§三 表 4）的「类别代码」就存在这里。
   *
   * 静态段 `/api/product-categories` 与 `/:categoryId` 分开注册；列表与新建同在
   * 集合上，改与删在单条上。与 regions 同构。
   */
  listProductCategories: defineRoute({
    method: 'GET',
    path: '/api/product-categories',
    request: productCategoryListQuerySchema,
    response: productCategoryListResponseSchema,
  }),
  createProductCategory: defineRoute({
    method: 'POST',
    path: '/api/product-categories',
    request: createProductCategoryRequestSchema,
    response: productCategoryResponseSchema,
  }),
  updateProductCategory: defineRoute({
    method: 'PATCH',
    path: '/api/product-categories/:categoryId',
    request: updateProductCategoryRequestSchema,
    response: productCategoryResponseSchema,
  }),
  /** 删除走软删（is_active=false）？不——这里删的是「还没被用过」的类别。
   *  已停用的类别用 PATCH isActive=false；DELETE 给误建的、无引用的类别。 */
  deleteProductCategory: defineRoute({
    method: 'DELETE',
    path: '/api/product-categories/:categoryId',
    request: productCategoryParamsSchema,
    response: productCategoryDeletedResponseSchema,
  }),
  /**
   * 批量结算（R-SETTLE-01）。
   *
   * 待结算候选单独成一个端点，而不是让前端翻 `/api/payables` 自己算「还能结多少」：
   * 该数字依赖已确认批次的累计金额，前端拼两棵树迟早算错，而这个数字算错
   * 就是重复结算。
   */
  listSettlements: defineRoute({
    method: 'GET',
    path: '/api/settlements',
    request: settlementListQuerySchema,
    response: settlementListResponseSchema,
  }),
  listSettlementCandidates: defineRoute({
    method: 'GET',
    path: '/api/settlement-candidates',
    request: settlementCandidateListQuerySchema,
    response: settlementCandidateListResponseSchema,
  }),
  getSettlement: defineRoute({
    method: 'GET',
    path: '/api/settlements/:batchId',
    response: settlementBatchDetailResponseSchema,
  }),
  createSettlement: defineRoute({
    method: 'POST',
    path: '/api/settlements',
    request: createSettlementRequestSchema,
    // 返回完整明细：新建后紧接着就是「二次确认」，让前端再打一次详情接口只是多一次往返。
    response: settlementBatchDetailResponseSchema,
  }),
  confirmSettlement: defineRoute({
    method: 'POST',
    path: '/api/settlements/:batchId/confirm',
    response: settlementTransitionResponseSchema,
  }),
  cancelSettlement: defineRoute({
    method: 'POST',
    path: '/api/settlements/:batchId/cancel',
    request: cancelSettlementRequestSchema,
    response: settlementTransitionResponseSchema,
  }),
  getOrderFinance: defineRoute({
    method: 'GET',
    path: '/api/orders/:orderId/finance',
    request: orderParamsSchema,
    response: orderFinanceResponseSchema,
  }),
  listReceivables: defineRoute({
    method: 'GET',
    path: '/api/receivables',
    request: financeListQuerySchema,
    response: receivableListResponseSchema,
  }),
  listPayables: defineRoute({
    method: 'GET',
    path: '/api/payables',
    request: payableListQuerySchema,
    response: payableListResponseSchema,
  }),
  listFinanceApplications: defineRoute({
    method: 'GET',
    path: '/api/finance-applications',
    request: financeApplicationListQuerySchema,
    response: financeApplicationListResponseSchema,
  }),
  createFinanceApplication: defineRoute({
    method: 'POST',
    path: '/api/finance-applications',
    request: createFinanceApplicationRequestSchema,
    response: financeApplicationResponseSchema,
  }),
  /**
   * 客户退款：在一条已确认的收款下再开一笔 kind = 'refund' 的申请，走同一条审批流
   * 与同一张表（多一个 refund_of 指回原收款）。金额上限由库函数在锁住原收款后判断，
   * 所以这里不提供"能退多少"的查询端点——列表里已有原收款的金额与它自己的退款记录。
   */
  createFinanceRefund: defineRoute({
    method: 'POST',
    path: '/api/finance-applications/refund',
    request: createFinanceRefundRequestSchema,
    response: financeApplicationResponseSchema,
  }),
  getFinanceApplication: defineRoute({
    method: 'GET',
    path: '/api/finance-applications/:applicationId',
    request: financeApplicationParamsSchema,
    response: financeApplicationDetailResponseSchema,
  }),
  /** 通过或驳回。终审通过才把金额从在途挪进已收/已付。 */
  decideFinanceApplication: defineRoute({
    method: 'PATCH',
    path: '/api/finance-applications/:applicationId',
    request: decideFinanceApplicationRequestSchema,
    response: financeApplicationResponseSchema,
  }),
  /** 批量删除 / 恢复 / 彻底删除（目标站的「批量删除 + 回收站」）。 */
  batchFinanceApplications: defineRoute({
    method: 'POST',
    path: '/api/finance-applications/batch',
    request: financeApplicationBatchRequestSchema,
    response: financeApplicationBatchResponseSchema,
  }),
  withdrawFinanceApplication: defineRoute({
    method: 'POST',
    path: '/api/finance-applications/:applicationId/withdraw',
    request: financeApplicationReasonRequestSchema,
    response: financeApplicationResponseSchema,
  }),
  /** 重新提交：被驳回的申请改完款项资料再送审，额度重新挂回在途。 */
  resubmitFinanceApplication: defineRoute({
    method: 'POST',
    path: '/api/finance-applications/:applicationId/resubmit',
    request: resubmitFinanceApplicationRequestSchema,
    response: financeApplicationResponseSchema,
  }),
  /** 撤销终审：把已确认金额退回在途，申请回到待审。 */
  undoFinanceApplication: defineRoute({
    method: 'POST',
    path: '/api/finance-applications/:applicationId/undo',
    request: financeApplicationReasonRequestSchema,
    response: financeApplicationResponseSchema,
  }),

  /** 订单详细行程：逐日文字整单覆盖；图片走 /api/attachments。 */
  listOrderItinerary: defineRoute({
    method: 'GET',
    path: '/api/orders/:orderId/itinerary',
    response: listOrderItineraryResponseSchema,
  }),
  replaceOrderItinerary: defineRoute({
    method: 'PUT',
    path: '/api/orders/:orderId/itinerary',
    request: replaceOrderItineraryRequestSchema,
    response: replaceOrderItineraryResponseSchema,
  }),
  /** 订单行程：从线路模板导入（M3）；覆盖写入并按完成态走审批消费。 */
  importOrderItineraryFromRoute: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/itinerary/from-route',
    request: orderItineraryFromRouteRequestSchema,
    response: orderItineraryFromRouteResponseSchema,
  }),
  /** 订单行程：从线路模板重置（M3）；与 from-route 同口径，审计来源记为 reset。 */
  resetOrderItineraryFromRoute: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/itinerary/reset-from-route',
    request: orderItineraryFromRouteRequestSchema,
    response: orderItineraryFromRouteResponseSchema,
  }),
  /** 订单行程另存为新线路模板（M3）；需 order.write + route.write。 */
  saveOrderItineraryAsRoute: defineRoute({
    method: 'POST',
    path: '/api/orders/:orderId/itinerary/save-as-route',
    request: saveOrderItineraryAsRouteRequestSchema,
    response: saveOrderItineraryAsRouteResponseSchema,
  }),
  /** 订单行程与当前线路模板的差异（M3）；只读。 */
  getOrderItineraryDiff: defineRoute({
    method: 'GET',
    path: '/api/orders/:orderId/itinerary/diff',
    response: orderItineraryDiffResponseSchema,
  }),

  /** 租户附件：建 pending → 签名直传 → complete；路径前缀独立，避免与业务单据抢占子资源。 */
  listTenantAttachments: defineRoute({
    method: 'GET',
    path: '/api/attachments',
    request: listTenantAttachmentsQuerySchema,
    response: listTenantAttachmentsResponseSchema,
  }),
  createTenantAttachment: defineRoute({
    method: 'POST',
    path: '/api/attachments',
    request: createTenantAttachmentRequestSchema,
    response: createTenantAttachmentResponseSchema,
  }),
  completeTenantAttachment: defineRoute({
    method: 'POST',
    path: '/api/attachments/:attachmentId/complete',
    request: completeTenantAttachmentRequestSchema,
    response: completeTenantAttachmentResponseSchema,
  }),
  accessTenantAttachment: defineRoute({
    method: 'GET',
    path: '/api/attachments/:attachmentId/access',
    response: accessTenantAttachmentResponseSchema,
  }),
  deleteTenantAttachment: defineRoute({
    method: 'DELETE',
    path: '/api/attachments/:attachmentId',
    request: deleteTenantAttachmentRequestSchema,
    response: deleteTenantAttachmentResponseSchema,
  }),
  /** 配图排序（M4）：完整有序 id 列表 → sort_order。 */
  reorderTenantAttachments: defineRoute({
    method: 'PUT',
    path: '/api/attachments/reorder',
    request: reorderTenantAttachmentsRequestSchema,
    response: reorderTenantAttachmentsResponseSchema,
  }),
} as const;

/**
 * 运营后台（`/api/v1/ops/*`）的端点清单。
 *
 * 与 `ROUTES` 分开是刻意的：两张表有不同的路径前缀、不同的鉴权体系（运营成员
 * 而不是租户成员）、不同的错误码词表。合成一张表会让「这条路由属于谁」变成
 * 需要读路径字符串才能回答的问题，而 `respond()` 的 key 恰恰是最容易抄错的东西。
 *
 * T-01 起逐个登记。第一条是 `GET /api/v1/ops/meta`——它是前端判断「对端是不是
 * 它以为的那个后端」的唯一入口，所以排在所有业务端点之前。
 */
export const OPS_ROUTES = {
  /**
   * 三个 `POST /auth/*` 是唯一不要求 `Authorization` 的运营端点（契约 §5.1）。
   * 它们排在清单最前面，是因为读契约的人先看到例外再看到规则，比反过来更容易
   * 记住「其余全部要令牌」。
   */
  postOpsLogin: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/auth/login',
    request: opsLoginRequestSchema,
    response: opsTokenResponseSchema,
  }),
  postOpsRefresh: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/auth/refresh',
    response: opsTokenResponseSchema,
  }),
  postOpsLogout: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/auth/logout',
    response: opsLogoutResponseSchema,
  }),
  getOpsMeta: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/meta',
    response: opsMetaResponseSchema,
  }),
  getOpsSession: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/session',
    response: opsSessionResponseSchema,
  }),
  listOpsPermissions: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/permissions',
    response: opsPermissionListResponseSchema,
  }),
  /**
   * 账号与角色写侧（契约 §5.1）。
   *
   * `POST /operators/invitations` 排在 `PATCH /operators/:operatorId` 之前是刻意的：
   * Hono 按注册顺序匹配，虽然两者方法不同不会真的撞车，但阅读顺序应当是
   * 「先看到集合上的动作，再看到单条上的动作」——反过来读会以为 invitations
   * 是某个 operatorId 的子资源。
   */
  listOpsOperators: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/operators',
    request: opsOperatorListQuerySchema,
    response: opsOperatorListResponseSchema,
  }),
  inviteOpsOperator: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/operators/invitations',
    request: opsOperatorInvitationRequestSchema,
    response: opsOperatorInvitationResponseSchema,
  }),
  updateOpsOperator: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/operators/:operatorId',
    request: opsOperatorUpdateRequestSchema,
    response: opsOperatorUpdateResponseSchema,
  }),
  listOpsRoles: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/roles',
    response: opsRoleListResponseSchema,
  }),
  createOpsRole: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/roles',
    request: opsRoleCreateRequestSchema,
    response: opsRoleCreateResponseSchema,
  }),
  updateOpsRole: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/roles/:roleId',
    request: opsRoleUpdateRequestSchema,
    response: opsRoleUpdateResponseSchema,
  }),
  listOpsAuditEvents: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/audit-events',
    request: opsAuditEventListQuerySchema,
    response: opsAuditEventListResponseSchema,
  }),
  /**
   * 客户与联系人（契约 §5.2，十一个端点）。
   *
   * 顺序照契约表：集合 → 集合上的动作（查重）→ 单条 → 单条上的子资源。
   * `duplicate-check` 排在 `:customerId` 之前不只是阅读顺序——它是 `/customers`
   * 下的静态段，写在 `:customerId` 后面会让「查重」这条路径先被参数路由吃掉
   * （Hono 按注册顺序匹配，静态段的优先级是它自己算的，但把静态段写在前是不需要
   * 依赖那个规则的写法）。
   */
  listOpsCustomers: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/customers',
    request: opsCustomerListQuerySchema,
    response: opsCustomerListResponseSchema,
  }),
  createOpsCustomer: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/customers',
    request: opsCustomerCreateRequestSchema,
    response: opsCustomerCreateResponseSchema,
  }),
  checkOpsCustomerDuplicates: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/customers/duplicate-check',
    request: opsCustomerDuplicateCheckRequestSchema,
    response: opsCustomerDuplicateCheckResponseSchema,
  }),
  getOpsCustomer: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/customers/:customerId',
    response: opsCustomerDetailResponseSchema,
  }),
  updateOpsCustomer: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/customers/:customerId',
    request: opsCustomerUpdateRequestSchema,
    response: opsCustomerUpdateResponseSchema,
  }),
  transitionOpsCustomer: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/customers/:customerId/transition',
    request: opsCustomerTransitionRequestSchema,
    response: opsCustomerTransitionResponseSchema,
  }),
  getOpsCustomerOverview: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/customers/:customerId/overview',
    response: opsCustomerOverviewResponseSchema,
  }),
  listOpsCustomerContacts: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/customers/:customerId/contacts',
    response: opsCustomerContactListResponseSchema,
  }),
  createOpsCustomerContact: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/customers/:customerId/contacts',
    request: opsCustomerContactCreateRequestSchema,
    response: opsCustomerContactResponseSchema,
  }),
  updateOpsCustomerContact: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/customers/:customerId/contacts/:contactId',
    request: opsCustomerContactUpdateRequestSchema,
    response: opsCustomerContactResponseSchema,
  }),
  deleteOpsCustomerContact: defineRoute({
    method: 'DELETE',
    path: '/api/v1/ops/customers/:customerId/contacts/:contactId',
    response: opsCustomerContactDeleteResponseSchema,
  }),
  /**
   * 产品目录（契约 §3.2 / §5.3，十三个端点）。
   *
   * 顺序照契约表：产品 → 套餐 → 套餐的子资源（价格版本、迁移）→ 功能键。
   * 三个列表**不带分页参数**：本轮 RPC 签名里没有 `p_page`/`p_page_size`，
   * 在这里加 `page`/`pageSize` 会得到「前端传了、后端忽略」的分页器——
   * 显示「共 1 页」而实际有 40 条，比没有分页更糟。
   */
  listOpsProducts: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/products',
    request: opsProductListQuerySchema,
    response: opsProductListResponseSchema,
  }),
  createOpsProduct: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/products',
    request: opsProductCreateRequestSchema,
    response: opsProductResponseSchema,
  }),
  updateOpsProduct: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/products/:productId',
    request: opsProductUpdateRequestSchema,
    response: opsProductResponseSchema,
  }),
  listOpsPackages: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/packages',
    request: opsPackageListQuerySchema,
    response: opsPackageListResponseSchema,
  }),
  createOpsPackage: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/packages',
    request: opsPackageCreateRequestSchema,
    response: opsPackageCreateResponseSchema,
  }),
  getOpsPackage: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/packages/:packageId',
    response: opsPackageDetailResponseSchema,
  }),
  updateOpsPackage: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/packages/:packageId',
    request: opsPackageUpdateRequestSchema,
    response: opsPackageUpdateResponseSchema,
  }),
  listOpsPackagePriceVersions: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/packages/:packageId/price-versions',
    response: opsPriceVersionListResponseSchema,
  }),
  createOpsPackagePriceVersion: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/packages/:packageId/price-versions',
    request: opsPackagePriceVersionCreateRequestSchema,
    response: opsPackagePriceVersionCreateResponseSchema,
  }),
  transitionOpsPackage: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/packages/:packageId/transition',
    request: opsPackageTransitionRequestSchema,
    response: opsPackageTransitionResponseSchema,
  }),
  listOpsFeatures: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/features',
    request: opsFeatureListQuerySchema,
    response: opsFeatureListResponseSchema,
  }),
  createOpsFeature: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/features',
    request: opsFeatureCreateRequestSchema,
    response: opsFeatureResponseSchema,
  }),
  /** `featureKey` 是路径参数而不是 body 字段：它是业务主键，改它等于换一个功能键。 */
  updateOpsFeature: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/features/:featureKey',
    request: opsFeatureUpdateRequestSchema,
    response: opsFeatureResponseSchema,
  }),
  /**
   * 合同（契约 §3.3 / §5.4，**十四个**端点）。
   *
   * 顺序照契约表：集合 → 单条 → 单条上的动作与子资源，最后才是挂在
   * `/contract-attachments/` 下的两条。最后两条的前缀**不是** `/contracts/{id}/`
   * ——写错就是 404，而类型系统对路径字符串里的段名没有任何约束，只有
   * `route-parity.test.ts` 能发现「清单里写了、路由没挂」，发现不了「挂到了错的
   * 前缀上但恰好能匹配」。所以这两条单独成组、带注释，方便下一轮核对。
   *
   * 列表带 `page`/`pageSize`（RPC 签名有 `p_page`/`p_page_size`），但**没有**
   * `sort`/`order`：签名里没有这两个参数，在契约里加上它们会得到一个「传了但被
   * 忽略」的排序器。
   */
  listOpsContracts: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/contracts',
    request: opsContractListQuerySchema,
    response: opsContractListResponseSchema,
  }),
  createOpsContract: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contracts',
    request: opsContractCreateRequestSchema,
    response: opsContractCreateResponseSchema,
  }),
  getOpsContract: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/contracts/:contractId',
    response: opsContractDetailResponseSchema,
  }),
  updateOpsContract: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/contracts/:contractId',
    request: opsContractUpdateRequestSchema,
    response: opsContractUpdateResponseSchema,
  }),
  transitionOpsContract: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contracts/:contractId/transition',
    request: opsContractTransitionRequestSchema,
    response: opsContractTransitionResponseSchema,
  }),
  listOpsContractVersions: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/contracts/:contractId/versions',
    response: opsContractVersionListResponseSchema,
  }),
  createOpsContractAmendment: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contracts/:contractId/amendments',
    request: opsContractAmendmentCreateRequestSchema,
    response: opsContractAmendmentCreateResponseSchema,
  }),
  transitionOpsContractAmendment: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contracts/:contractId/amendments/:amendmentId/transition',
    request: opsContractAmendmentTransitionRequestSchema,
    response: opsContractAmendmentTransitionResponseSchema,
  }),
  createOpsContractRenewal: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contracts/:contractId/renewals',
    request: opsContractRenewalRequestSchema,
    response: opsContractRenewalResponseSchema,
  }),
  getOpsContractEntitlementPreview: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/contracts/:contractId/entitlement-preview',
    response: opsContractEntitlementPreviewResponseSchema,
  }),
  listOpsContractAttachments: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/contracts/:contractId/attachments',
    response: opsContractAttachmentListResponseSchema,
  }),
  createOpsContractAttachment: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contracts/:contractId/attachments',
    request: opsContractAttachmentCreateRequestSchema,
    response: opsContractAttachmentCreateResponseSchema,
  }),
  /** 附件前缀独立：`/contract-attachments/{id}/...`，不属于任何一份合同路径。 */
  completeOpsContractAttachment: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/contract-attachments/:attachmentId/complete',
    request: opsContractAttachmentCompleteRequestSchema,
    response: opsContractAttachmentCompleteResponseSchema,
  }),
  accessOpsContractAttachment: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/contract-attachments/:attachmentId/access',
    response: opsContractAttachmentAccessResponseSchema,
  }),

  // ── billing 域：应收计划与展期（契约 §5.5 前四条）─────────────────────────
  //
  // 四条路径两种前缀：前三条挂在 `/receivables`，展期是
  // `/receivables/{id}/extensions`。第 4 条不是 `/receivables/{id}/extend`——
  // 契约把它写成「追加一条展期记录」，路径也就照资源命名，而不是照动作命名。
  listOpsReceivables: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/receivables',
    request: opsReceivableListQuerySchema,
    response: opsReceivableListResponseSchema,
  }),
  createOpsReceivablePlan: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receivables',
    request: opsReceivablePlanCreateRequestSchema,
    response: opsReceivablePlanCreateResponseSchema,
  }),
  getOpsReceivable: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/receivables/:receivableId',
    response: opsReceivableDetailResponseSchema,
  }),
  createOpsReceivableExtension: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receivables/:receivableId/extensions',
    request: opsReceivableExtensionCreateRequestSchema,
    response: opsReceivableExtensionCreateResponseSchema,
  }),
  listOpsTickets: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tickets',
    request: opsTicketListQuerySchema,
    response: opsTicketListResponseSchema,
  }),
  /**
   * 静态路径必须排在 `/tickets/:ticketId` 之前。
   *
   * 契约 §5.6 的脚注专门点了这一条：Hono 按注册顺序匹配，若 `:ticketId` 先注册，
   * `assignable-operators` 会被当成一个 ticketId，而它不是 uuid——用户看到的是
   * 「工单不存在」，不是「路由写错了」。
   *
   * 冗余保留：工单详情（`getOpsTicket`）已内联 `assignableOperators`，运营后台
   * 指派弹窗读的是详情内联字段，不再单独调用本端点。本端点保留给需要独立搜索
   * 候选人的场景（`keyword` 过滤），不随详情字段一起删除。
   */
  listOpsTicketAssignableOperators: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tickets/assignable-operators',
    response: opsTicketAssignableOperatorsResponseSchema,
  }),
  createOpsTicket: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tickets',
    request: opsTicketCreateRequestSchema,
    response: opsTicketResponseSchema,
  }),
  getOpsTicket: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tickets/:ticketId',
    response: opsTicketDetailResponseSchema,
  }),
  updateOpsTicket: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/tickets/:ticketId',
    request: opsTicketUpdateRequestSchema,
    response: opsTicketResponseSchema,
  }),
  assignOpsTicket: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tickets/:ticketId/assign',
    request: opsTicketAssignRequestSchema,
    response: opsTicketWriteResponseSchema,
  }),
  transitionOpsTicket: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tickets/:ticketId/transition',
    request: opsTicketTransitionRequestSchema,
    response: opsTicketWriteResponseSchema,
  }),
  listOpsTicketTimeline: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tickets/:ticketId/timeline',
    response: opsTicketTimelineResponseSchema,
  }),
  createOpsTicketEvent: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tickets/:ticketId/events',
    request: opsTicketEventCreateRequestSchema,
    response: opsTicketEventCreateResponseSchema,
  }),
  createOpsTicketReference: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tickets/:ticketId/references',
    request: opsTicketReferenceCreateRequestSchema,
    response: opsTicketReferenceCreateResponseSchema,
  }),
  // ── billing 下半：收款 / 核销 / 退款（契约 §5.5）─────────────────────────
  //
  // 十条路由的路径形状刻意与契约逐字一致：`receipts/{id}/allocations` 是核销
  // （子资源），`receipt-allocations/{id}/reverse` 是撤销核销（独立资源）——
  // 后者不挂在收款下面，因为一条分配一旦存在，撤销它的人手里只有分配 id。
  listOpsReceipts: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/receipts',
    response: opsReceiptListResponseSchema,
  }),
  createOpsReceipt: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receipts',
    request: opsReceiptCreateRequestSchema,
    response: opsReceiptCreateResponseSchema,
  }),
  getOpsReceipt: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/receipts/:receiptId',
    response: opsReceiptDetailResponseSchema,
  }),
  transitionOpsReceipt: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receipts/:receiptId/transition',
    request: opsReceiptTransitionRequestSchema,
    response: opsReceiptTransitionResponseSchema,
  }),
  createOpsReceiptAllocation: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receipts/:receiptId/allocations',
    request: opsReceiptAllocationCreateRequestSchema,
    response: opsReceiptAllocationCreateResponseSchema,
  }),
  reverseOpsReceipt: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receipts/:receiptId/reverse',
    request: opsReceiptReverseRequestSchema,
    response: opsReceiptReverseResponseSchema,
  }),
  reverseOpsReceiptAllocation: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/receipt-allocations/:allocationId/reverse',
    request: opsReceiptAllocationReverseRequestSchema,
    response: opsReceiptAllocationReverseResponseSchema,
  }),
  listOpsRefunds: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/refunds',
    response: opsRefundListResponseSchema,
  }),
  createOpsRefund: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/refunds',
    request: opsRefundCreateRequestSchema,
    response: opsRefundCreateResponseSchema,
  }),
  transitionOpsRefund: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/refunds/:refundId/transition',
    request: opsRefundTransitionRequestSchema,
    response: opsRefundTransitionResponseSchema,
  }),
  listOpsSubscriptions: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/subscriptions',
    request: opsSubscriptionListQuerySchema,
    response: opsSubscriptionListResponseSchema,
  }),
  createOpsSubscription: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/subscriptions',
    request: opsSubscriptionCreateRequestSchema,
    response: opsSubscriptionCreateResponseSchema,
  }),
  getOpsSubscription: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/subscriptions/:subscriptionId',
    response: opsSubscriptionDetailResponseSchema,
  }),
  createOpsSubscriptionChangeRequest: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/subscriptions/:subscriptionId/change-requests',
    request: opsChangeRequestCreateRequestSchema,
    response: opsChangeRequestCreateResponseSchema,
  }),
  transitionOpsSubscription: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/subscriptions/:subscriptionId/transition',
    request: opsSubjectTransitionRequestSchema,
    response: opsSubscriptionTransitionResponseSchema,
  }),
  listOpsLicenses: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/licenses',
    request: opsLicenseListQuerySchema,
    response: opsLicenseListResponseSchema,
  }),
  createOpsLicense: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/licenses',
    request: opsLicenseCreateRequestSchema,
    response: opsLicenseCreateResponseSchema,
  }),
  getOpsLicense: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/licenses/:licenseId',
    response: opsLicenseDetailResponseSchema,
  }),
  createOpsLicenseChangeRequest: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/licenses/:licenseId/change-requests',
    request: opsChangeRequestCreateRequestSchema,
    response: opsChangeRequestCreateResponseSchema,
  }),
  transitionOpsLicense: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/licenses/:licenseId/transition',
    request: opsSubjectTransitionRequestSchema,
    response: opsLicenseTransitionResponseSchema,
  }),
  listOpsChangeRequests: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/entitlement-change-requests',
    request: opsChangeRequestListQuerySchema,
    response: opsChangeRequestListResponseSchema,
  }),
  getOpsChangeRequest: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/entitlement-change-requests/:changeRequestId',
    response: opsChangeRequestDetailResponseSchema,
  }),
  transitionOpsChangeRequest: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/entitlement-change-requests/:changeRequestId/transition',
    request: opsChangeRequestTransitionRequestSchema,
    response: opsChangeRequestTransitionResponseSchema,
  }),
  listOpsEntitlementSnapshots: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/entitlement-snapshots',
    request: opsSnapshotListQuerySchema,
    response: opsSnapshotListResponseSchema,
  }),
  getOpsEntitlementSnapshot: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/entitlement-snapshots/:snapshotId',
    response: opsSnapshotDetailResponseSchema,
  }),
  listOpsTenantMappings: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tenant-mappings',
    request: opsTenantMappingListQuerySchema,
    response: opsTenantMappingListResponseSchema,
  }),
  createOpsTenantMapping: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tenant-mappings',
    request: opsTenantMappingCreateRequestSchema,
    response: opsTenantMappingCreateResponseSchema,
  }),
  getOpsTenantMapping: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tenant-mappings/:mappingId',
    response: opsTenantMappingDetailResponseSchema,
  }),
  updateOpsTenantMapping: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/tenant-mappings/:mappingId',
    request: opsTenantMappingUpdateRequestSchema,
    response: opsTenantMappingUpdateResponseSchema,
  }),
  createOpsTenantCommand: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tenant-mappings/:mappingId/commands',
    request: opsTenantCommandCreateRequestSchema,
    response: opsTenantCommandCreateResponseSchema,
  }),
  listOpsTenantCommands: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tenant-commands',
    request: opsTenantCommandListQuerySchema,
    response: opsTenantCommandListResponseSchema,
  }),
  getOpsTenantCommand: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tenant-commands/:commandId',
    response: opsTenantCommandDetailResponseSchema,
  }),
  listOpsTenantCommandAttempts: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/tenant-commands/:commandId/attempts',
    response: opsTenantCommandAttemptListResponseSchema,
  }),
  retryOpsTenantCommand: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tenant-commands/:commandId/retry',
    request: opsTenantCommandTransitionRequestSchema,
    response: opsTenantCommandTransitionResponseSchema,
  }),
  cancelOpsTenantCommand: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/tenant-commands/:commandId/cancel',
    request: opsTenantCommandTransitionRequestSchema,
    response: opsTenantCommandTransitionResponseSchema,
  }),
  listOpsDeployments: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/deployments',
    request: opsDeploymentListQuerySchema,
    response: opsDeploymentListResponseSchema,
  }),
  createOpsDeployment: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/deployments',
    request: opsDeploymentCreateRequestSchema,
    response: opsDeploymentCreateResponseSchema,
  }),
  getOpsDeployment: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/deployments/:deploymentId',
    response: opsDeploymentDetailResponseSchema,
  }),
  updateOpsDeployment: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/deployments/:deploymentId',
    request: opsDeploymentUpdateRequestSchema,
    response: opsDeploymentUpdateResponseSchema,
  }),
  transitionOpsDeployment: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/deployments/:deploymentId/transition',
    request: opsDeploymentTransitionRequestSchema,
    response: opsDeploymentTransitionResponseSchema,
  }),
  createOpsDeploymentVersionRecord: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/deployments/:deploymentId/version-records',
    request: opsDeploymentVersionRecordCreateRequestSchema,
    response: opsDeploymentVersionRecordCreateResponseSchema,
  }),
  listOpsDeploymentVersionRecords: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/deployments/:deploymentId/version-records',
    request: opsDeploymentVersionRecordListQuerySchema,
    response: opsDeploymentVersionRecordListResponseSchema,
  }),
  getOpsOverview: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/overview',
    request: opsOverviewQuerySchema,
    response: opsOverviewResponseSchema,
  }),
  getOpsReceivableReport: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/reports/receivables',
    request: opsReceivableReportQuerySchema,
    response: opsReceivableReportResponseSchema,
  }),
  getOpsExpiringEntitlementReport: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/reports/expiring-entitlements',
    request: opsExpiringEntitlementReportQuerySchema,
    response: opsExpiringEntitlementReportResponseSchema,
  }),
  getOpsTenantSyncFailureReport: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/reports/tenant-sync-failures',
    request: opsTenantSyncFailureReportQuerySchema,
    response: opsTenantSyncFailureReportResponseSchema,
  }),
  getOpsDeploymentVersionReport: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/reports/deployment-versions',
    request: opsDeploymentVersionReportQuerySchema,
    response: opsDeploymentVersionReportResponseSchema,
  }),
  getOpsSettings: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/settings',
    response: opsSettingsResponseSchema,
  }),
  /** 平台 AI 模型接入（R-ORDER-AI-02），需 settings.manage。 */
  getOpsAiProvider: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/ai-provider',
    response: opsAiProviderSchema,
  }),
  updateOpsAiProvider: defineRoute({
    method: 'PUT',
    path: '/api/v1/ops/ai-provider',
    request: updateOpsAiProviderRequestSchema,
    response: opsAiProviderSchema,
  }),
  testOpsAiProvider: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/ai-provider/test',
    request: updateOpsAiProviderRequestSchema,
    response: opsAiProviderTestResponseSchema,
  }),
  /** 租户 AI 积分：列表 / 充值调整 / 流水。 */
  listOpsAiCredits: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/ai-credits',
    request: opsAiCreditListQuerySchema,
    response: opsAiCreditListResponseSchema,
  }),
  grantOpsAiCredits: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/ai-credits/:organizationId/grant',
    request: opsAiCreditGrantRequestSchema,
    response: opsAiCreditGrantResponseSchema,
  }),
  listOpsAiCreditLedger: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/ai-credits/:organizationId/ledger',
    request: opsAiCreditLedgerQuerySchema,
    response: opsAiCreditLedgerResponseSchema,
  }),
  updateOpsSettings: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/settings',
    request: opsSettingsUpdateRequestSchema,
    response: opsSettingsResponseSchema,
  }),
  listOpsDictionaries: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/dictionaries',
    request: opsDictionaryListQuerySchema,
    response: opsDictionaryListResponseSchema,
  }),
  createOpsDictionaryItem: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/dictionaries/:code/items',
    request: opsDictionaryItemCreateRequestSchema,
    response: opsDictionaryItemCreateResponseSchema,
  }),
  updateOpsDictionaryItem: defineRoute({
    method: 'PATCH',
    path: '/api/v1/ops/dictionary-items/:itemId',
    request: opsDictionaryItemUpdateRequestSchema,
    response: opsDictionaryItemUpdateResponseSchema,
  }),
  listOpsExports: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/exports',
    request: opsExportListQuerySchema,
    response: opsExportListResponseSchema,
  }),
  createOpsExport: defineRoute({
    method: 'POST',
    path: '/api/v1/ops/exports',
    request: opsExportCreateRequestSchema,
    response: opsExportCreateResponseSchema,
  }),
  getOpsExport: defineRoute({
    method: 'GET',
    path: '/api/v1/ops/exports/:exportId',
    response: opsExportDetailResponseSchema,
  }),
} as const satisfies Record<string, RouteContract>;

export type OpsRouteKey = keyof typeof OPS_ROUTES;

/**
 * 两张清单的并集，供 `respond()` 与对账测试使用。
 *
 * 用展开而不是让调用方自己判断属于哪张表：这样 `respond(context, 'getMeta', ...)`
 * 在 T-01 之后可以直接用，不必改签名。同名键会静默覆盖，所以对账测试里有一条
 * 「同一 key 出现在两张表」的断言——那是展开唯一掩盖不了的东西。
 */
export const ROUTE_ENTRIES = { ...ROUTES, ...OPS_ROUTES };

/** 全部注册表。对账测试遍历它，新增第三张表时只需在这里多一项。 */
export const ROUTE_REGISTRIES = { ROUTES, OPS_ROUTES } as const;

export type RouteKey = keyof typeof ROUTE_ENTRIES;

/**
 * 业务端（`/api/*`）的端点键。
 *
 * 前端 api client 只服务这张表。`RouteKey` 是并集，用它当约束会让租户前端
 * 在类型层就「可以调用」运营端点——而它既没有运营令牌，也不该走那条路径。
 * 类型上允许调不通的接口，最终会以运行期 401 的形式出现在某个页面上。
 */
export type BusinessRouteKey = keyof typeof ROUTES;
export type RoutePath<K extends RouteKey> = (typeof ROUTE_ENTRIES)[K]['path'];
export type RouteMethod<K extends RouteKey> = (typeof ROUTE_ENTRIES)[K]['method'];
export type RouteResponse<K extends RouteKey> = z.output<(typeof ROUTE_ENTRIES)[K]['response']>;
export type RouteRequest<K extends RouteKey> = (typeof ROUTE_ENTRIES)[K] extends {
  request: infer T extends z.ZodType;
}
  ? z.output<T>
  : undefined;

/** 从 `/api/organizations/:id/members/:userId` 抽出 `'id' | 'userId'`。 */
export type PathParamNames<P extends string> = P extends `${string}:${infer Rest}`
  ? Rest extends `${infer Name}/${infer Tail}`
    ? Name | PathParamNames<`/${Tail}`>
    : Rest
  : never;
