import { z } from 'zod';
import {
  itineraryItemInputSchema,
  itineraryItemKindSchema,
  itineraryItemSchema,
  itineraryPeriodSchema,
} from './route-itinerary';

/**
 * 逐日行程：数组下标即顺序，服务端落库时转成 day_index = 1..n。
 *
 * title 与 description 至少一个非空：模板快照可能只有 title（description 由服务端回退为 title）；
 * 手工录入仍可只填 description（旧前端兼容）。
 */
export const itineraryDayInputSchema = z
  .object({
    travelDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    title: z.string().trim().max(200).nullable().optional(),
    summary: z.string().trim().max(500).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    accommodation: z.string().trim().max(200).nullable().optional(),
    meals: z.string().trim().max(200).nullable().optional(),
    transport: z.string().trim().max(200).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
    /**
     * 来源快照（M3）：手工保存必须原样回传，否则「与模板差异」「从模板重置」失去依据。
     * 只读语义由服务端保证，这里只要求「传回来就和读出去一样」。
     */
    sourceRouteId: z.uuid().nullable().optional(),
    sourceRouteVersion: z.number().int().min(0).nullable().optional(),
    sourceDayIndex: z.number().int().positive().nullable().optional(),
  })
  .refine((day) => Boolean(day.title?.trim()) || Boolean(day.description?.trim()), {
    message: 'title or description is required',
    path: ['description'],
  });

export const itineraryDaySchema = z.object({
  id: z.uuid(),
  dayIndex: z.number().int().positive(),
  travelDate: z.string().nullable(),
  title: z.string().nullable(),
  summary: z.string().nullable(),
  description: z.string(),
  accommodation: z.string().nullable(),
  meals: z.string().nullable(),
  transport: z.string().nullable(),
  note: z.string().nullable(),
  sourceRouteId: z.uuid().nullable(),
  sourceRouteVersion: z.number().int().nullable(),
  sourceDayIndex: z.number().int().nullable(),
});

export const orderItineraryItemInputSchema = itineraryItemInputSchema.extend({
  dayIndex: z.number().int().positive(),
  /** 条目来源快照（M3）：diff 用它做精确匹配；手工保存必须原样回传。 */
  sourceItemId: z.uuid().nullable().optional(),
});
export type OrderItineraryItemInput = z.infer<typeof orderItineraryItemInputSchema>;

export const orderItineraryItemSchema = itineraryItemSchema.extend({
  dayId: z.uuid(),
  dayIndex: z.number().int().positive(),
  sourceItemId: z.uuid().nullable(),
});
export type OrderItineraryItem = z.infer<typeof orderItineraryItemSchema>;

export const replaceOrderItineraryRequestSchema = z
  .object({
    days: z.array(itineraryDayInputSchema).max(365),
    items: z.array(orderItineraryItemInputSchema).max(3650).optional(),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();

export const replaceOrderItineraryResponseSchema = z.object({
  insertedCount: z.number().int().nonnegative(),
});

export const listOrderItineraryResponseSchema = z.object({
  /** 订单版本（orders.version）：三处写入口把它当 expectedVersion 回传，乐观锁才在 UI 链路上生效。 */
  version: z.number().int().min(0),
  days: z.array(itineraryDaySchema),
  items: z.array(orderItineraryItemSchema),
});

export const orderItineraryFromRouteRequestSchema = z
  .object({
    routeId: z.uuid(),
    expectedVersion: z.number().int().min(0).optional(),
  })
  .strict();

export const orderItineraryFromRouteResponseSchema = z.object({
  insertedCount: z.number().int().nonnegative(),
});

export const saveOrderItineraryAsRouteRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    routeType: z.string().trim().min(1).max(30).nullable().optional(),
    region: z.string().trim().min(1).max(50).nullable().optional(),
    departureCity: z.string().trim().min(1).max(50).nullable().optional(),
    days: z.number().int().min(1).max(365).nullable().optional(),
    isSelfGroup: z.boolean().optional(),
    remark: z.string().max(2000).nullable().optional(),
  })
  .strict();

export const saveOrderItineraryAsRouteResponseSchema = z.object({
  routeId: z.uuid(),
  name: z.string(),
});

export const orderItineraryDiffDaySchema = z.object({
  /**
   * 稳定唯一键：前端 v-for 必须用它，不能用 dayIndex。
   * 同一天序号可能同时出现 added（模板缺失天）与 removed（订单多余天），dayIndex 语义上会重复。
   */
  key: z.string().min(1),
  dayIndex: z.number().int().positive(),
  status: z.enum(['added', 'changed', 'removed', 'unchanged']),
  orderDayIndex: z.number().int().positive().nullable(),
  templateDayIndex: z.number().int().positive().nullable(),
  title: z.string().nullable(),
});

export const orderItineraryDiffResponseSchema = z.object({
  hasSource: z.boolean(),
  sourceRouteId: z.uuid().nullable(),
  sourceRouteVersion: z.number().int().nullable(),
  routeName: z.string().nullable(),
  templateVersion: z.number().int().nullable(),
  templateUpdated: z.boolean(),
  summary: z.object({
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    changed: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
  }),
  days: z.array(orderItineraryDiffDaySchema),
});

export type OrderItineraryDay = z.infer<typeof itineraryDaySchema>;
export type OrderItineraryItemKind = z.infer<typeof itineraryItemKindSchema>;
export type OrderItineraryPeriod = z.infer<typeof itineraryPeriodSchema>;
