import { z } from 'zod';
import { isoDateSchema, moneySchema, orderStatusSchema, orderTypeSchema } from './orders';

/**
 * 订单日历契约（复刻目标站 `GET /orders/calendar-data`，REQUIREMENTS.md §10.26、§11.17、§7 第 17 条）。
 *
 * 目标站返回的是以日期字符串当对象键的 map：
 *   { '2026-12-01': { dep: [...], ret: [...] }, ... }
 * 复刻版换成显式数组，三个理由：
 * 1. JSON 对象键的顺序不是语义，前端拿到之后还得自己排一遍；数组的 order 就是承诺。
 * 2. map 表达不了「这天没有任何团期」——空日期要么缺席、要么带一个空对象，两种都得前端判。
 * 3. 日期当键时，同一天既有出发又有回团必须挤进同一个 value 里，字段名 `dep`/`ret` 又是缩写，
 *    页面上「这行是出发还是回团」得靠读字段名猜；拆成 `departures`/`returns` 两个数组后，
 *    渲染时是两条独立的渲染分支，不会混淆。
 *
 * `days` 只包含真有出发或回团的日期（不铺满整月）：一个 30 天的月历上通常只有十几个格子有内容，
 * 补 30 个空日会让响应体大半是噪音，而前端补空格子是一个 for 循环。
 */

/**
 * 单次最多返回的团期订单数。
 *
 * 依据：一个月的团期通常几十条。500 不是性能上限，而是「异常也不至于拖垮页面」的护栏——
 * 若某租户把整年订单塞进同一个月，月历渲染 500 个条目已经卡，再多也只是卡得更久。
 * 超限时回 `truncated: true`，与导出的 `EXPORT_MAX_ROWS` 同一套语义：宁可给出「这不是全集」，
 * 也不静默截断。
 */
export const CALENDAR_MAX_ROWS = 500;

/** 年份下界：2000 年之前的团期是历史脏数据，不进月历；上界 2100 同理，防手滑打出 9999。 */
export const MIN_CALENDAR_YEAR = 2000;
export const MAX_CALENDAR_YEAR = 2100;

const calendarYearSchema = z.coerce
  .number()
  .int()
  .min(MIN_CALENDAR_YEAR)
  .max(MAX_CALENDAR_YEAR);

const calendarMonthSchema = z.coerce.number().int().min(1).max(12);

/**
 * 日历里的一个团期条目。
 *
 * 只放「日历上需要一眼看到」的字段：够不够渲染一个格子里的行，够不够点进去拿 orderId 打开详情。
 * 应收总额给的是订单总额而不是当天应分摊额——团期是按整单挂的，摊到某一天没有业务含义。
 */
export const orderCalendarEntrySchema = z.object({
  orderId: z.string().min(1),
  orderNumber: z.string().min(1),
  customerName: z.string(),
  /** 线路名可空：直客单常常只写备注不写线路。 */
  routeName: z.string().nullable(),
  personCount: z.number().int().min(0),
  receivableTotal: moneySchema,
  status: orderStatusSchema,
  orderType: orderTypeSchema,
});
export type OrderCalendarEntry = z.infer<typeof orderCalendarEntrySchema>;

/**
 * 一天。`departures` / `returns` 永远是数组而不是可选字段：
 * 前端少写一个 `?.` 就少一处「这天空着到底是没数据还是字段没给」的排查。
 */
export const orderCalendarDaySchema = z.object({
  date: isoDateSchema,
  departures: z.array(orderCalendarEntrySchema),
  returns: z.array(orderCalendarEntrySchema),
});
export type OrderCalendarDay = z.infer<typeof orderCalendarDaySchema>;

export const orderCalendarResponseSchema = z
  .object({
    /** 窗口起止（含首含尾）。year/month 请求时是本月的 1 号与月末，区间请求时就是传入的区间。 */
    from: isoDateSchema,
    to: isoDateSchema,
    days: z.array(orderCalendarDaySchema),
    /**
     * 窗口内的订单张数（不是条目数）。
     *
     * 一张单同时有出发和回团时会在两天的数组里各出现一次，前端拿数组长度相加会重复计数；
     * 页头要显示「本月 37 个团期」只能由服务端给。
     */
    orderCount: z.number().int().min(0),
    truncated: z.boolean(),
  })
  .superRefine((calendar, ctx) => {
    let previous = '';
    calendar.days.forEach((day, index) => {
      if (day.date <= previous) {
        ctx.addIssue({
          code: 'custom',
          message: '日历必须按日期严格升序，且同一天只能出现一次',
          path: ['days', index, 'date'],
        });
      }
      previous = day.date;
    });
  });
export type OrderCalendarResponse = z.infer<typeof orderCalendarResponseSchema>;

/**
 * 查询参数。
 *
 * 两种窗口二选一：`year` + `month`（月历，最常见）或 `departureFrom` / `departureTo`（跨月看一条线路的团期）。
 * 两者都给时以区间为准——区间更精确，调用方既然写了具体日期，就不该被月份悄悄盖掉。
 *
 * 校验放在 superRefine 而不是给字段加默认值：缺参数时默默返回空日历会让人以为「这个月没团」，
 * 而真正的原因可能是前端忘了拼 query。所以缺参数一律 400。
 */
export const orderCalendarQuerySchema = z
  .object({
    year: calendarYearSchema.optional(),
    month: calendarMonthSchema.optional(),
    departureFrom: isoDateSchema.optional(),
    departureTo: isoDateSchema.optional(),
    /**
     * 订单类型过滤（active=正式 / booking=预订）。
     *
     * 注意与目标站的差异：目标站日历的同类参数叫 `business_type`，取值 standard/local_tour
     * （散拼 / 地接）。复刻版的 `orders` 表没有「散拼 / 地接」这一维——散拼团是
     * `group_tour_products` / `group_tour_departures` 一组独立表，不是订单上的一个标记位。
     * 硬造一个同名参数只能靠 join 猜，所以这里过滤的是订单表真实存在的 `order_type`。
     * 「散拼 / 地接 / 两者并用」在复刻版对应公司设置的 `orderRules.businessMode`，是页面级开关。
     *
     * 不给就是两种都看：日历默认不该替用户做取舍，筛掉一半团期比多显示更难发现。
     */
    orderType: orderTypeSchema.optional(),
  })
  .superRefine((query, ctx) => {
    const hasMonth = query.year !== undefined || query.month !== undefined;
    const hasRange = query.departureFrom !== undefined || query.departureTo !== undefined;

    if (!hasMonth && !hasRange) {
      ctx.addIssue({
        code: 'custom',
        message: 'year 与 month 必须同时提供，或改用 departureFrom/departureTo 指定区间',
        path: [],
      });
      return;
    }

    if (hasMonth && (query.year === undefined || query.month === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'year 与 month 必须同时提供',
        path: [query.year === undefined ? 'year' : 'month'],
      });
    }

    if (hasRange && (query.departureFrom === undefined || query.departureTo === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'departureFrom 与 departureTo 必须同时提供',
        path: [query.departureFrom === undefined ? 'departureFrom' : 'departureTo'],
      });
    }

    if (
      query.departureFrom !== undefined &&
      query.departureTo !== undefined &&
      query.departureFrom > query.departureTo
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'departureFrom 不能晚于 departureTo',
        path: ['departureTo'],
      });
    }
  });
export type OrderCalendarQuery = z.infer<typeof orderCalendarQuerySchema>;