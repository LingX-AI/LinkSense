import { z } from "zod";

import { linkSenseEditionSchema, timestampSchema } from "./common.js";

export const telemetryPreviewSchema = z.strictObject({
  id: z.uuidv4().nullable(),
  edition: linkSenseEditionSchema,
  version: z.union([z.string().regex(/^v\d{1,6}\.\d{1,6}\.\d{1,6}$/), z.literal("unknown")]),
  arch: z.enum(["amd64", "arm64", "unknown"]),
  os: z.enum(["linux", "macos", "unknown"]),
});

export const telemetryStatusSchema = z.strictObject({
  enabled: z.boolean(),
  disabled: z.boolean(),
  revision: z.int().nonnegative(),
  invite: z.boolean(),
  status: z.enum(["off", "pending", "active", "failed", "unconfirmed", "unbound", "disabled"]),
  last_success_at: timestampSchema.nullable(),
  preview: telemetryPreviewSchema,
});

export const updateTelemetrySchema = z.strictObject({
  action: z.enum(["claim", "enable", "disable", "retry_delete"]),
  expected_revision: telemetryStatusSchema.shape.revision,
});

export type TelemetryStatus = z.infer<typeof telemetryStatusSchema>;
export type UpdateTelemetry = z.infer<typeof updateTelemetrySchema>;
