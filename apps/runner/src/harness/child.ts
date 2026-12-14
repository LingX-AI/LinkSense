import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { HarnessV1StreamPart } from "@linksense/ai-adapter";
import { coreMcpServerKey } from "@linksense/shared";

import {
  harnessChildInputSchema,
  harnessNativeHistoryFile,
  harnessResumeStateSchema,
  maxHarnessDeltaCharacters,
  maxHarnessToolEvents,
  maxHarnessTextCharacters,
  readHarnessFrames,
  writeHarnessFrame,
  type HarnessChildOutput,
  type HarnessToolActivityKind,
} from "./protocol.js";

const controller = new AbortController();
const signal = controller.signal;
const output = createWriteStream("", { fd: 3, autoClose: false });
output.on("error", () => controller.abort());
let acceptPrompt: (text: string) => void = () => undefined;
const prompt = new Promise<string>((resolve) => { acceptPrompt = resolve; });
const frames = readHarnessFrames(Readable.from(process.stdin));
const abortOnSignal = () => controller.abort();
process.on("SIGTERM", abortOnSignal);

/**
 * The activity category shown to the user, keyed by the cross-harness builtin
 * tool names every adapter reports. Tool arguments, paths, and results never
 * leave this process; only this sanitized kind is reported.
 */
const toolActivityKinds: Readonly<Record<string, HarnessToolActivityKind>> = {
  bash: "command",
  read: "read",
  write: "write",
  edit: "write",
  grep: "search",
  glob: "search",
};
function toolActivityKind(toolName: string): HarnessToolActivityKind {
  return toolActivityKinds[toolName] ?? "other";
}

try {
  const first = harnessChildInputSchema.parse((await frames.next()).value);
  if (first.type !== "open") throw new Error("Unexpected first harness frame");
  const {
    harness, contextWindow, resumeFrom, bootstrapDir, startupProbe, toolEnvironment,
    readableAttachmentPaths, collaborationMode, goal, ...configuration
  } = first;
  void (async () => {
    let sentPrompt = false;
    for await (const raw of frames) {
      const message = harnessChildInputSchema.parse(raw);
      if (message.type !== "prompt" || sentPrompt || startupProbe) throw new Error("Unexpected harness command");
      sentPrompt = true;
      acceptPrompt(message.text);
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
  const { session, model } = harness === "pi"
    ? await (await import("@linksense/ai-adapter/pi-session")).openPiSession({
        ...sessionInput,
        ...(coreMcpServers === undefined ? {} : { mcpServers: coreMcpServers }),
      })
    : await (await import("@linksense/ai-adapter/dsh-session")).openDshSession({
        ...sessionInput,
        bootstrapDir: bootstrapDir ?? "",
        ...(toolEnvironment === undefined ? {} : { toolEnvironment }),
        ...(coreMcpServers === undefined ? {} : { mcpServers: coreMcpServers }),
      });
  if (startupProbe) {
    // A rejected probe destruction is reported as-is; retrying it would mask
    // the first failure and attempt to destroy the same session twice.
    await session.doDestroy();
    signal.throwIfAborted();
    await writeHarnessFrame(output, { type: "ready" });
  } else {
    let stopped = false;
    try {
      signal.throwIfAborted();
      await writeHarnessFrame(output, { type: "ready" });
      const onAbort = () => acceptPrompt("");
      signal.addEventListener("abort", onAbort, { once: true });
      let text: string;
      try {
        if (signal.aborted) onAbort();
        text = await prompt;
        signal.throwIfAborted();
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
      const emit = (part: HarnessV1StreamPart) => {
        if (part.type === "text-delta" && !signal.aborted && !failed) {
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
          // A truncated draft is neither an approvable plan nor a decision
          // to authorize another Goal round, even if it contains a marker.
          finished = part.finishReason.unified === "stop" ||
            (part.finishReason.unified === "length" && collaborationMode !== "plan" && !goal);
        } else if (part.type === "tool-call") {
          reportTool(part.toolCallId, "started", toolActivityKind(part.toolName));
        } else if (part.type === "tool-result") {
          reportTool(
            part.toolCallId,
            part.isError === true ? "failed" : "completed",
            toolActivityKind(part.toolName),
          );
        } else if (
          part.type === "tool-input-start" || part.type === "tool-input-delta" ||
          part.type === "tool-input-end" || part.type === "file-change"
        ) {
          // Streaming input fragments and file-change notices carry tool
          // content; the call lifecycle above already reports the activity.
          return;
        } else if (part.type === "error" || part.type === "tool-approval-request") {
          // An approval request means the harness did not auto-allow the call;
          // LinkSense has no interactive approval flow for these runtimes.
          failed = true;
          controller.abort();
        }
      };
      const turn = await session.doPromptTurn({ prompt: text, model, tools: [], skills: [], abortSignal: signal, emit });
      await turn.done;
      await pendingWrites;
      signal.throwIfAborted();
      if (!finished || failed) throw new Error("Harness turn did not complete");
      const resumeFrom = harnessResumeStateSchema.parse(await session.doStop());
      stopped = true;
      signal.throwIfAborted();
      await writeHarnessFrame(output, { type: "complete", resumeFrom, historyOnDisk: true });
    } finally {
      if (!stopped) await session.doDestroy();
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
