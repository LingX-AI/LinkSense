import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";

import type { HarnessAgentNonDurableCheckpoint } from "@ai-sdk/harness/agent";
import { z } from "zod";

const checkpointSchema = z.strictObject({ runId: z.string().min(1), data: z.json() });
const receiptSchema = z.strictObject({ historyOnDisk: z.literal(true) });
const maxTranscriptBytes = 16 * 1024 * 1024;
const historySchema = z.strictObject({
  checkpoint: checkpointSchema,
  files: z.array(z.strictObject({
    path: z.string().min(1).max(2048).refine((value) =>
      !value.includes("\0") && !value.includes("\\") &&
      value.split("/").every((part) => part && part !== "." && part !== "..")),
    data: z.base64(),
  })).min(1).max(10_000),
});

// Codex and Claude resume by ID. Their transcripts live outside the V2 World.
export async function readSessionHistory(
  state: unknown,
  harnessId: string,
  path?: string,
  transcriptDir?: string,
): Promise<HarnessAgentNonDurableCheckpoint | undefined> {
  if (state === undefined) return;
  const receipt = z.strictObject({
    type: z.literal("resume-session"),
    harnessId: z.literal(harnessId),
    specificationVersion: z.literal("harness-v2"),
    data: z.union([checkpointSchema, receiptSchema]),
  }).safeParse(state);
  if (!receipt.success) throw new Error("Invalid resume state");
  if ("runId" in receipt.data.data) return receipt.data.data;
  if (!path) throw new Error("Missing harness history path");
  const saved: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!transcriptDir) return checkpointSchema.parse(saved);
  const { checkpoint, files } = historySchema.parse(saved);
  let bytes = 0;
  for (const file of files) {
    const content = Buffer.from(file.data, "base64");
    bytes += content.length;
    if (bytes > maxTranscriptBytes) throw new Error("Session history too large");
    const target = join(transcriptDir, file.path);
    await mkdir(dirname(target), { mode: 0o700, recursive: true });
    await writeFile(target, content, { flag: "wx", mode: 0o600 });
  }
  return checkpoint;
}

export async function writeSessionHistory(
  path: string,
  checkpoint: HarnessAgentNonDurableCheckpoint,
  transcriptDir?: string,
): Promise<void> {
  const files: Array<{ path: string; data: string }> = [];
  if (transcriptDir) {
    if (!(await lstat(transcriptDir)).isDirectory()) throw new Error("Invalid transcript directory");
    let bytes = 0;
    for (const entry of await readdir(transcriptDir, { withFileTypes: true, recursive: true })) {
      if (entry.isDirectory()) continue;
      if (!entry.isFile()) throw new Error("Invalid session transcript");
      const source = join(entry.parentPath, entry.name);
      const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        bytes += info.size;
        if (!info.isFile() || info.nlink !== 1 || bytes > maxTranscriptBytes) {
          throw new Error("Invalid session transcript");
        }
        files.push({ path: relative(transcriptDir, source).replaceAll(sep, "/"), data: await handle.readFile("base64") });
      } finally {
        await handle.close();
      }
    }
  }
  const data = transcriptDir ? historySchema.parse({ checkpoint, files }) : checkpoint;
  const pending = path + "." + randomUUID();
  try {
    await writeFile(pending, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
}
