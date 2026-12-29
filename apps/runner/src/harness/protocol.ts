import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";

import {
  aiHarnessKindSchema,
  artifactFailureSchema,
  artifactReferenceSchema,
  harnessFinishReasonSchema,
  harnessPlanSchema,
  harnessToolActivitySchema,
  harnessToolItemPrefix,
  harnessToolOutcomeSchema,
  harnessToolPreviewSchema,
  modelGatewayFailureCodeSchema,
  modelContextWindowSchema,
  modelIdentifierSchema,
  reasoningEffortSchema,
} from "@linksense/shared";
import { z } from "zod";

export const maxHarnessStateBytes = 16 * 1024 * 1024;
export const harnessNativeHistoryFile = "native-history";
export const maxHarnessTextCharacters = 1_000_000;
export const maxHarnessDeltaCharacters = 16 * 1024;
const maxFrameBytes = maxHarnessStateBytes + 1024;

/** Keep IDs round-trippable through the outbox and safe as durable JSON object keys. */
export function toolCallKey(id: string): string {
  if (id.length <= 160 - harnessToolItemPrefix.length &&
    /^[a-zA-Z0-9_.:-]+$/u.test(id) && !Object.hasOwn(Object.prototype, id)) return id;
  return "id-" + createHash("sha256").update(id).digest("hex");
}

/** Both streaming paths keep surrogate pairs together in every independently rendered chunk. */
export function* harnessTextChunks(text: string): Generator<string> {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + maxHarnessDeltaCharacters, text.length);
    const boundary = text.charCodeAt(end);
    if (boundary >= 0xdc00 && boundary <= 0xdfff) end -= 1;
    yield text.slice(start, end);
    start = end;
  }
}

export const harnessResumeStateSchema = z.strictObject({
  type: z.literal("resume-session"),
  harnessId: aiHarnessKindSchema,
  specificationVersion: z.enum(["harness-v1", "harness-v2"]),
  data: z.json(),
});

export const turnGoalSchema = z.strictObject({
  objective: z.string().trim().min(1).max(4_000),
  tokenBudget: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
});

export const harnessChildInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("open"),
    /** Destroys a fresh synthetic session instead of accepting a turn. */
    startupProbe: z.literal(true).optional(),
    harness: aiHarnessKindSchema,
    collaborationMode: z.enum(["default", "plan"]).optional(),
    goal: turnGoalSchema.optional(),
    sessionId: z.uuid(),
    workspace: z.string().refine(isAbsolute),
    readableAttachmentPaths: z.array(z.string().refine(isAbsolute)).optional(),
    runtimeHome: z.string().refine(isAbsolute),
    bootstrapDir: z.string().refine(isAbsolute).optional(),
    /**
     * The owner's toolchain environment (PATH, BASH_ENV) for the harness's
     * builtin tools. LinkSense secrets are never part of it.
     */
    toolEnvironment: z.strictObject({
      PATH: z.string().min(1),
      BASH_ENV: z.string().min(1).optional(),
    }).optional(),
    /**
     * LinkSense's core business-tool MCP server for this turn. Its environment
     * carries the endpoints and the per-turn tokens the active turn issued;
     * they stop working when the turn ends.
     */
    coreMcpServer: z.strictObject({
      command: z.string().min(1),
      args: z.array(z.string()),
      env: z.record(z.string().min(1), z.string()),
    }).optional(),
    /** Personal MCP servers resolved by the API for this turn. */
    mcpServers: z.record(
      z.string().min(1).max(160),
      z.union([
        z.strictObject({
          command: z.string().min(1),
          args: z.array(z.string()),
          env: z.record(z.string().min(1), z.string()),
        }),
        z.strictObject({
          url: z.string().url().max(2_048),
          headers: z.record(z.string().min(1), z.string()).optional(),
        }),
      ]),
    ).optional(),
    gatewayBaseUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u),
    gatewayToken: z.string().regex(/^[\w-]{43}$/u),
    model: modelIdentifierSchema,
    contextWindow: modelContextWindowSchema.optional(),
    supportsImageInput: z.boolean().optional(),
    maxOutputTokens: modelContextWindowSchema.optional(),
    disableBuiltinTools: z.literal(true).optional(),
    validateWorkDirSkills: z.array(z.string().min(1).max(160)).max(20).optional(),
    instructions: z.string().min(1).max(24_000).optional(),
    modelAutoCompactTokenLimit: z.number().int().positive().safe().optional(),
    reasoningEffort: reasoningEffortSchema,
    resumeFrom: harnessResumeStateSchema.optional(),
  }),
  z.strictObject({ type: z.literal("output-limit"), active: z.boolean() }),
  z.strictObject({ type: z.literal("prompt"), text: z.string().min(1).max(maxHarnessTextCharacters) }),
  z.strictObject({ type: z.literal("compact") }),
  z.strictObject({
    type: z.literal("steer"), operationId: z.uuid(),
    text: z.string().min(1).max(maxHarnessTextCharacters),
  }),
]);

