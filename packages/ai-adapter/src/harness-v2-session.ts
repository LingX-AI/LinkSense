import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";

import type { HarnessV2 } from "@ai-sdk/harness";
import type { BuiltinToolApprovalPolicy, HarnessAgent, HarnessAgentNonDurableCheckpoint } from "@ai-sdk/harness/agent";
import type { ToolSet } from "@ai-sdk/provider-utils";
import { coreMcpServerKey, modelContextWindowSchema, modelIdentifierSchema, reasoningEffortSchema, type AiHarnessKind, type HarnessToolOutcome } from "@linksense/shared";
import type { FinishReason } from "ai";
import { z } from "zod";

import { harnessToolResult, isCodexReasoningSummary } from "./harness-events.js";
import type { ArtifactFailureReason } from "@linksense/shared";
import { connectCoreMcpTools } from "./core-mcp-tools.js";
import { readSessionHistory, writeSessionHistory } from "./session-history.js";
import { gitBashPath, type createWorkspaceSandbox } from "./workspace-sandbox.js";

const absolutePath = z.string().refine(isAbsolute);
const mcpServerSchema = z.strictObject({
  [coreMcpServerKey]: z.strictObject({
    command: absolutePath,
    args: z.array(z.string()),
    env: z.record(z.string().min(1), z.string()),
  }),
});
export const sessionConfigurationSchema = z.object({
  sessionId: z.uuid(),
  workspace: absolutePath,
  runtimeHome: absolutePath.optional(),
  nativeHistoryPath: absolutePath.optional(),
  readableAttachmentPaths: z.array(absolutePath).optional(),
  collaborationMode: z.enum(["default", "plan"]).optional(),
  goal: z.strictObject({
    objective: z.string().trim().min(1).max(4_000),
    tokenBudget: z.number().int().positive().safe().nullable().optional(),
  }).optional(),
  gatewayBaseUrl: z.string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u)
    .refine((url) => URL.canParse(url)),
  gatewayToken: z.string().regex(/^[\w-]{43}$/u),
  model: modelIdentifierSchema,
  contextWindow: modelContextWindowSchema.optional(),
  supportsImageInput: z.boolean().optional(),
  maxOutputTokens: modelContextWindowSchema.optional(),
  reasoningEffort: reasoningEffortSchema,
  mcpServers: mcpServerSchema.optional(),
});

type Configuration = z.infer<typeof sessionConfigurationSchema>;
export type SessionInput = Omit<Configuration, "readableAttachmentPaths" | "mcpServers"> & {
  readableAttachmentPaths?: readonly string[];
  mcpServers?: Record<string, unknown>;
  resumeFrom?: unknown;
  signal: AbortSignal;
};

type V2Kind = Exclude<AiHarnessKind, "dsh">;
export type HarnessTurnEvent =
  | { type: "stream-start" }
  | { type: "finish-step" }
  | { type: "text-delta"; id: string; delta: string }
  | { type: "reasoning-start" | "reasoning-end"; id: string }
  | { type: "reasoning-delta"; id: string; delta: string; summary?: true }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown; toolMetadata?: unknown }
  | { type: "tool-result"; toolCallId: string; toolName: string; outcome: HarnessToolOutcome; artifactFailure?: ArtifactFailureReason; imageFileId?: string }
  | { type: "finish"; finishReason: FinishReason; rawFinishReason?: string };

export type HarnessTurn = {
  isResume: boolean;
  stream(input: { prompt: string; abortSignal?: AbortSignal; isOutputLimited?: () => boolean; emit(part: HarnessTurnEvent): void }): Promise<void>;
  steer?: (text: string) => Promise<void>;
  exportCheckpoint(): Promise<{
    type: "resume-session";
    harnessId: V2Kind;
    specificationVersion: "harness-v2";
    data: HarnessAgentNonDurableCheckpoint | { historyOnDisk: true };
  }>;
  close(): Promise<void>;
};

function readableFilePathRules(
  readableAttachmentPaths: readonly string[],
): Array<{ path: `/${string}`; status: "approved" }> {
  return Array.from(new Set(readableAttachmentPaths), (nativePath) => {
    const path = process.platform === "win32" ? gitBashPath(nativePath) : nativePath;
    if (!path.startsWith("/") || path.includes("\0")) {
      throw new Error("Invalid planning readable path");
    }
    return {
      path: path.replace(/[\\*?\[\]]/gu, "\\$&") as `/${string}`,
      status: "approved" as const,
    };
  });
}

