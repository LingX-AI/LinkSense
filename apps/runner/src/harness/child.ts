import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";

import { harnessModelFailure, toolActivityKind } from "@linksense/ai-adapter/harness-events";
import type { HarnessTurnEvent } from "@linksense/ai-adapter";
import {
  aiHarnessCapabilities,
  coreMcpServerKey,
  harnessLimitReasonSchema,
  maxHarnessToolEvents,
  type HarnessFinishReason,
  type HarnessToolActivity,
  type HarnessToolOutcome,
} from "@linksense/shared";

import { harnessPlan } from "./timeline.js";
import { harnessArtifactReference, harnessToolPreview } from "./tool-preview.js";
import {
  harnessChildInputSchema,
  harnessNativeHistoryFile,
  harnessResumeStateSchema,
  harnessTextChunks,
  maxHarnessTextCharacters,
  readHarnessFrames,
  toolCallKey,
  writeHarnessFrame,
  type HarnessChildInput,
  type HarnessChildOutput,
} from "./protocol.js";

const controller = new AbortController();
const signal = controller.signal;
const output = createWriteStream("", { fd: 3, autoClose: false });
output.on("error", () => controller.abort());
type Command = Extract<HarnessChildInput, { type: "prompt" | "compact" }>;
let acceptCommand: (command?: Command) => void = () => undefined;
const commandReady = new Promise<Command | undefined>((resolve) => { acceptCommand = resolve; });
let submitSteer: ((text: string) => PromiseLike<void>) | undefined;
let streaming = false;
let outputLimited = false;
let promptEnded = false;
const frames = readHarnessFrames(Readable.from(process.stdin));
const abortOnSignal = () => controller.abort();
process.on("SIGTERM", abortOnSignal);

