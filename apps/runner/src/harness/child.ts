import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";

import type { HarnessV1StreamPart } from "@linksense/ai-adapter";

import {
  harnessChildInputSchema,
  harnessResumeStateSchema,
  maxHarnessDeltaCharacters,
  maxHarnessTextCharacters,
  readHarnessFrames,
  writeHarnessFrame,
  type HarnessChildOutput,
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

try {
  const first = harnessChildInputSchema.parse((await frames.next()).value);
  if (first.type !== "open") throw new Error("Unexpected first harness frame");
  const { harness, contextWindow, resumeFrom, bootstrapDir, startupProbe, ...configuration } = first;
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
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(resumeFrom === undefined ? {} : { resumeFrom }),
    signal,
  };
  const adapter = await import("@linksense/ai-adapter");
  if (harness === "dsh" && !bootstrapDir) throw new Error("Missing DSH bootstrap");
  const { session, model } = harness === "pi"
    ? await adapter.openPiSession(sessionInput)
    : await adapter.openDshSession({
        ...sessionInput,
        bootstrapDir: bootstrapDir ?? "",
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
          finished = part.finishReason.unified === "stop" || part.finishReason.unified === "length";
        } else if (
          part.type === "error" || part.type === "file-change" || part.type.startsWith("tool-")
        ) {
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
      await writeHarnessFrame(output, { type: "complete", resumeFrom });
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
