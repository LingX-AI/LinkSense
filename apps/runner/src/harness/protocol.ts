import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";

import {
  alternativeAiHarnessSchema,
  modelContextWindowSchema,
  modelIdentifierSchema,
  reasoningEffortSchema,
} from "@linksense/shared";
import { z } from "zod";

export const maxHarnessStateBytes = 16 * 1024 * 1024;
export const maxHarnessTextCharacters = 1_000_000;
export const maxHarnessDeltaCharacters = 16 * 1024;
const maxFrameBytes = maxHarnessStateBytes + 1024;

export const harnessResumeStateSchema = z.strictObject({
  type: z.literal("resume-session"),
  harnessId: alternativeAiHarnessSchema,
  specificationVersion: z.literal("harness-v1"),
  data: z.json(),
});

export const harnessChildInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("open"),
    harness: alternativeAiHarnessSchema,
    sessionId: z.uuid(),
    workspace: z.string().refine(isAbsolute),
    runtimeHome: z.string().refine(isAbsolute),
    bootstrapDir: z.string().refine(isAbsolute).optional(),
    gatewayBaseUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/u),
    gatewayToken: z.string().regex(/^[\w-]{43}$/u),
    model: modelIdentifierSchema,
    contextWindow: modelContextWindowSchema.optional(),
    reasoningEffort: reasoningEffortSchema,
    resumeFrom: harnessResumeStateSchema.optional(),
  }),
  z.strictObject({ type: z.literal("prompt"), text: z.string().min(1).max(maxHarnessTextCharacters) }),
]);

export const harnessChildOutputSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("text"), delta: z.string().min(1).max(maxHarnessDeltaCharacters) }),
  z.strictObject({ type: z.literal("complete"), resumeFrom: harnessResumeStateSchema }),
  z.strictObject({ type: z.literal("failed") }),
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

export async function readHarnessCheckpoint(
  path: string,
): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxHarnessStateBytes || (stat.mode & 0o777) !== 0o600) {
      throw new Error("Invalid harness checkpoint");
    }
    const data: unknown = JSON.parse(await handle.readFile("utf8"));
    return data;
  } finally {
    await handle.close();
  }
}
