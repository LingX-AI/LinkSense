import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { HarnessTurnEvent } from "@linksense/ai-adapter";
import {
  aiHarnessCapabilities,
  coreMcpServerKey,
  harnessToolActivityKind,
  type HarnessToolActivityKind,
} from "@linksense/shared";

import {
  harnessChildInputSchema,
  harnessNativeHistoryFile,
  harnessResumeStateSchema,
  maxHarnessDeltaCharacters,
  maxHarnessToolEvents,
  maxHarnessTextCharacters,
  readHarnessFrames,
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
let promptEnded = false;
const frames = readHarnessFrames(Readable.from(process.stdin));
const abortOnSignal = () => controller.abort();
process.on("SIGTERM", abortOnSignal);

try {
  const first = harnessChildInputSchema.parse((await frames.next()).value);
  if (first.type !== "open") throw new Error("Unexpected first harness frame");
  const {
    harness, contextWindow, resumeFrom, bootstrapDir, startupProbe, toolEnvironment,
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
      let finished = false;
      let failed = false;
      let toolEvents = 0;
      const reportTool = (
        toolCallId: string,
        status: "started" | "completed" | "failed",
        kind: HarnessToolActivityKind,
      ) => {
        if (++toolEvents > maxHarnessToolEvents) {
          failed = true;
          controller.abort();
          return;
        }
        pendingWrites = pendingWrites.then(() => writeHarnessFrame(output, {
          type: "tool", toolCallId: toolCallId.slice(0, 200), status, kind,
        })).catch(() => {
          failed = true;
          controller.abort();
        });
      };
      const emit = (part: HarnessTurnEvent) => {
        if (part.type === "stream-start") {
          streaming = true;
        } else if (part.type === "text-delta" && !signal.aborted && !failed) {
          const delta = part.delta;
          if (delta.length === 0) return;
          textCharacters += delta.length;
          pendingCharacters += delta.length;
          if (textCharacters > maxHarnessTextCharacters || pendingCharacters > 256 * 1024) {
            failed = true;
            controller.abort();
            return;
          }
          for (let start = 0; start < delta.length;) {
            let end = Math.min(start + maxHarnessDeltaCharacters, delta.length);
            // Do not split UTF-16 surrogate pairs into separate rendered deltas.
            const boundary = delta.charCodeAt(end);
            if (boundary >= 0xdc00 && boundary <= 0xdfff) end -= 1;
            const chunk = delta.slice(start, end);
            start = end;
            pendingWrites = pendingWrites.then(async () => {
              await writeHarnessFrame(output, { type: "text", delta: chunk });
              pendingCharacters -= chunk.length;
            }).catch(() => {
              failed = true;
              controller.abort();
            });
          }
        } else if (part.type === "finish") {
          streaming = false;
          // A truncated draft is neither an approvable plan nor a decision
          // to authorize another Goal round, even if it contains a marker.
          finished = part.finishReason === "stop" ||
            (part.finishReason === "length" && collaborationMode !== "plan" && !goal);
        } else if (part.type === "tool-call") {
          reportTool(part.toolCallId, "started", harnessToolActivityKind(part.toolName, part.canonicalKind));
        } else if (part.type === "tool-result") {
          reportTool(
            part.toolCallId,
            part.isError === true ? "failed" : "completed",
            harnessToolActivityKind(part.toolName, part.canonicalKind),
          );
        }
      };
      if (command.type === "compact") throw new Error("Harness compaction is not supported");
      submitSteer = session.steer;
      try {
        await session.stream({ prompt: command.text, emit });
      } finally {
        streaming = false;
        promptEnded = true;
        submitSteer = undefined;
      }
      await pendingWrites;
      signal.throwIfAborted();
      if (!finished || failed) throw new Error("Harness turn did not complete");
      const checkpoint = harnessResumeStateSchema.parse(await session.exportCheckpoint());
      stopped = true;
      const result: HarnessChildOutput = {
        type: "complete",
        resumeFrom: checkpoint,
        historyOnDisk: true,
      };
      signal.throwIfAborted();
      await writeHarnessFrame(output, result);
    } finally {
      if (!stopped) await session.close();
    }
  }
} catch {
  // Only the stable, redacted outcome is allowed through the child pipe.
  const result: HarnessChildOutput = { type: "failed" };
  await writeHarnessFrame(output, result).catch(() => undefined);
} finally {
  process.stdin.destroy();
  process.off("SIGTERM", abortOnSignal);
  output.end();
}
