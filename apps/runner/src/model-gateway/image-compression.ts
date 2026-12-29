import { createHash } from "node:crypto";

import { LRUCache } from "lru-cache";
import sharp from "sharp";

const IMAGE_URL_PREFIX = "data:image/webp;base64,";
const INPUT_OPTIONS = {
  animated: true,
  autoOrient: true,
  failOn: "warning",
  limitInputPixels: 64 * 1024 * 1024,
} as const;
const ENCODINGS = [
  { lossless: true, exact: true },
  { quality: 85, alphaQuality: 100 },
  { quality: 65, alphaQuality: 100 },
] as const;
export const IMAGE_OPERATION_TIMEOUT_MS = 5_000;

export class ModelRequestImageError extends Error {
  constructor() {
    super("model request image could not be prepared");
    this.name = "ModelRequestImageError";
  }
}

export class ModelRequestImageTimeoutError extends Error {
  constructor(readonly bodyTooLarge = false) {
    super("model request image preparation timed out");
    this.name = "ModelRequestImageTimeoutError";
  }
}

type Encoding = {
  // A null replacement records a successful pass that did not beat the original.
  replacement: string | null;
  previousSize: number;
  passes: number;
};

// Disposable, per-process CPU optimization. Never retain the raw input or use
// its URL as a cache key. A worker restart just makes the next request cold.
const cache = new LRUCache<string, Encoding>({
  max: 512,
  maxSize: 64 * 1024 * 1024,
  ttl: 15 * 60_000,
  ttlAutopurge: true,
  sizeCalculation: (entry, key) => key.length + (entry.replacement?.length ?? 0),
});
const activeEncodes = new Map<string, Promise<Buffer>>();
export type ModelImageSize = { width: number; height: number };
const sizes = new LRUCache<string, ModelImageSize>({ max: 512, ttl: 15 * 60_000 });

function imageKey(ownerId: string, url: string): string {
  return createHash("sha256").update(ownerId).update("\0").update(url).digest("hex");
}

export async function readModelImageSize(url: string, ownerId: string): Promise<ModelImageSize> {
  const key = imageKey(ownerId, url);
  const cached = sizes.get(key);
  if (cached) return cached;
  const bytes = rasterBytes(url);
  await validateOriginal(bytes);
  try {
    const metadata = await sharp(bytes, INPUT_OPTIONS)
      .timeout({ seconds: IMAGE_OPERATION_TIMEOUT_MS / 1000 })
      .metadata();
    // An animated image's full decoder height stacks its frames vertically.
    const size = { width: metadata.width, height: metadata.pageHeight ?? metadata.height };
    sizes.set(key, size);
    return size;
  } catch (error) {
    if (isCodecTimeout(error)) throw new ModelRequestImageTimeoutError();
    throw new ModelRequestImageError();
  }
}

export async function compressModelImage(
  url: string,
  budget: number,
  ownerId: string,
  deadline: number,
  signal: AbortSignal,
): Promise<{ url: string; timedOut: boolean }> {
  signal.throwIfAborted();
  const key = imageKey(ownerId, url);
  const cached = cache.get(key);
  // A growing history changes the target. Resume at the next quality setting
  // for a tighter budget, but retry from lossless if an earlier pass now fits.
  const reusable = cached && budget < cached.previousSize ? cached : undefined;
  let smallest = reusable?.replacement ?? url;
  let passes = reusable?.passes ?? 0;
  let bytes: Buffer | undefined;
  while (Buffer.byteLength(smallest) > budget && passes < ENCODINGS.length) {
    signal.throwIfAborted();
    bytes ??= rasterBytes(url);
    const remainingMs = deadline - performance.now();
    let encoded: Buffer | undefined;
    if (remainingMs > 0) {
      try {
        encoded = await encodeWebp(key, bytes, passes, remainingMs);
      } catch (error) {
        if (!isCodecTimeout(error)) throw new ModelRequestImageError();
      }
    }
    signal.throwIfAborted();
    if (!encoded) {
      // A completed encoding already decoded every frame with the same limits.
      if (passes === 0) await validateOriginal(bytes);
      return { url: smallest, timedOut: true };
    }
    const previousSize = smallest.length;
    const candidate = `${IMAGE_URL_PREFIX}${encoded.toString("base64")}`;
    if (candidate.length < previousSize) smallest = candidate;
    passes += 1;
    cache.set(key, { replacement: smallest === url ? null : smallest, previousSize, passes });
  }
  return { url: smallest, timedOut: false };
}

async function encodeWebp(key: string, bytes: Buffer, pass: number, remainingMs: number): Promise<Buffer> {
  // Share the native operation only. Each caller keeps its own cancellation,
  // request deadline and target size.
  const operation = `${key}:${pass}`;
  const active = activeEncodes.get(operation);
  if (active) return active;
  const encoding = sharp(bytes, INPUT_OPTIONS)
    .webp({ ...ENCODINGS[pass], effort: 0 })
    .timeout({ seconds: Math.ceil(Math.min(IMAGE_OPERATION_TIMEOUT_MS, remainingMs) / 1000) })
    .toBuffer();
  activeEncodes.set(operation, encoding);
  try {
    return await encoding;
  } finally {
    activeEncodes.delete(operation);
  }
}

export function validateModelImage(url: string): Promise<void> {
  return validateOriginal(rasterBytes(url));
}

async function validateOriginal(bytes: Buffer): Promise<void> {
  try {
    // metadata() only inspects the header. Decode through a tiny disposable
    // output to reject truncated data without allocating a full raw frame.
    await sharp(bytes, INPUT_OPTIONS)
      .resize(1, 1, { fit: "fill", fastShrinkOnLoad: false })
      .raw()
      .timeout({ seconds: IMAGE_OPERATION_TIMEOUT_MS / 1000 })
      .toBuffer();
  } catch (error) {
    if (isCodecTimeout(error)) throw new ModelRequestImageTimeoutError();
    throw new ModelRequestImageError();
  }
}

function isCodecTimeout(error: unknown): boolean {
  // Sharp emits this libvips diagnostic without a distinct error code. Other
  // decoder errors can contain user-controlled text and must fail closed.
  return error instanceof Error && /^timeout: \d+% complete$/mu.test(error.message);
}

function rasterBytes(url: string): Buffer {
  const matched = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(url);
  if (!matched?.[1] || !matched[2]) throw new ModelRequestImageError();
  const bytes = Buffer.from(matched[2], "base64");
  if (bytes.toString("base64") !== matched[2] || !hasRasterSignature(bytes, matched[1])) {
    throw new ModelRequestImageError();
  }
  return bytes;
}

function hasRasterSignature(bytes: Buffer, format: string): boolean {
  // Prevent a declared raster MIME type from invoking a vector/document loader.
  if (format === "png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (format === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (format === "gif") return ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("latin1"));
  return bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
}
