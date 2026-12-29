import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";

import type { HarnessV2, HarnessV2Skill } from "@ai-sdk/harness";
import type { BuiltinToolApprovalPolicy, HarnessAgent, HarnessAgentNonDurableCheckpoint } from "@ai-sdk/harness/agent";
import type { ModelMessage, ToolApprovalResponse, ToolSet } from "@ai-sdk/provider-utils";
import { aiHarnessCapabilities, modelContextWindowSchema, modelIdentifierSchema, reasoningEffortSchema, type AiHarnessKind, type ArtifactFailureReason, type ArtifactReference, type HarnessPlan, type HarnessToolOutcome, type HarnessToolPreview } from "@linksense/shared";
import type { FinishReason } from "ai";
import { z } from "zod";

import { connectHarnessMcpTools } from "./core-mcp-tools.js";
import { harnessToolResult, isCodexReasoningSummary } from "./harness-events.js";
import { readSessionHistory, writeSessionHistory } from "./session-history.js";
import { gitBashPath, type createWorkspaceSandbox, type DevServerObserver, type WorkspaceFileChange } from "./workspace-sandbox.js";

export const harnessReasoningEffortSchema = reasoningEffortSchema.or(z.literal("none"));

const absolutePath = z.string().refine(isAbsolute);
const tokenCount = z.int().nonnegative();
const inputTokensSchema = z.union([
  tokenCount,
  z.object({
    total: tokenCount.optional(),
    noCache: tokenCount.optional(),
    cacheRead: tokenCount.optional(),
    cacheWrite: tokenCount.optional(),
  }).partial(),
]);
const outputTokensSchema = z.union([
  tokenCount,
  z.object({ total: tokenCount.optional(), reasoning: tokenCount.optional() }),
]);
const stepUsageSchema = z.object({
  inputTokens: inputTokensSchema.optional(),
  outputTokens: outputTokensSchema.optional(),
  cachedInputTokens: tokenCount.optional(),
  inputTokenDetails: z.object({
    cacheReadTokens: tokenCount.optional(),
    cacheWriteTokens: tokenCount.optional(),
  }).partial().optional(),
  outputTokenDetails: z.object({ reasoningTokens: tokenCount.optional() }).optional(),
  raw: z.object({ totalTokens: tokenCount.optional() }).optional().catch(undefined),
}).partial();

function stepUsageEvent(
  usage: unknown, harnessId: V2Kind,
): Extract<HarnessTurnEvent, { type: "usage" }> | null {
  const parsed = stepUsageSchema.safeParse(usage);
  if (!parsed.success) return null;
  const value = parsed.data;
  // Older harness streams summarize input as an object with total/cache counts.
  const detail = typeof value.inputTokens === "object" ? value.inputTokens : undefined;
  const input = typeof value.inputTokens === "number" ? value.inputTokens : detail?.total;
  const output = typeof value.outputTokens === "number" ? value.outputTokens : value.outputTokens?.total;
  const cached = value.inputTokenDetails?.cacheReadTokens ?? value.cachedInputTokens ?? detail?.cacheRead;
  const cacheWrite = value.inputTokenDetails?.cacheWriteTokens ?? detail?.cacheWrite;
  const reasoning = value.outputTokenDetails?.reasoningTokens ??
    (typeof value.outputTokens === "object" ? value.outputTokens.reasoning : undefined);
  // Codex's raw data is the native `last` usage, including its total.
  const requestTotal = harnessId === "codex" ? value.raw?.totalTokens : undefined;
  if (input === undefined && output === undefined && cached === undefined && cacheWrite === undefined) return null;
  return {
    type: "usage",
    ...(input === undefined ? {} : { inputTokens: input }),
    ...(output === undefined ? {} : { outputTokens: output }),
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    ...(reasoning === undefined ? {} : { reasoningOutputTokens: reasoning }),
    ...(requestTotal === undefined ? {} : { requestTotalTokens: requestTotal }),
  };
}
const mcpStdioServerSchema = z.strictObject({
  // Personal MCP commands may rely on the runner's sanitized PATH (for example "node").
  command: z.string().min(1).max(512),
  args: z.array(z.string()),
  env: z.record(z.string().min(1), z.string()),
});
const mcpHttpServerSchema = z.strictObject({
  url: z.string().url().max(2_048),
  headers: z.record(z.string().min(1), z.string()).optional(),
});
const mcpServerSchema = z.record(
  z.string().min(1).max(160),
  z.union([mcpStdioServerSchema, mcpHttpServerSchema]),
);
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
  reasoningEffort: harnessReasoningEffortSchema.optional(),
  mcpServers: mcpServerSchema.optional(),
});

