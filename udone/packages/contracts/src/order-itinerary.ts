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
});
export type OrderItineraryItemInput = z.infer<typeof orderItineraryItemInputSchema>;

export const orderItineraryItemSchema = itineraryItemSchema.extend({
  dayId: z.uuid(),
  dayIndex: z.number().int().positive(),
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
  days: z.array(itineraryDaySchema),
  items: z.array(orderItineraryItemSchema),
});

export type OrderItineraryDay = z.infer<typeof itineraryDaySchema>;
export type OrderItineraryItemKind = z.infer<typeof itineraryItemKindSchema>;
export type OrderItineraryPeriod = z.infer<typeof itineraryPeriodSchema>;