export const harnessChildOutputSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({
    type: z.literal("steer-result"), operationId: z.uuid(),
    status: z.enum(["succeeded", "failed", "uncertain"]),
  }),
  z.strictObject({
    type: z.literal("text"), id: z.string().min(1).max(160).optional(),
    delta: z.string().min(1).max(maxHarnessDeltaCharacters),
  }),
  z.strictObject({
    type: z.literal("reasoning"), id: z.string().min(1).max(160),
    delta: z.string().max(maxHarnessDeltaCharacters),
    summary: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal("reasoning-end") }),
  z.strictObject({ type: z.literal("finish-step") }),
  /** One builtin tool call started; the payload is a sanitized kind, never tool input. */
  z.strictObject({
    type: z.literal("tool"),
    toolCallId: z.string().min(1).max(200),
    status: harnessToolOutcomeSchema.or(z.literal("started")),
    kind: harnessToolActivitySchema,
    artifactRef: artifactReferenceSchema.optional(),
    artifactFailure: artifactFailureSchema.optional(),
    imageFileId: z.uuid().optional(),
    preview: harnessToolPreviewSchema.optional(),
    plan: harnessPlanSchema.optional(),
  }),
  z.strictObject({
    type: z.literal("complete"),
    finishReason: harnessFinishReasonSchema,
    resumeFrom: harnessResumeStateSchema,
    historyOnDisk: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal("compaction-not-needed") }),
  z.strictObject({ type: z.literal("failed"), errorCode: modelGatewayFailureCodeSchema.optional() }),
]);

export type HarnessChildInput = z.infer<typeof harnessChildInputSchema>;
export type HarnessChildOutput = z.infer<typeof harnessChildOutputSchema>;

export async function* readHarnessFrames(input: Readable): AsyncGenerator<unknown> {
  let length = 0;
  let fragments: Buffer[] = [];
  for await (const chunk of input as AsyncIterable<Buffer>) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      const fragment = chunk.subarray(offset, end);
      length += fragment.length;
      if (length > maxFrameBytes) throw new Error("Harness protocol frame is too large");
      if (fragment.length) fragments.push(fragment);
      if (newline === -1) break;
      const data: unknown = JSON.parse(Buffer.concat(fragments, length).toString("utf8"));
      fragments = [];
      length = 0;
      offset = newline + 1;
      yield data;
    }
  }
  if (length !== 0) throw new Error("Harness protocol frame did not terminate");
}

export function writeHarnessFrame(
  output: Writable,
  frame: HarnessChildInput | HarnessChildOutput,
): Promise<void> {
  const line = `${JSON.stringify(frame)}\n`;
  if (Buffer.byteLength(line) > maxFrameBytes) {
    return Promise.reject(new Error("Harness protocol frame is too large"));
  }
  return new Promise((resolve, reject) => {
    output.write(line, (error) => error ? reject(error) : resolve());
  });
}