type Configuration = z.infer<typeof sessionConfigurationSchema>;
export type SessionInput = Omit<Configuration, "readableAttachmentPaths" | "mcpServers"> & {
  readableAttachmentPaths?: readonly string[];
  mcpServers?: Record<string, unknown>;
  resumeFrom?: unknown;
  host?: {
    tools: ToolSet;
    skills?: readonly HarnessV2Skill[];
    policy?: BuiltinToolApprovalPolicy;
    imageInput: boolean;
    environment: Readonly<Record<string, string>>;
    bashPath?: string;
    approve: (tool: HarnessToolApproval, signal: AbortSignal) => Promise<boolean>;
    devServer?: DevServerObserver;
  };
  signal: AbortSignal;
};

export type HarnessPrompt = string | ModelMessage[];
export type HarnessToolApproval = { toolCallId: string; toolName: string; input?: unknown };

type V2Kind = Exclude<AiHarnessKind, "dsh">;

// Canonical metadata may contain paths, command lines and URLs. Only project its kind.
const builtinMetadata = z.object({
  providerExecuted: z.literal(true),
  toolMetadata: z.object({ canonicalTool: z.object({ kind: z.string() }) }),
});

function toolIdentity(part: { toolCallId: string; toolName: string }) {
  const kind = builtinMetadata.safeParse(part).data?.toolMetadata.canonicalTool.kind;
  return { toolCallId: part.toolCallId, toolName: part.toolName, ...(kind && { canonicalKind: kind }) };
}

export type HarnessTurnEvent =
  | { type: "stream-start" }
  | { type: "finish-step" }
  | { type: "text-delta"; id: string; delta: string }
  | { type: "reasoning-start" | "reasoning-end"; id: string }
  | { type: "reasoning-delta"; id: string; delta: string; summary?: true }
  | ({ type: "tool-call"; canonicalKind?: string; preview?: HarnessToolPreview; plan?: HarnessPlan; artifactRef?: ArtifactReference } & HarnessToolApproval)
  | { type: "tool-result"; toolCallId: string; toolName: string; canonicalKind?: string; outcome: HarnessToolOutcome; artifactFailure?: ArtifactFailureReason; imageFileId?: string; output?: unknown }
  | { type: "file-change"; toolCallId: string; files: WorkspaceFileChange[] }
  | { type: "compaction"; toolCallId: string }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cachedInputTokens?: number;
      cacheWriteTokens?: number;
      reasoningOutputTokens?: number;
      requestTotalTokens?: number;
    }
  | { type: "context-usage"; usedTokens: number; modelContextWindow: number }
  | { type: "finish"; finishReason: FinishReason; rawFinishReason?: string };

