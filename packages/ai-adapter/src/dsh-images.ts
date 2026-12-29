import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_IMAGE_PREVIEW_BYTES } from "@linksense/shared";
import { z } from "zod";

import { readBoundedSandboxFile } from "./workspace-sandbox.js";

const objectHash = /^[a-f0-9]{64}$/u;
export const dshImagesSchema = z.array(z.strictObject({
  hash: z.string().regex(objectHash),
  size: z.int().positive().max(MAX_IMAGE_PREVIEW_BYTES),
  data: z.base64().optional(),
})).max(4096);
type Images = z.infer<typeof dshImagesSchema>;

function verifyObject(hash: string, data: Buffer): void {
  if (!data.length || createHash("sha256").update(data).digest("hex") !== hash) {
    throw new Error("Invalid DSH attachment object");
  }
}

async function objectsDirectory(home: string, create: boolean): Promise<string> {
  const root = join(await realpath(home), "attachments", "v1", "objects");
  if (create) await mkdir(root, { recursive: true, mode: 0o700 });
  if (await realpath(root) !== root) throw new Error("Invalid DSH attachment directory");
  return root;
}

async function openHistory(path: string, append = false) {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.nlink !== 1) throw new Error("Invalid DSH history file");
  const handle = await open(path, constants.O_RDWR | (append ? constants.O_APPEND : 0) | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const info = await handle.stat();
  if (info.dev !== entry.dev || info.ino !== entry.ino || info.nlink !== 1) {
    await handle.close();
    throw new Error("Invalid DSH history file");
  }
  return handle;
}

// DSH's journal references immutable, content-addressed image objects. Keep their
// bytes in the private history stream, outside the JSON receipt sent over IPC.
export async function saveDshImages(home: string, path?: string): Promise<Images | undefined> {
  let root: string;
  try {
    root = await objectsDirectory(home, false);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const images: Images = [];
  const file = path ? await openHistory(path, true) : undefined;
  try {
    for (const bucket of await readdir(root, { withFileTypes: true })) {
      if (!bucket.isDirectory() || !/^[a-f0-9]{2}$/u.test(bucket.name)) continue;
      const dir = join(root, bucket.name);
      for (const hash of await readdir(dir)) {
        if (!objectHash.test(hash) || !hash.startsWith(bucket.name)) continue;
        const data = await readBoundedSandboxFile(join(dir, hash), MAX_IMAGE_PREVIEW_BYTES);
        verifyObject(hash, data);
        if (file) await file.appendFile(data);
        images.push({ hash, size: data.length, ...(file ? {} : { data: data.toString("base64") }) });
      }
    }
    return images.length ? dshImagesSchema.parse(images) : undefined;
  } finally {
    await file?.close();
  }
}

export async function restoreDshImages(home: string, input: Images, path?: string): Promise<void> {
  const images = dshImagesSchema.parse(input);
  const root = await objectsDirectory(home, true);
  const file = path ? await openHistory(path) : undefined;
  try {
    const journalSize = file ? (await file.stat()).size - images.reduce((sum, image) => sum + image.size, 0) : 0;
    if (file && journalSize < 1) throw new Error("Invalid DSH history size");
    let offset = journalSize;
    for (const { hash, size, data } of images) {
      let bytes: Buffer;
      if (file && data === undefined) {
        const parts: Buffer[] = [];
        for await (const part of file.createReadStream({ start: offset, end: offset + size - 1, autoClose: false })) {
          parts.push(part);
        }
        bytes = Buffer.concat(parts);
        offset += size;
      } else if (!file && data) {
        bytes = Buffer.from(data, "base64");
      } else {
        throw new Error("Missing DSH attachment data");
      }
      if (bytes.length !== size) throw new Error("Invalid DSH attachment size");
      verifyObject(hash, bytes);
      const dir = join(root, hash.slice(0, 2));
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (await realpath(dir) !== dir) throw new Error("Invalid DSH attachment directory");
      await writeFile(join(dir, hash), bytes, { flag: "wx", mode: 0o600 });
    }
    // This is the worker's private copy. The committed checkpoint is never modified.
    await file?.truncate(journalSize);
  } finally {
    await file?.close();
  }
}
