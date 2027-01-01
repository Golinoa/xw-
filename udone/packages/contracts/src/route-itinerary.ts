import { z } from 'zod';

/** 行程「段」枚举：挂在项上，不单独建表。 */
export const ITINERARY_PERIODS = ['morning', 'noon', 'afternoon', 'evening', 'all'] as const;
export const itineraryPeriodSchema = z.enum(ITINERARY_PERIODS);
export type ItineraryPeriod = z.infer<typeof itineraryPeriodSchema>;

/** 行程项类型。 */
export const ITINERARY_ITEM_KINDS = [
  'activity',
  'transport',
  'meal',
  'hotel',
  'ticket',
  'shopping',
  'free',
] as const;
export const itineraryItemKindSchema = z.enum(ITINERARY_ITEM_KINDS);
export type ItineraryItemKind = z.infer<typeof itineraryItemKindSchema>;

/** 行程开始时间：HH:MM 或 HH:MM:SS。 */
export const itineraryStartTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/);

/** 行程项输入（模板与订单实例共用；天内顺序由数组下标派生）。 */
export const itineraryItemInputSchema = z
  .object({
    period: itineraryPeriodSchema.optional(),
    kind: itineraryItemKindSchema,
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    startTime: itineraryStartTimeSchema.nullable().optional(),
    durationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
    isInternal: z.boolean().optional(),
  })
  .strict();

export const itineraryItemSchema = z.object({
  id: z.uuid(),
  period: itineraryPeriodSchema,
  kind: itineraryItemKindSchema,
  sortOrder: z.number().int().nonnegative(),
  title: z.string(),
  description: z.string().nullable(),
  startTime: z.string().nullable(),
  durationMinutes: z.number().int().nullable(),
  isInternal: z.boolean(),
});
export type ItineraryItem = z.infer<typeof itineraryItemSchema>;

export const routeItineraryParamsSchema = z.object({ routeId: z.uuid() });

export const routeItineraryDayInputSchema = z
  .object({
    /** 模板天稳定键：前端生成并回传；省略时服务端生成。图片挂载用它，不挂 day.id。 */
    clientKey: z.uuid().optional(),
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(500).nullable().optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    accommodation: z.string().trim().max(200).nullable().optional(),
    meals: z.string().trim().max(200).nullable().optional(),
    transport: z.string().trim().max(200).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
    items: z.array(itineraryItemInputSchema).max(100).optional(),
  })
  .strict();

export const routeItineraryDaySchema = z.object({
  id: z.uuid(),
  clientKey: z.uuid(),
  dayIndex: z.number().int().positive(),
  title: z.string(),
  summary: z.string().nullable(),
  description: z.string().nullable(),
  accommodation: z.string().nullable(),
  meals: z.string().nullable(),
  transport: z.string().nullable(),
  note: z.string().nullable(),
  items: z.array(itineraryItemSchema),
});
export type RouteItineraryDay = z.infer<typeof routeItineraryDaySchema>;

export const replaceRouteItineraryRequestSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    days: z.array(routeItineraryDayInputSchema).max(365),
  })
  .strict();
export type ReplaceRouteItineraryRequest = z.infer<typeof replaceRouteItineraryRequestSchema>;

export const routeItineraryResponseSchema = z.object({
  routeId: z.uuid(),
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  days: z.array(routeItineraryDaySchema),
});
export type RouteItineraryResponse = z.infer<typeof routeItineraryResponseSchema>;