function planningBuiltinToolApprovalPolicy(
  readableAttachmentPaths: readonly string[] = [],
): BuiltinToolApprovalPolicy {
  return {
    status: "denied",
    overrides: {
      fileReads: {
        status: "denied",
        rules: [
          { path: "$WORKDIR/**", status: "approved" },
          ...readableFilePathRules(readableAttachmentPaths),
        ],
      },
    },
  };
}

function attachedReadonlyBuiltinToolApprovalPolicy(
  readableAttachmentPaths: readonly string[],
): BuiltinToolApprovalPolicy {
  return {
    status: "approved",
    overrides: {
      fileReads: {
        status: "denied",
        rules: [
          { path: "$WORKDIR/**", status: "approved" },
          ...readableFilePathRules(readableAttachmentPaths),
        ],
      },
      fileEdits: {
        status: "denied",
        rules: [{ path: "$WORKDIR/**", status: "approved" }],
      },
    },
  };
}

/**
 * Builds the per-turn builtin approval policy shared by durable agent
 * factories. Codex fences attachment writes differently from the other
 * adapters because its native shell can otherwise reach a writable parent
 * directory; planning turns deny writes for every adapter.
 */
export async function durableBuiltinToolApprovalPolicy(options: {
  planning: boolean;
  readableAttachmentPaths?: readonly string[] | undefined;
  denied?: boolean | undefined;
  codex?: boolean | undefined;
}): Promise<BuiltinToolApprovalPolicy> {
  const attachments = options.readableAttachmentPaths ?? [];
  if (options.denied || options.planning) {
    if (options.codex || options.denied) return { status: "denied" };
    return planningBuiltinToolApprovalPolicy(attachments);
  }
  if (options.codex) {
    return attachments.length > 0
      ? {
          status: "denied",
          overrides: {
            fileEdits: {
              status: "denied",
              rules: [{ path: "$WORKDIR/**", status: "approved" }],
            },
          },
        }
      : { status: "approved" };
  }
  return attachments.length > 0
    ? attachedReadonlyBuiltinToolApprovalPolicy(attachments)
    : { status: "approved" };
}

