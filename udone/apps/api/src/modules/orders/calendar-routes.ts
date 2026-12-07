import { Hono } from 'hono';
import type { Context } from 'hono';
import { PERMISSIONS, ROUTES, orderCalendarQuerySchema } from '@erp/contracts';
import { parseQuery, respond } from '../../lib/contract';
import type { ApiEnvironment } from '../../middleware/auth';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { loadOrderCalendar, resolveCalendarWindow } from './calendar-service';

/**
 * 订单日历（复刻目标站 `GET /orders/calendar-data`，§7 第 17 条）。
 *
 * 单独一个 Hono 而不是塞进 `orderRoutes`：`/api/orders/calendar` 这个静态路径必须排在
 * `/api/orders/:orderId` 之前注册（Hono 按注册顺序匹配，否则会被当成 orderId="calendar"），
 * 而把日历再挂到 orderRoutes 里就得靠「它在文件里恰好在详情之前」这个脆弱的位置假设。
 * 分开后挂载顺序写在 index.ts 里，一眼能看出来：`app.route('/', orderCalendarRoutes)` 在
 * `app.route('/', orderRoutes)` 上方。
 *
 * 端点名不叫 calendar-data：那个名字读起来像「数据接口」，说不清它返回什么；
 * 而且目标站那个端点是渲染好的 HTML 片段，这里是结构化 JSON。
 */
export const orderCalendarRoutes = new Hono<ApiEnvironment>();

type ApiContext = Context<ApiEnvironment>;

orderCalendarRoutes.get(
  ROUTES.getOrderCalendar.path,
  requireAuth(),
  requirePermission(PERMISSIONS.ORDER_READ),
  async (context: ApiContext) => {
    const query = parseQuery(context, orderCalendarQuerySchema);
    const auth = context.get('auth');
    const window = resolveCalendarWindow(query);
    const calendar = await loadOrderCalendar(context.env, context.get('authToken'), {
      organizationId: auth.organizationId,
      window,
      // 与列表同一口径：dataScope 'own' 只看自己创建的单。
      ownerUserId: auth.dataScope === 'own' ? auth.userId : undefined,
      // 订单类型（正式 / 预订），不是目标站的 business_type——那个维度复刻版订单表没有。
      orderType: query.orderType,
    });
    return respond(context, 'getOrderCalendar', {
      from: window.from,
      to: window.to,
      days: calendar.days,
      orderCount: calendar.orderCount,
      truncated: calendar.truncated,
    });
  },
);
