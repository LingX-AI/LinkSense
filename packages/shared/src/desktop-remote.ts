import { z } from "zod"

import { uuidSchema } from "./common.js"
import { modelIdentifierSchema, reasoningEffortSchema } from "./model-provider.js"

export const DESKTOP_REMOTE_PATH = "/api/v1/desktop/remote"
export const DESKTOP_REMOTE_PROMPT_MAX_BYTES = 16_384

const remoteId = uuidSchema.transform((value) => value.toLowerCase())

function boundedUtf8(maxBytes: number) {
  return z.string().max(maxBytes).refine((value) =>
    !/\p{Cs}/u.test(value) && new TextEncoder().encode(value).byteLength <= maxBytes,
  )
}

const folderName = z.string().min(1).max(240).refine((value) =>
  value.trim().length > 0 && value !== "." && value !== ".." &&
  !/[/\\\p{Cc}\p{Cs}]/u.test(value) && [...value].length <= 120,
)
const turnId = boundedUtf8(256).refine((value) =>
  value.length > 0 && !/[\r\n\u0000]/u.test(value),
)
const prompt = boundedUtf8(DESKTOP_REMOTE_PROMPT_MAX_BYTES).refine((value) =>
  value.trim().length > 0 && !value.includes("\u0000"),
)
const submission = {
  id: remoteId,
  model: modelIdentifierSchema,
  effort: reasoningEffortSchema.optional(),
  prompt,
}

export const desktopRemoteCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("start"), ...submission }),
  z.strictObject({
    kind: z.literal("continue"), ...submission, thread_id: uuidSchema,
  }),
  z.strictObject({
    kind: z.literal("stop"), id: remoteId, thread_id: uuidSchema, turn_id: turnId,
  }),
])

export const desktopRemoteCommandInputSchema = z.strictObject({
  connection_id: remoteId,
  command: desktopRemoteCommandSchema,
})

const desktopRemoteConnectionSchema = z.strictObject({
  id: remoteId,
  platform: z.enum(["darwin", "windows"]),
  folder_name: folderName,
})

export const desktopRemoteTaskSchema = z.strictObject({
  thread_id: uuidSchema,
  turn_id: turnId.optional(),
  status: z.enum(["running", "waiting", "completed", "failed", "interrupted"]),
})

const desktopRemoteResultStatus = z.enum(["accepted", "failed", "unknown"])

export const desktopRemoteStatusSchema = z.strictObject({
  connection: desktopRemoteConnectionSchema.nullable(),
  task: desktopRemoteTaskSchema.nullable(),
  request: z.strictObject({
    id: remoteId,
    status: z.union([z.enum(["pending", "processing"]), desktopRemoteResultStatus]),
  }).nullable(),
})

export const desktopRemoteHostConnectionInputSchema = z.strictObject({
  connection_id: remoteId,
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
})

export const desktopRemoteHostConnectInputSchema = desktopRemoteHostConnectionInputSchema.extend(
  desktopRemoteConnectionSchema.pick({ platform: true, folder_name: true }).shape,
)

export const desktopRemoteHostSyncInputSchema = desktopRemoteHostConnectionInputSchema.extend({
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  task: desktopRemoteTaskSchema.nullable(),
  result: z.strictObject({ id: remoteId, status: desktopRemoteResultStatus }).optional(),
})

export type DesktopRemoteCommand = z.infer<typeof desktopRemoteCommandSchema>
export type DesktopRemoteStatus = z.infer<typeof desktopRemoteStatusSchema>
