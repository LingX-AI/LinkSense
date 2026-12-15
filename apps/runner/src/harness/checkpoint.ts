import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import type { ProcessIdentity } from "../child-process-isolation.js";
import { syncDirectory } from "../workspace/filesystem.js";
import { harnessResumeStateSchema, maxHarnessStateBytes } from "./protocol.js";

const checkpointSchema = z.strictObject({
  projectionTurnId: z.uuid(),
  resumeFrom: harnessResumeStateSchema,
  historyOnDisk: z.literal(true).optional(),
});
export type HarnessCheckpoint = z.infer<typeof checkpointSchema>;

async function openPrivateFile(path: string, expectedUid?: number): Promise<FileHandle> {
  if (!(await lstat(dirname(path))).isDirectory()) {
    throw new Error("Invalid harness history directory");
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || (info.mode & 0o777) !== 0o600 || (
      expectedUid !== undefined && (info.uid !== expectedUid || info.nlink !== 1)
    )) {
      throw new Error("Invalid harness history file");
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

// The legacy inline checkpoint is one JSON object. A disk checkpoint has
// the same receipt followed by a newline and the opaque native history.
export async function readHarnessCheckpoint(path: string) {
  let file: FileHandle;
  try {
    file = await openPrivateFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const fragments: Buffer[] = [];
    let offset = 0;
    let newline = -1;
    while (newline < 0) {
      const chunk = Buffer.alloc(64 * 1024);
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
      if (bytesRead === 0) break;
      const data = chunk.subarray(0, bytesRead);
      newline = data.indexOf(10);
      const header = newline < 0 ? data : data.subarray(0, newline);
      offset += header.length;
      if (offset > maxHarnessStateBytes) throw new Error("Harness checkpoint receipt is too large");
      fragments.push(header);
    }
    const checkpoint = checkpointSchema.parse(JSON.parse(Buffer.concat(fragments).toString("utf8")));
    if (checkpoint.historyOnDisk && (newline < 0 || (await file.stat()).size <= offset + 1)) {
      throw new Error("Harness checkpoint history is missing");
    }
    return { checkpoint, historyOffset: checkpoint.historyOnDisk ? offset + 1 : null };
  } finally {
    await file.close();
  }
}

async function copyHistory(
  source: string,
  offset: number,
  target: FileHandle,
  signal: AbortSignal,
  expectedUid?: number,
): Promise<void> {
  const file = await openPrivateFile(source, expectedUid);
  try {
    const { size, mtimeMs } = await file.stat();
    if (size <= offset) throw new Error("Harness checkpoint history is missing");
    let copied = 0;
    for await (const bytes of file.createReadStream({ start: offset, end: size - 1, autoClose: false })) {
      signal.throwIfAborted();
      await target.writeFile(bytes);
      copied += bytes.length;
    }
    const after = await file.stat();
    if (copied !== size - offset || after.size !== size || after.mtimeMs !== mtimeMs) {
      throw new Error("Harness checkpoint history changed while being saved");
    }
  } finally {
    await file.close();
  }
}

export async function stageHarnessCheckpoint(
  path: string,
  checkpoint: HarnessCheckpoint,
  historyPath: string,
  signal: AbortSignal,
  identity?: ProcessIdentity,
): Promise<void> {
  const directory = dirname(path);
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  const header = JSON.stringify(checkpoint);
  if (Buffer.byteLength(header) > maxHarnessStateBytes) throw new Error("Harness checkpoint receipt is too large");
  try {
    const target = await open(temporary, "wx", 0o600);
    try {
      await target.writeFile(header);
      if (checkpoint.historyOnDisk) {
        await target.writeFile("\n");
        await copyHistory(historyPath, 0, target, signal, identity?.uid ?? process.getuid?.());
      }
      await target.sync();
    } finally {
      await target.close();
    }
    signal.throwIfAborted();
    await rename(temporary, path);
    await syncDirectory(directory);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function restoreHarnessHistory(
  checkpointPath: string,
  offset: number,
  historyPath: string,
  signal: AbortSignal,
  identity?: ProcessIdentity,
): Promise<void> {
  const target = await open(historyPath, "wx", 0o600);
  try {
    await copyHistory(checkpointPath, offset, target, signal);
    if (identity) await target.chown(identity.uid, identity.gid);
  } finally {
    await target.close();
  }
}