export async function openHarnessV2Session(options: {
  harnessId: V2Kind;
  configuration: Configuration;
  input: SessionInput;
  sandbox: ReturnType<typeof createWorkspaceSandbox>;
  transcriptDir?: string | undefined;
  approvalPolicy?: BuiltinToolApprovalPolicy;
  createAgent(tools: ToolSet, approval: BuiltinToolApprovalPolicy): HarnessAgent<HarnessV2, ToolSet>;
  onClose?: () => void;
}): Promise<{ session: HarnessTurn; model: string }> {
  const { harnessId, configuration, input, sandbox, transcriptDir } = options;
  const { sessionId, model, nativeHistoryPath, readableAttachmentPaths, mcpServers } = configuration;
  const planning = configuration.collaborationMode === "plan";
  let mcp: Awaited<ReturnType<typeof connectCoreMcpTools>> | undefined;
  let cleanup: Promise<void> | undefined;
  const close = () => {
    cleanup ??= (async () => {
      options.onClose?.();
      await Promise.all([mcp?.close(), sandbox.stop()]);
    })();
    return cleanup;
  };
  try {
    const resumeFrom = await readSessionHistory(input.resumeFrom, harnessId, nativeHistoryPath, transcriptDir);
    // Checkpoint mode runs locally. Durable sessions already receive paths validated by the Worker.
    const attachments = readableAttachmentPaths && options.approvalPolicy === undefined
      ? [...readableAttachmentPaths, ...await Promise.all(readableAttachmentPaths.map(path => realpath(path)))]
      : [];
    const approval = options.approvalPolicy ?? (planning
      ? planningBuiltinToolApprovalPolicy(attachments)
      : attachments.length
        ? attachedReadonlyBuiltinToolApprovalPolicy(attachments)
        : { status: "approved" as const });
    if (mcpServers) {
      mcp = await connectCoreMcpTools({
        sessionId, workspace: configuration.workspace,
        server: mcpServers[coreMcpServerKey], signal: input.signal,
      });
    }
    const agent = options.createAgent(mcp?.tools ?? {}, approval);
    const session = await agent.createSession({
      sessionId, sandboxId: sessionId, sandboxSession: sandbox,
      ...(resumeFrom === undefined ? {} : { resumeFrom }),
    });
    input.signal.throwIfAborted();
    let state: "idle" | "running" | "finished" | "closed" = "idle";
    let cancellation: Promise<void> | undefined;
    const cancel = () => {
      cancellation ??= Promise.resolve(agent.cancel({ session })).then(() => undefined).catch(() => undefined);
      return cancellation;
    };
    return {
      model,
      session: {
        isResume: resumeFrom !== undefined,
        ...(!planning && !configuration.goal && harnessId !== "claude" ? {
          async steer(text: string) {
            if (state !== "running") throw new Error("No active turn");
            await agent.steer({ session, prompt: text });
          },
        } : {}),
        async stream({ prompt, abortSignal, emit, isOutputLimited }) {
          if (state !== "idle" || !prompt) throw new Error("Expected one non-empty prompt");
          const signal = abortSignal ? AbortSignal.any([input.signal, abortSignal]) : input.signal;
          signal.throwIfAborted();
          state = "running";
          signal.addEventListener("abort", cancel, { once: true });
          try {
            const result = await agent.stream({ session, prompt, abortSignal: signal });
            emit({ type: "stream-start" });
            let finishReason: FinishReason | undefined;
            let rawFinishReason: string | undefined;
            for await (const part of result.fullStream) {
              signal.throwIfAborted();
              switch (part.type) {
                case "finish-step":
                  emit({ type: "finish-step" });
                  break;
                case "reasoning-start":
                case "reasoning-end":
                  emit({ type: part.type, id: part.id });
                  break;
                case "reasoning-delta":
                  if (part.text) emit({
                    type: part.type, id: part.id, delta: part.text,
                    ...(harnessId === "codex" && isCodexReasoningSummary(part.providerMetadata) ? { summary: true } : {}),
                  });
                  break;
                case "text-delta":
                  if (part.text) emit({ type: "text-delta", id: part.id, delta: part.text });
                  break;
                case "tool-call":
                  emit({
                    type: "tool-call", toolCallId: part.toolCallId, toolName: part.toolName,
                    input: part.input, ...("toolMetadata" in part ? { toolMetadata: part.toolMetadata } : {}),
                  });
                  break;
                case "tool-result":
                case "tool-error":
                case "tool-output-denied": {
                  const result = harnessToolResult(part);
                  if (result) emit({ type: "tool-result", toolCallId: part.toolCallId, toolName: part.toolName, ...result });
                  break;
                }
                case "tool-approval-request":
                  if (!part.isAutomatic) throw new Error("Interactive tool approval is unsupported");
                  break;
                case "error":
                  throw part.error instanceof Error ? part.error : new Error("Harness stream failed", { cause: part.error });
                case "abort":
                  throw new Error("Harness turn aborted");
                case "finish":
                  finishReason = part.finishReason;
                  rawFinishReason = "rawFinishReason" in part && typeof part.rawFinishReason === "string" ? part.rawFinishReason : undefined;
                  break;
              }
            }
            signal.throwIfAborted();
            if (!finishReason || finishReason === "error") throw new Error("Incomplete harness turn");
            emit({ type: "finish", finishReason, ...(rawFinishReason ? { rawFinishReason } : {}) });
            state = "finished";
          } catch (error) {
            if (signal.aborted || !isOutputLimited?.()) throw error;
            // Some native drivers reject on exhausted output. Only their
            // own exportCheckpoint can establish a valid resume point.
            emit({ type: "finish", finishReason: "error" });
            state = "finished";
          } finally {
            signal.removeEventListener("abort", cancel);
          }
        },
        async exportCheckpoint() {
          if (state !== "finished") throw new Error("No completed harness turn");
          state = "closed";
          try {
            const checkpoint = await agent.exportCheckpoint({ session, evict: true });
            if (nativeHistoryPath) await writeSessionHistory(nativeHistoryPath, checkpoint, transcriptDir);
            return {
              type: "resume-session", harnessId, specificationVersion: "harness-v2",
              data: nativeHistoryPath ? { historyOnDisk: true } : checkpoint,
            };
          } finally {
            await close();
          }
        },
        async close() {
          if (state === "running") await cancel();
          state = "closed";
          await close();
        },
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
