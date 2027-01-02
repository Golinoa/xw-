import { Hono } from 'hono';
import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/error-handler';
import { idempotency } from './middleware/idempotency';
import { rateLimit } from './middleware/rate-limit';
import { requestId } from './middleware/request-id';
import { securityHeaders } from './middleware/security-headers';
import type { ApiEnvironment } from './middleware/auth';
import { healthRoutes } from './routes/health';
import { securityTxtResponse } from './routes/security-txt';
import { sharePageResponse } from './routes/share-page';
import { organizationRoutes } from './routes/organizations';
import { memberRoutes } from './modules/members/routes';
import { profileRoutes } from './modules/profile/routes';
import { rolePermissionsRoutes } from './modules/role-permissions/routes';
import { companySettingsRoutes } from './modules/company-settings/routes';
import { approvalRoutes } from './modules/approvals/routes';
import { auditRoutes } from './modules/audit/routes';
import { notificationRoutes } from './modules/notifications/routes';
import { balanceRoutes } from './modules/balances/routes';
import { reportRoutes } from './modules/reports/routes';
import { dashboardRoutes } from './modules/dashboard/routes';
import { leadRoutes } from './modules/crm/routes';
import { customerRoutes } from './modules/customers/routes';
import { orderCalendarRoutes } from './modules/orders/calendar-routes';
import { orderRoutes } from './modules/orders/routes';
import { orderAiRoutes } from './modules/order-ai/routes';
import { supplierRoutes } from './modules/suppliers/routes';
import { routeRoutes } from './modules/routes/routes';
import { routeItineraryRoutes } from './modules/route-itinerary/routes';
import { routeImageRoutes } from './modules/route-images/routes';
import { shareLinkRoutes } from './modules/share-links/routes';
import { publicShareRoutes } from './modules/public-share/routes';
import { regionRoutes } from './modules/regions/routes';
import { productCategoryRoutes } from './modules/product-categories/routes';
import { settlementRoutes } from './modules/settlements/routes';
import { touristRoutes } from './modules/tourists/routes';
import { guideRoutes } from './modules/guides/routes';
import { groupTourRoutes } from './modules/group-tours/routes';
import { localTourRoutes } from './modules/local-tours/routes';
import { tenantAttachmentRoutes } from './modules/tenant-attachments/routes';
import { orderItineraryRoutes } from './modules/order-itinerary/routes';
import { financeRoutes } from './modules/finance/routes';
import { financeApplicationRoutes } from './modules/finance-applications/routes';
import { opsAccountRoutes } from './modules/ops/accounts/routes';
import { opsAuthRoutes } from './modules/ops/auth/routes';
import { opsCatalogRoutes } from './modules/ops/catalog/routes';
import { opsContractRoutes } from './modules/ops/contracts/routes';
import { opsDeploymentRoutes } from './modules/ops/deployment/routes';
import { opsReceivableRoutes } from './modules/ops/receivables/routes';
import { opsReportRoutes } from './modules/ops/reports/routes';
import { opsCustomerRoutes } from './modules/ops/customers/routes';
import { opsIdentityRoutes } from './modules/ops/identity/routes';
import { opsMetaRoutes } from './modules/ops/meta/routes';
import { opsOverviewRoutes } from './modules/ops/overview/routes';
import { opsReceiptRoutes } from './modules/ops/receipts/routes';
import { opsSettingsRoutes } from './modules/ops/settings/routes';
import { opsExportsRoutes } from './modules/ops/exports/routes';
import { opsEntitlementRoutes } from './modules/ops/entitlements/routes';
import { opsTenantIntegrationRoutes } from './modules/ops/tenant-integration/routes';
import { runScheduledDispatch } from './modules/ops/tenant-integration/dispatch';
import { runHomeReminders } from './modules/notifications/home-reminders-job';
import { opsTicketRoutes } from './modules/ops/tickets/routes';
import { opsAiRoutes } from './modules/ops/ai/routes';

export const app = new Hono<ApiEnvironment>();

