import { z } from "zod";

const dockerResourceStatusSchema = z.enum([
  "available",
  "unavailable",
  "not_observed",
]);

const dockerResourceServiceUsageSchema = z.strictObject({
  key: z.string().min(1).max(80),
  service_type: z.enum(["compose", "worker_pool"]),
  status: dockerResourceStatusSchema,
  container_count: z.number().int().nonnegative(),
  running_container_count: z.number().int().nonnegative(),
  cpu_used_cores: z.number().nonnegative().nullable(),
  cpu_limit_cores: z.number().positive().nullable(),
  cpu_limit_status: z.enum(["limited", "unlimited", "unavailable"]),
  cpu_limit_usage_percent: z.number().nonnegative().nullable(),
  cpu_sampled_container_count: z.number().int().nonnegative(),
  memory_used_bytes: z.number().int().nonnegative().nullable(),
  memory_limit_bytes: z.number().int().nonnegative().nullable(),
  memory_percent: z.number().nonnegative().nullable(),
  pids: z.number().int().nonnegative().nullable(),
  state: z.string().max(120).nullable(),
});

export const dockerResourceUsageSchema = z.strictObject({
  status: dockerResourceStatusSchema,
  checked_at: z.string(),
  reason_code: z.string().nullable(),
  services: z.array(dockerResourceServiceUsageSchema),
});

export type DockerResourceServiceUsage = z.infer<
  typeof dockerResourceServiceUsageSchema
>;
export type DockerResourceUsageSnapshot = z.infer<typeof dockerResourceUsageSchema>;
