import { z } from 'zod';

/** 团期状态：报名开放 / 已成团 / 满员 / 取消。计调可手动改回 open。 */
export const GROUP_TOUR_STATUSES = ['cancelled', 'confirmed', 'full', 'open'] as const;
export const groupTourStatusSchema = z.enum(GROUP_TOUR_STATUSES);
export type GroupTourStatus = z.infer<typeof groupTourStatusSchema>;

export const groupTourProductSchema = z.object({
  id: z.string().min(1),
  isActive: z.boolean(),
  name: z.string(),
  price: z.number(),
  routeSummary: z.string().nullable().optional(),
});
export type GroupTourProduct = z.infer<typeof groupTourProductSchema>;

/** 最低成团人数与报名截止都是团期上的可编辑字段。 */
export const groupTourDepartureSchema = groupTourProductSchema.extend({
  departureDate: z.string(),
  id: z.string().min(1),
  maxParticipants: z.number().int().nullable().optional(),
  minParticipants: z.number().int(),
  registrationDeadline: z.string().nullable().optional(),
  status: groupTourStatusSchema,
});
export type GroupTourDeparture = z.infer<typeof groupTourDepartureSchema>;

export const groupTourListResponseSchema = z.object({
  departures: z.array(groupTourDepartureSchema),
  products: z.array(groupTourProductSchema),
});

export const upsertGroupTourProductRequestSchema = z.object({
  isActive: z.boolean().default(true),
  name: z.string().trim().min(1).max(100),
  price: z.number().min(0),
  productId: z.string().nullable().optional(),
  routeSummary: z.string().trim().max(500).nullable().optional(),
});

export const upsertGroupTourDepartureRequestSchema = z.object({
  departureDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  departureId: z.string().nullable().optional(),
  maxParticipants: z.number().int().min(1).nullable().optional(),
  minParticipants: z.number().int().min(1),
  productId: z.string().min(1),
  registrationDeadline: z.string().datetime().nullable().optional(),
  status: groupTourStatusSchema,
});

export const createGroupTourBookingRequestSchema = z.object({
  customerName: z.string().trim().min(1).max(100),
  departureId: z.string().min(1),
  note: z.string().trim().max(500).nullable().optional(),
  participantCount: z.number().int().min(1),
  phone: z.string().trim().max(20).nullable().optional(),
});
