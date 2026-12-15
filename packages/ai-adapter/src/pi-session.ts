import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  HarnessCapabilityUnsupportedError,
  type HarnessV1ResumeSessionState,
  type HarnessV1Session,
  type HarnessV1StartOptions,
} from "@ai-sdk/harness";
import {
  modelContextWindowSchema,
  modelIdentifierSchema,
  reasoningEffortSchema,
  type ReasoningEffort,
} from "@linksense/shared";
import { z } from "zod";

import { createPi } from "@ai-sdk/harness-pi";
import { createWorkspaceSandbox } from "./workspace-sandbox.js";

type OpenPiSessionInput = {
  sessionId: string;
  workspace: string;
  nativeHistoryPath?: string;
  readableAttachmentPaths?: readonly string[];
  collaborationMode?: "default" | "plan";
  goal?: { objective: string; tokenBudget?: number | null };
  gatewayBaseUrl: string;
  gatewayToken: string;
  model: string;
  contextWindow?: number;
  reasoningEffort: ReasoningEffort;
  /**
   * Pi-native MCP server definitions, keyed by server name. LinkSense passes
   * its core business-tool server here; tools are named `mcp__<server>__<tool>`.
   */
  mcpServers?: Record<string, unknown>;
  resumeFrom?: HarnessV1ResumeSessionState;
  signal: AbortSignal;
};

const piSessionConfigurationSchema = z.object({
  sessionId: z.uuid(),
  workspace: z.string().refine(isAbsolute),
  nativeHistoryPath: z.string().refine(isAbsolute).optional(),
  readableAttachmentPaths: z.array(z.string().refine(isAbsolute)).optional(),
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
  reasoningEffort: reasoningEffortSchema,
});

const piResumeSchema = z.strictObject({
  type: z.literal("resume-session"),
  harnessId: z.literal("pi"),
  specificationVersion: z.literal("harness-v1"),
  data: z.json(),
});

const piCompletedJournalSchema = z.strictObject({
  entries: z.tuple([z.object({ type: z.literal("session"), id: z.string() })], z.unknown()),
});
const piCompactionEntrySchema = z.object({
  type: z.literal("compaction"),
  summary: z.string().trim().min(1),
  firstKeptEntryId: z.string().min(1),
});
const piDiskHistorySchema = z.strictObject({
  sessionId: z.uuid(),
  historyOnDisk: z.literal(true),
});

// Pi 1.10 reports these two pre-inference outcomes as plain Errors. Match
// only its exact messages, never a gateway error or an invalid summary.
export function isPiCompactionNotNeeded(error: unknown): boolean {
  return error instanceof Error && (
    error.message === "Nothing to compact (session too small)" || error.message === "Already compacted"
  );
}