export type HarnessTurn = {
  isResume: boolean;
  stream(input: {
    prompt: HarnessPrompt;
    abortSignal?: AbortSignal;
    isOutputLimited?: () => boolean;
    emit(part: HarnessTurnEvent): void;
    projectToolPreview?(tool: HarnessToolApproval & { toolMetadata?: unknown }): HarnessToolPreview | undefined;
    projectToolPlan?(tool: HarnessToolApproval): HarnessPlan | undefined;
    projectArtifactRef?(tool: HarnessToolApproval): ArtifactReference | undefined;
  }): Promise<void>;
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

export const HARNESS_SHELL_GUIDANCE = [
  "Shell and development-server rules:",
  "- Start long-running servers with a recognized dev-server command (for example `npm run dev`, `pnpm dev`, `vite`, `uvicorn`, or `python -m http.server`). LinkSense detaches these commands as managed development servers.",
  "- Do not mix starting a background server (`command &`) with probing it (`sleep`, `curl`, `wget`) in one shell call. Start the server first, then probe it in a separate short command.",
  "- Always bound network probes with a timeout, for example `curl --max-time 5 --connect-timeout 3 -fsS http://127.0.0.1:3000`. Never run a command that can wait indefinitely.",
].join("\n");

export function mergeHarnessInstructions(instructions?: string): string {
  return instructions?.trim() ? `${instructions.trim()}\n\n${HARNESS_SHELL_GUIDANCE}` : HARNESS_SHELL_GUIDANCE;
}

export async function openHarnessV2Session(options: {
  harnessId: V2Kind;
  configuration: Configuration;
  input: SessionInput;
  sandbox: ReturnType<typeof createWorkspaceSandbox>;
  transcriptDir?: string | undefined;
  approvalPolicy?: BuiltinToolApprovalPolicy;
  createAgent(tools: ToolSet, approval: BuiltinToolApprovalPolicy): HarnessAgent<HarnessV2, ToolSet>;
}): Promise<{ session: HarnessTurn; model: string }> {
  const { harnessId, configuration, input, sandbox, transcriptDir } = options;
  const { sessionId, model, nativeHistoryPath, readableAttachmentPaths, mcpServers } = configuration;
  const planning = configuration.collaborationMode === "plan";
  const mcpConnections: Array<{ close(): Promise<void> }> = [];
  const mcpTools: ToolSet = {};
  let cleanup: Promise<void> | undefined;
  const close = () => cleanup ??= Promise.all([
    ...mcpConnections.map((connection) => connection.close()),
    sandbox.stop(),
  ]).then(() => undefined);
  try {
    const resumeFrom = await readSessionHistory(input.resumeFrom, harnessId, nativeHistoryPath, transcriptDir);
    // Checkpoint mode runs locally. Durable sessions already receive paths validated by the Worker.
    const attachments = readableAttachmentPaths && options.approvalPolicy === undefined
      ? [...readableAttachmentPaths, ...await Promise.all(readableAttachmentPaths.map(path => realpath(path)))]
      : [];
    const approval = input.host?.policy ?? options.approvalPolicy ?? (planning
      ? planningBuiltinToolApprovalPolicy(attachments)
      : attachments.length
        ? attachedReadonlyBuiltinToolApprovalPolicy(attachments)
        : { status: "approved" as const });
    if (mcpServers) {
      for (const [name, server] of Object.entries(mcpServers)) {
        const connection = await connectHarnessMcpTools({
          name, sessionId, workspace: configuration.workspace,
          server: "url" in server
            ? { url: server.url, ...(server.headers === undefined ? {} : { headers: server.headers }) }
            : server,
          signal: input.signal,
        });
        mcpConnections.push(connection);
        Object.assign(mcpTools, connection.tools);
      }
    }
    const agent = options.createAgent({ ...mcpTools, ...input.host?.tools }, approval);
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
        ...(!planning && !configuration.goal && aiHarnessCapabilities(harnessId).steer === "native" ? {
          async steer(text: string) {
            if (state !== "running" || cancellation) throw new Error("No active turn");
            await agent.steer({ session, prompt: text });
          },
        } : {}),
        async stream({ prompt, abortSignal, emit, isOutputLimited, projectToolPreview, projectToolPlan, projectArtifactRef }) {
          if (state !== "idle" || !prompt) throw new Error("Expected one non-empty prompt");
          const signal = abortSignal ? AbortSignal.any([input.signal, abortSignal]) : input.signal;
          signal.throwIfAborted();
          // Session setup can materialize files outside a turn. Only report writes
          // performed by the current tool stream.
          sandbox.drainFileChanges();
          state = "running";
          signal.addEventListener("abort", cancel, { once: true });
          try {
            let nextPrompt = prompt;
            emit({ type: "stream-start" });
            for (;;) {
              const result = await agent.stream({ session, prompt: nextPrompt, abortSignal: signal });
              let finishReason: FinishReason | undefined;
              let rawFinishReason: string | undefined;
              const responses: ToolApprovalResponse[] = [];
              for await (const part of result.fullStream) {
                signal.throwIfAborted();
                // The SDK represents compaction as a synthetic tool pair containing the private summary.
                if ((part.type === "tool-call" || part.type === "tool-result") &&
                    part.providerExecuted && part.toolName === "compaction") {
                  if (part.type === "tool-result") emit({ type: "compaction", toolCallId: part.toolCallId });
                  continue;
                }
                switch (part.type) {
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
                    if (part.text) emit({ type: part.type, id: part.id, delta: part.text });
                    break;
                  case "tool-call": {
                    const preview = projectToolPreview?.(part);
                    const plan = projectToolPlan?.(part);
                    const artifactRef = projectArtifactRef?.(part);
                    emit({
                      type: part.type, ...toolIdentity(part),
                      ...(input.host && { input: part.input }),
                      ...(preview && { preview }),
                      ...(plan && { plan }),
                      ...(artifactRef && { artifactRef }),
                    });
                    break;
                  }
                  case "tool-result":
                  case "tool-error":
                  case "tool-output-denied": {
                    const result = harnessToolResult(part);
                    if (!result) break;
                    emit({
                      type: "tool-result", ...toolIdentity(part), ...result,
                      ...(input.host && part.type === "tool-result" && { output: part.output }),
                    });
                    if (part.type !== "tool-output-denied") {
                      const files = sandbox.drainFileChanges();
                      if (files.length) emit({ type: "file-change", toolCallId: part.toolCallId, files });
                    }
                    break;
                  }
                  case "tool-approval-request":
                    if (!part.isAutomatic) {
                      if (!input.host) throw new Error("Interactive tool approval is unsupported");
                      responses.push({
                        type: "tool-approval-response", approvalId: part.approvalId,
                        approved: await input.host.approve(part.toolCall, signal),
                      });
                    }
                    break;
                  case "error":
                    throw part.error instanceof Error ? part.error : new Error("Harness stream failed", { cause: part.error });
                  case "abort":
                    throw new Error("Harness turn aborted");
                  case "finish-step": {
                    emit({ type: "finish-step" });
                    if (!input.host) break;
                    const usage = stepUsageEvent(part.usage, options.harnessId);
                    if (usage) emit(usage);
                    break;
                  }
                  case "finish":
                    finishReason = part.finishReason;
                    rawFinishReason = "rawFinishReason" in part && typeof part.rawFinishReason === "string"
                      ? part.rawFinishReason
                      : undefined;
                    break;
                }
              }
              signal.throwIfAborted();
              if (!responses.length) {
                if (!finishReason || finishReason === "error") throw new Error(`Incomplete harness turn (finishReason=${finishReason ?? "missing"})`);
                emit({ type: "finish", finishReason, ...(rawFinishReason ? { rawFinishReason } : {}) });
                break;
              }
              // A trailing tool message continues the suspended V2 turn without replaying its prompt.
              nextPrompt = [{ role: "tool", content: responses }];
            }
            state = "finished";
          } catch (error) {
            if (signal.aborted || !isOutputLimited?.()) throw error;
            // Some native drivers reject on exhausted output. Only their
            // own exportCheckpoint can establish a valid resume point.
            emit({ type: "finish", finishReason: "error" });
            state = "finished";
          } finally {
            signal.removeEventListener("abort", cancel);
            if (state === "running") await cancel();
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