// Order is fixed and documented in .harness/CONTRACTS.md:
//   requestId -> securityHeaders -> cors -> rateLimit -> idempotency -> routes
// Request IDs must exist before anything logs; security headers wrap every later
// middleware and every error response; CORS has to wrap every route so a preflight
// never reaches auth; rate limiting runs before any work is done; the idempotency
// cache only stores 2xx bodies, so an unauthenticated 401 stays out.
app.use('*', requestId());
app.use('*', securityHeaders());
app.use('*', corsMiddleware());
app.use('*', rateLimit());
app.use('*', idempotency());
app.onError(errorHandler);
app.route('/', healthRoutes);
app.route('/', organizationRoutes);
app.route('/', memberRoutes);
// 个人资料接在成员之后：它读的是同一个人在不同组织里的身份，与成员管理共用一套组织上下文。
app.route('/', profileRoutes);
app.route('/', rolePermissionsRoutes);
app.route('/', companySettingsRoutes);
app.route('/', approvalRoutes);
app.route('/', auditRoutes);
app.route('/', notificationRoutes);
app.route('/', balanceRoutes);
app.route('/', reportRoutes);
app.route('/', dashboardRoutes);
app.route('/', leadRoutes);
app.route('/', customerRoutes);
// AI 与日历都必须先于订单挂上：Hono 按注册顺序匹配，`/api/orders/calendar` 与
// `/api/orders/ai-provider` 落在 `/api/orders/:orderId` 之后就永远命中不到
// （会被当成 orderId="calendar"/"ai-provider"，PUT 更是直接被订单更新接走）。
app.route('/', orderAiRoutes);
app.route('/', orderCalendarRoutes);
app.route('/', orderRoutes);
app.route('/', supplierRoutes);
// 线路接在供应商之后：两者都是订单引用的主数据，读顺序与依赖顺序一致。
app.route('/', routeRoutes);
// 线路模板行程是线路的子资源，紧随线路路由挂载；路径 /api/routes/:routeId/itinerary 不与其它固定子路径冲突。
app.route('/', routeItineraryRoutes);
// 线路封面与行程图片同属线路子资源：挂在同一前缀下，路径 /api/routes/:routeId/cover。
app.route('/', routeImageRoutes);
// 对外分享（M5）：鉴权内的分享链接管理 + 无鉴权的公开只读 API（独立限流桶）。
app.route('/', shareLinkRoutes);
app.route('/', publicShareRoutes);
// 地区挂在路线之后：地区是线路的基础资料（线路的 region 列直接引用地区名），
// 挂载顺序与依赖顺序一致。它的路径只有 /api/regions 与 /api/regions/:regionId，
// 没有固定子路径，所以不存在被 :regionId 吃掉的注册顺序问题。
app.route('/', regionRoutes);
// 产品类别接在地区之后：两者都是线路的基础资料（线路有 region 列、团号里有类别代码），
// 读顺序与依赖顺序一致。它的路径只有 /api/product-categories 与
// /api/product-categories/:categoryId，没有会与 :categoryId 抢占的固定子路径。
app.route('/', productCategoryRoutes);
// 游客接在订单之后：它的路径全部挂在 `/api/orders/:orderId/` 下，
// 放在订单路由之后读起来才是「订单 → 订单下的名单」。
app.route('/', touristRoutes);
// 导游接在名单之后：它既是订单引用的主数据（orders.guide_id），
// 又是订单的子资源（报账按导游 + 日期区间出流水），两条依赖都指向订单。
// 内部顺序有硬约束——/api/guides/schedule 与 /api/guides/expenses/:expenseId/decide
// 必须先于 /api/guides/:guideId，否则会被当成 guideId="schedule".
app.route('/', guideRoutes);
// 附件路径独立前缀 /api/attachments，挂在订单之后仅表示它服务订单子资源。
app.route('/', tenantAttachmentRoutes);
app.route('/', groupTourRoutes);
// 地接名单是散拼团的子资源，接在 group-tours 之后：路径依赖关系读起来与挂载顺序一致。
app.route('/', localTourRoutes);
app.route('/', orderItineraryRoutes);
app.route('/', financeRoutes);
app.route('/', financeApplicationRoutes);
// 结算接在付款申请之后：结算批次是付款申请的上游（先结算，再申请付款）。
app.route('/', settlementRoutes);
// 运营后台：路径自带 /api/v1/ops 前缀，鉴权是 requireOpsAuth 而不是 requireAuth。
app.route('/', opsAuthRoutes);
app.route('/', opsMetaRoutes);
app.route('/', opsIdentityRoutes);
app.route('/', opsAccountRoutes);
app.route('/', opsCustomerRoutes);
// 产品目录接在客户域之后：两者没有交叉路径，顺序只影响阅读（客户 → 目录 → 合同）。
app.route('/', opsCatalogRoutes);
// 合同接在 catalog 之后：合同引用客户与套餐（套餐状态、客户资格），阅读顺序同依赖顺序。
app.route('/', opsContractRoutes);
app.route('/', opsReceivableRoutes);
// 工单接在应收之后：它只引用客户、产品、合同（三张都已落地），不引用收款链路。
// 内部顺序有硬约束——`/tickets/assignable-operators` 必须先于 `/tickets/:ticketId`。
app.route('/', opsTicketRoutes);
// 收款接在工单之后：它引用客户、合同、应收三者，且是唯一在事务里跨域改余额的
// 模块（核销同时动 receipts 与多行 receivables）。放在最后读起来最清楚。
app.route('/', opsReceiptRoutes);
// 权益接在收款之后：它只引用客户、合同、合同条目与功能字典，不引用任何
// 金额链路——订阅与授权是「卖出去的权利」，与「收到多少钱」是两条线。
app.route('/', opsEntitlementRoutes);
// 租户集成接在权益之后：它引用客户、产品、合同与权益变更申请（`changeRequestId`），
// 是唯一同时指向「卖出去的权利」和「远端那台机器」的模块。放在最后，
// 依赖方向自上而下读得出来。
app.route('/', opsTenantIntegrationRoutes);
// 部署台账接在租户之后：它引用客户、合同与私有化授权，而「租户开通之后能不能
// 上线」正是它要回答的问题。两条线互不写对方的表。
app.route('/', opsDeploymentRoutes);
app.route('/', opsSettingsRoutes);
// AI 模型接入与租户积分挂在设置页之后：与设置同属系统配置，权限同为 settings.manage。
app.route('/', opsAiRoutes);
// 导出接在设置页之后：它读的保留期（`retention.exportDays`）来自设置页，
// 而设置页不依赖它——依赖方向仍然是自上而下。
app.route('/', opsExportsRoutes);
// 总览接在最后：它不写任何表，只跨域读——客户、合同、应收、收款、权益、租户、
// 部署、工单。放在最后意味着它的依赖方向是「全都看过一遍」，而不是「被别人依赖」。
app.route('/', opsOverviewRoutes);
// 报表接在总览之后：它不写任何表，只读同一组口径（`ops.v_receivable_status`）。
// 放在总览之后是读的顺序，不是依赖——两者互不调用。
app.route('/', opsReportRoutes);