export async function openPiSession(
  input: OpenPiSessionInput,
): Promise<{ session: HarnessV1Session; model: string }> {
  input.signal.throwIfAborted();
  const parsed = piSessionConfigurationSchema.safeParse(input);
  if (!parsed.success || parsed.data.model !== input.model) {
    throw new Error("Invalid Pi session configuration");
  }
  const { sessionId, workspace, nativeHistoryPath, readableAttachmentPaths, gatewayBaseUrl, gatewayToken, model, contextWindow, reasoningEffort } = parsed.data;
  if (reasoningEffort === "ultra") {
    throw unsupported("Pi does not support the ultra reasoning level");
  }

  const planning = parsed.data.collaborationMode === "plan";
  if (planning && parsed.data.goal) throw unsupported("A Pi planning turn cannot execute a goal");

  const harness = createPi({
    auth: {},
    reattachInProcess: false,
    thinkingLevel: reasoningEffort,
    ...(planning || readableAttachmentPaths?.length
      ? {
          fileToolPathPolicy: {
            readableRoots: readableAttachmentPaths ?? [],
            // Pi additionally allows this global skill root by default.
            ...(planning ? { deniedRoots: [join(homedir(), ".agents", "skills")] } : {}),
          },
        }
      : {}),
    ...(input.mcpServers === undefined
      ? {}
      : {
          // Match Codex's core tool budget: human-blocking calls (forms and
          // confirmations) wait on the turn's cancellation, not a client timer.
          mcpServers: Object.fromEntries(Object.entries(input.mcpServers).map(
            ([name, server]) => [name, withPiCoreToolTimeout(server)],
          )),
        }),
    providers: {
      linksense: {
        baseUrl: gatewayBaseUrl,
        api: "openai-responses",
        apiKey: gatewayToken,
        models: [{
          id: model,
          name: model,
          reasoning: true,
          thinkingLevelMap: { xhigh: "xhigh", max: "max" },
          input: ["text"],
          // The programmatic registration requires fields that models.json defaults.
          contextWindow: contextWindow ?? 128_000,
          maxTokens: 16_384,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }],
      },
    },
  });
  let resumeFrom: HarnessV1ResumeSessionState | undefined;
  if (input.resumeFrom !== undefined) {
    const envelope = piResumeSchema.safeParse(input.resumeFrom);
    if (!envelope.success) throw new Error("Invalid Pi resume state");
    const receipt = piDiskHistorySchema.safeParse(envelope.data.data);
    let history = envelope.data.data;
    if (receipt.success) {
      if (receipt.data.sessionId !== sessionId || !nativeHistoryPath) throw new Error("Invalid Pi resume state");
      history = z.json().parse(JSON.parse(await readFile(nativeHistoryPath, "utf8")));
    }
    const journal = piCompletedJournalSchema.safeParse(history);
    const schema = harness.lifecycleStateSchema;
    if (
      !journal.success ||
      journal.data.entries[0].id !== sessionId ||
      !schema ||
      !("~standard" in schema) ||
      (await schema["~standard"].validate(history)).issues !== undefined
    ) {
      throw new Error("Invalid Pi resume state");
    }
    resumeFrom = { ...envelope.data, data: history };
  }
  input.signal.throwIfAborted();
  // Remove write-capable tools entirely. Permission mode alone could still
  // open an approval channel during a read-only planning turn.
  const start: HarnessV1StartOptions = {
    sessionId,
    sessionWorkDir: workspace,
    sandboxSession: createWorkspaceSandbox(workspace),
    permissionMode: planning ? "allow-reads" : "allow-all",
    ...(planning ? {
      builtinToolFiltering: { mode: "allow", toolNames: ["read", "grep", "glob", "ls"] },
    } : {}),
    abortSignal: input.signal,
    ...(resumeFrom === undefined ? {} : { resumeFrom }),
  };
  const session = await harness.doStart(start);
  if (input.signal.aborted) {
    await session.doDestroy();
    input.signal.throwIfAborted();
  }

  const scopedModel = `linksense/${model}`;
  let operation: "prompt" | "compact" | undefined;
  const rejectContinuation = async (): Promise<never> => {
    throw unsupported("Continuing an unfinished Pi turn is not supported");
  };
  return {
    model: scopedModel,
    session: {
      ...session,
      async doPromptTurn(options) {
        if (operation === "compact") throw unsupported("A Pi compaction cannot run a prompt");
        if (planning && (options.skills.length || options.tools.length)) {
          throw unsupported("A Pi planning turn cannot inject tools or skills");
        }
        if (options.model !== undefined && options.model !== scopedModel) {
          throw unsupported("Pi session only accepts the authorized model");
        }
        const signal = options.abortSignal
          ? AbortSignal.any([input.signal, options.abortSignal])
          : input.signal;
        signal.throwIfAborted();
        operation = "prompt";
        const control = await session.doPromptTurn({ ...options, model: scopedModel, abortSignal: signal });
        if (planning || parsed.data.goal) {
          const { submitUserMessage: _steer, ...unsteerable } = control;
          return unsteerable;
        }
        return control;
      },
      async doStop() {
        const checkpoint = await session.doStop();
        if (operation === "compact") {
          // Native compact() can resolve with an empty model response. Keep
          // the previous journal intact if there is no usable checkpoint.
          const journal = piCompletedJournalSchema.safeParse(checkpoint.data);
          if (!journal.success || journal.data.entries[0].id !== sessionId ||
              !piCompactionEntrySchema.safeParse(journal.data.entries.at(-1)).success) {
            throw new Error("Pi compaction did not produce a valid summary");
          }
        }
        if (!nativeHistoryPath) return checkpoint;
        // Keep the full native journal in the runtime's private file. The
        // Runner persists it atomically with the receipt once the turn settles.
        await writeFile(nativeHistoryPath, JSON.stringify(checkpoint.data), { mode: 0o600 });
        return { ...checkpoint, data: { sessionId, historyOnDisk: true } };
      },
      doContinueTurn: rejectContinuation,
      doSuspendTurn: rejectContinuation,
      async doCompact(customInstructions) {
        // Native Pi aborts any active prompt before compacting. Only a new
        // session restored from a completed journal may perform this operation.
        if (!resumeFrom || operation || planning || parsed.data.goal) {
          throw unsupported("Pi compaction requires an idle, resumed session");
        }
        input.signal.throwIfAborted();
        operation = "compact";
        await session.doCompact(customInstructions);
        input.signal.throwIfAborted();
      },
    },
  };
}

function unsupported(message: string): HarnessCapabilityUnsupportedError {
  return new HarnessCapabilityUnsupportedError({ harnessId: "pi", message });
}

/**
 * Human-blocking core tools (forms, confirmations) wait on the turn's
 * cancellation, matching Codex's effectively unbounded core tool timeout.
 * Pi measures its per-request budget in seconds, but its timer must stay
 * within Node's 32-bit millisecond range: 24 days is effectively unbounded
 * for a turn, which the caller's abort signal ends.
 */
function withPiCoreToolTimeout(server: unknown): unknown {
  if (typeof server !== "object" || server === null || Array.isArray(server)) return server;
  return { ...server, timeout: 24 * 24 * 60 * 60 };
}
