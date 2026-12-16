import { z } from "zod";

/** Status of a single health indicator (format of @nestjs/terminus). */
export const HealthIndicatorResult = z.looseObject({
  status: z.enum(["up", "down"]),
});
export type HealthIndicatorResult = z.infer<typeof HealthIndicatorResult>;

const HealthIndicatorMap = z.record(z.string(), HealthIndicatorResult);

/** Response of `GET /api/health`. */
export const HealthResponse = z.object({
  status: z.enum(["ok", "error", "shutting_down"]),
  info: HealthIndicatorMap.optional(),
  error: HealthIndicatorMap.optional(),
  details: HealthIndicatorMap,
});
export type HealthResponse = z.infer<typeof HealthResponse>;