/**
 * 定时派发租户命令。
 *
 * Cloudflare 只在**默认导出的对象**上找 `scheduled`，所以把处理器挂到同一个 app 上：
 * 默认导出的身份不变，既有的 `app.request(...)` 单测不用改一行。
 * 触发器在 `wrangler.toml` 的 `[triggers]`，注意别把派发放进请求处理链——
 * 那等于让一个运营点按钮去触发下发。
 */
const honoFetch = app.fetch;
const worker: typeof app & {
  scheduled: (controller: unknown, env: ApiEnvironment['Bindings']) => Promise<void>;
} = Object.assign(app, {
  /**
   * RFC 9116 security.txt 不是业务 API，不注册进 Hono 路由表（否则契约对账
   * route-parity 会把它当成未声明端点），在入口按路径直接应答；响应头与
   * securityHeaders 中间件共用同一组常量。
   */
  fetch: async (
    request: Request,
    env?: ApiEnvironment['Bindings'],
    executionCtx?: ExecutionContext,
  ) => {
    if (new URL(request.url).pathname === '/.well-known/security.txt') {
      return securityTxtResponse();
    }
    // 公开分享页：/s/<token> 走独立 share.html（Worker 在 run_worker_first 中承接）。
    const sharePage = await sharePageResponse(request, env);
    if (sharePage) return sharePage;
    return honoFetch(request, env, executionCtx);
  },
  scheduled: async (_controller: unknown, env: ApiEnvironment['Bindings']) => {
    await runScheduledDispatch(env);
    // 每日首页提醒：按岗位写站内通知（函数内部按天幂等，多跑几次不会重复）。
    await runHomeReminders(env);
  },
});

export default worker;