try {
  const first = harnessChildInputSchema.parse((await frames.next()).value);
  if (first.type !== "open") throw new Error("Unexpected first harness frame");
  const {
    harness, contextWindow, maxOutputTokens, resumeFrom, bootstrapDir, startupProbe, toolEnvironment,
    readableAttachmentPaths, collaborationMode, goal, disableBuiltinTools, validateWorkDirSkills,
    instructions, modelAutoCompactTokenLimit, mcpServers: personalMcpServers, ...configuration
  } = first;
  void (async () => {
    let started = false;
    for await (const raw of frames) {
      const message = harnessChildInputSchema.parse(raw);
      if (startupProbe) throw new Error("Unexpected probe command");
      if (!started && (message.type === "prompt" || message.type === "compact")) {
        started = true;
        acceptCommand(message);
        continue;
      }
      if (started && message.type === "output-limit") {
        outputLimited = message.active;
        continue;
      }
      if (
        message.type !== "steer" ||
        !started ||
        aiHarnessCapabilities(harness).steer !== "native" ||
        collaborationMode === "plan" ||
        goal
      ) {
        throw new Error("Unexpected harness command");
      }
      // Alternative harnesses create their runtime asynchronously. The control alone is not
      // evidence of an active session, and it can outlive its native turn.
      let status: "succeeded" | "failed" | "uncertain" = "failed";
      if (streaming && submitSteer && !signal.aborted) {
        try {
          await submitSteer(message.text);
          status = streaming && !signal.aborted ? "succeeded" : "uncertain";
        } catch {
          status = streaming && !signal.aborted ? "failed" : "uncertain";
        }
      }
      // The checkpoint frame must always be last. A dispatch overtaken by
      // the end of the turn has no trustworthy acknowledgement.
      if (!promptEnded) {
        await writeHarnessFrame(output, { type: "steer-result", operationId: message.operationId, status });
      }
    }
    // This also closes inference when the worker process is killed.
    controller.abort();
  })().catch(() => controller.abort());

  const sessionInput = {
    ...configuration,
    ...(collaborationMode === undefined ? {} : { collaborationMode }),
    ...(goal === undefined ? {} : {
      goal: {
        objective: goal.objective,
        ...(goal.tokenBudget === undefined ? {} : { tokenBudget: goal.tokenBudget }),
      },
    }),
    ...(readableAttachmentPaths === undefined ? {} : { readableAttachmentPaths }),
    ...(startupProbe ? {} : { nativeHistoryPath: join(configuration.runtimeHome, harnessNativeHistoryFile) }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(resumeFrom === undefined ? {} : { resumeFrom }),
    signal,
  };
  if (harness === "dsh" && !bootstrapDir) throw new Error("Missing DSH bootstrap");
  const coreMcpServers = configuration.coreMcpServer === undefined
    ? undefined
    : {
        [coreMcpServerKey]: {
          command: configuration.coreMcpServer.command,
          args: configuration.coreMcpServer.args,
          env: configuration.coreMcpServer.env,
        },
      };
  const mcpServers = {
    ...(coreMcpServers ?? {}),
    ...(personalMcpServers ?? {}),
  };
  const options = {
    ...sessionInput,
    ...(Object.keys(mcpServers).length === 0 ? {} : { mcpServers }),
  };
  const open = async () => {
    switch (harness) {
      case "codex": {
        const { openCodexSession } = await import("@linksense/ai-adapter/codex-session");
        return openCodexSession({
          ...options,
          ...(disableBuiltinTools === undefined ? {} : { disableBuiltinTools }),
          ...(validateWorkDirSkills === undefined ? {} : { validateWorkDirSkills }),
          ...(instructions === undefined ? {} : { instructions }),
          ...(modelAutoCompactTokenLimit === undefined ? {} : { modelAutoCompactTokenLimit }),
          ...(toolEnvironment && { toolEnvironment: {
            PATH: toolEnvironment.PATH,
            ...(toolEnvironment.BASH_ENV && { BASH_ENV: toolEnvironment.BASH_ENV }),
          } }),
        });
      }
      case "pi":
        return (await import("@linksense/ai-adapter/pi-session")).openPiSession(options);
      case "ai-sdk":
        return (await import("@linksense/ai-adapter/ai-sdk-session")).openAiSdkSession(options);
      case "claude":
        return (await import("@linksense/ai-adapter/claude-session")).openClaudeSession(options);
      case "dsh": {
        const { openDshTurn } = await import("@linksense/ai-adapter/dsh-session");
        return openDshTurn({
          ...options,
          bootstrapDir: bootstrapDir ?? "",
          ...(toolEnvironment && { toolEnvironment }),
        });
      }
    }
  };
  const { session } = await open();
  if (startupProbe) {
    // A rejected probe destruction is reported as-is; retrying it would mask
    // the first failure and attempt to destroy the same session twice.
    await session.close();
    signal.throwIfAborted();
    await writeHarnessFrame(output, { type: "ready" });
  } else {
    let stopped = false;
    try {
      signal.throwIfAborted();
      await writeHarnessFrame(output, { type: "ready" });
      const onAbort = () => acceptCommand();
      signal.addEventListener("abort", onAbort, { once: true });
      let command: Command | undefined;
      try {
        if (signal.aborted) onAbort();
        command = await commandReady;
        signal.throwIfAborted();
        if (!command) throw new Error("Missing harness command");
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      let pendingWrites = Promise.resolve();
      let pendingCharacters = 0;
      let textCharacters = 0;
      let finishReason: HarnessFinishReason | undefined;
      let failed = false;
      let toolEvents = 0;
      const reportTool = (
        toolCallId: string,
        status: "started" | HarnessToolOutcome,
        kind: HarnessToolActivity,
        details: Pick<Extract<HarnessChildOutput, { type: "tool" }>, "preview" | "plan" | "artifactRef" | "artifactFailure" | "imageFileId">,
      ) => {
        if (++toolEvents > maxHarnessToolEvents) {
          failed = true;
          controller.abort();
          return;
        }
        pendingWrites = pendingWrites.then(() => writeHarnessFrame(output, {
          type: "tool", toolCallId: toolCallKey(toolCallId), status, kind, ...details,
        })).catch(() => {
          failed = true;
          controller.abort();
        });
      };
      const emit = (part: HarnessTurnEvent) => {
        if (part.type === "stream-start") {
          streaming = true;
        } else if (part.type === "reasoning-start" || part.type === "reasoning-end" || part.type === "finish-step") {
          pendingWrites = pendingWrites.then(() => writeHarnessFrame(output, part.type === "reasoning-start"
            ? { type: "reasoning", delta: "", id: toolCallKey(part.id) }
            : { type: part.type })).catch(() => {
            failed = true;
            controller.abort();
          });
        } else if ((part.type === "text-delta" || part.type === "reasoning-delta") && !signal.aborted && !failed) {
          const delta = part.delta;
          if (delta.length === 0) return;
          if (part.type === "text-delta") textCharacters += delta.length;
          pendingCharacters += delta.length;
          if (textCharacters > maxHarnessTextCharacters || pendingCharacters > 256 * 1024) {
            failed = true;
            controller.abort();
            return;
          }
          for (const chunk of harnessTextChunks(delta)) {
            pendingWrites = pendingWrites.then(async () => {
              await writeHarnessFrame(output, {
                type: part.type === "text-delta" ? "text" : "reasoning", delta: chunk, id: toolCallKey(part.id),
                ...(part.type === "reasoning-delta" && part.summary ? { summary: true } : {}),
              });
              pendingCharacters -= chunk.length;
            }).catch(() => {
              failed = true;
              controller.abort();
            });
          }
        } else if (part.type === "finish") {
          streaming = false;
          // A sealed native session is resumable even if the answer was cut off.
          // Only the parent can settle it against the final gateway response.
          finishReason = harnessLimitReasonSchema.safeParse(part.rawFinishReason).data ??
            (part.finishReason === "stop" || part.finishReason === "length" ||
              (part.finishReason === "error" && outputLimited) ? part.finishReason : undefined);
        } else if (part.type === "tool-call") {
          reportTool(part.toolCallId, "started", toolActivityKind(part.toolName, part.canonicalKind), {
            preview: part.preview, plan: part.plan, artifactRef: part.artifactRef,
          });
        } else if (part.type === "tool-result") {
          reportTool(part.toolCallId, part.outcome, toolActivityKind(part.toolName, part.canonicalKind), {
            artifactFailure: part.artifactFailure, imageFileId: part.imageFileId,
          });
        }
      };
      if (command.type === "compact") throw new Error("Harness compaction is not supported");
      submitSteer = session.steer;
      try {
        const context = { workspace: configuration.workspace, codexHome: configuration.runtimeHome };
        await session.stream({
          prompt: command.text,
          emit,
          isOutputLimited: () => outputLimited,
          projectToolPreview: (part) => harnessToolPreview(part, context),
          projectToolPlan: (part) => harnessPlan(part, context),
          projectArtifactRef: (part) => harnessArtifactReference(configuration.sessionId, part, context),
        });
      } finally {
        streaming = false;
        promptEnded = true;
        submitSteer = undefined;
      }
      await pendingWrites;
      signal.throwIfAborted();
      if (!finishReason || failed) throw new Error("Harness turn did not complete");
      const checkpoint = harnessResumeStateSchema.parse(await session.exportCheckpoint());
      stopped = true;
      const result: HarnessChildOutput = {
        type: "complete",
        finishReason,
        resumeFrom: checkpoint,
        historyOnDisk: true,
      };
      signal.throwIfAborted();
      await writeHarnessFrame(output, result);
    } finally {
      if (!stopped) await session.close();
    }
  }
} catch (error) {
  // Only the stable, redacted outcome is allowed through the child pipe.
  const result: HarnessChildOutput = { type: "failed", errorCode: harnessModelFailure(error) };
  await writeHarnessFrame(output, result).catch(() => undefined);
} finally {
  process.stdin.destroy();
  process.off("SIGTERM", abortOnSignal);
  output.end();
}
