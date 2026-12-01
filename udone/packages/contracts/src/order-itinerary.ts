import { z } from 'zod';

/** 逐日行程：数组下标即顺序，服务端落库时转成 day_index = 1..n。 */
export const itineraryDayInputSchema = z.object({
  travelDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  description: z.string().trim().min(1).max(2000),
  accommodation: z.string().trim().max(200).nullable().optional(),
  meals: z.string().trim().max(200).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

export const itineraryDaySchema = itineraryDayInputSchema.extend({
  id: z.uuid(),
  dayIndex: z.number().int().positive(),
});

export const replaceOrderItineraryRequestSchema = z
  .object({
    days: z.array(itineraryDayInputSchema).max(60),
  })
  .strict();

export const replaceOrderItineraryResponseSchema = z.object({
  insertedCount: z.number().int().nonnegative(),
});

export const listOrderItineraryResponseSchema = z.object({
  days: z.array(itineraryDaySchema),
});
