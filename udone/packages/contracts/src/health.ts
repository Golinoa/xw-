import { z } from 'zod';

export const dependencyStatusSchema = z.enum(['available', 'unavailable', 'missing_configuration']);
export const healthStatusSchema = z.enum(['ok', 'degraded']);

export const healthResponseSchema = z.object({
  status: healthStatusSchema,
  version: z.string(),
  requestId: z.string(),
  /**
   * 部署产物上的版本戳（与 /release.json 同源）。`version` 是 Cloudflare 部署 ID，
   * 看不出是哪个 tag；这个字段才是「线上到底跑了哪版」的答案。
   */
  release: z
    .object({
      version: z.string(),
      tag: z.string(),
      commit: z.string(),
      releasedAt: z.string(),
    })
    .nullable()
    .optional(),
  dependencies: z.object({
    supabase: dependencyStatusSchema,
    /** service_role 凭据是否可用。auth/v1/health 只用 publishable key，覆盖不到这条链路。 */
    serviceRole: dependencyStatusSchema.optional(),
  }),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type DependencyStatus = z.infer<typeof dependencyStatusSchema>;
