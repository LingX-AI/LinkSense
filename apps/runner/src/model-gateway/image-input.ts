import pLimit from "p-limit";
import { z } from "zod";

import {
  compressModelImage,
  IMAGE_OPERATION_TIMEOUT_MS,
  ModelRequestImageTimeoutError,
  readModelImageSize,
  type ModelImageSize,
  validateModelImage,
} from "./image-compression.js";

export { ModelRequestImageError, ModelRequestImageTimeoutError } from "./image-compression.js";

const MAX_IMAGE_URL_BYTES = 1024 * 1024;
const TOTAL_IMAGE_URL_BUDGET = 16 * 1024 * 1024;
const PREPARATION_THRESHOLD = 32 * 1024 * 1024;
const IMAGE_CONCURRENCY = 2;
const runImageJob = pLimit(IMAGE_CONCURRENCY);
const PREPARATION_TIMEOUT_MS = 30_000;
const inputImage = z.object({
  type: z.literal("input_image"),
  image_url: z.string().startsWith("data:image/"),
});
type ImagePart = { part: Record<string, unknown>; url: string; bytes: number };

export class ModelRequestBodyTooLargeError extends Error {
  constructor() {
    super("model request exceeds the size limit");
    this.name = "ModelRequestBodyTooLargeError";
  }
}

/** Only edits the transient wire request, never files or the Codex history. */
export async function prepareModelRequestImages(
  body: Record<string, unknown>,
  bodyLimit: number,
  signal?: AbortSignal,
  ownerId = "",
): Promise<{ timedOutImages: number } | undefined> {
  signal?.throwIfAborted();
  const originalSize = Buffer.byteLength(JSON.stringify(body));
  // Ordinary requests remain untouched. Prepare the full image history once
  // its wire size is significant, or when a smaller upstream budget requires it.
  if (originalSize <= Math.min(PREPARATION_THRESHOLD, bodyLimit)) return;
  const images: ImagePart[] = [];
  let imageBytes = 0;
  const pending: unknown[] = [body.input];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const child of value) pending.push(child);
    } else if (isRecord(value)) {
      const parsed = inputImage.safeParse(value);
      if (parsed.success) {
        const url = parsed.data.image_url;
        const bytes = Buffer.byteLength(url);
        imageBytes += bytes;
        images.push({ part: value, url, bytes });
      } else {
        for (const child of Object.values(value)) pending.push(child);
      }
    }
  }

  if (images.length === 0) {
    if (originalSize > bodyLimit) throw new ModelRequestBodyTooLargeError();
    return;
  }
  const availableBytes = Math.min(
    TOTAL_IMAGE_URL_BUDGET,
    bodyLimit - (originalSize - imageBytes),
  );
  if (availableBytes <= 0) throw new ModelRequestBodyTooLargeError();
  const imageBudget = Math.min(MAX_IMAGE_URL_BYTES, Math.floor(availableBytes / images.length));
  const prepared = await prepareDistinctImages(images, imageBudget, ownerId, signal);
  signal?.throwIfAborted();

  // Only canonical base64 URLs are replaced. Each saved ASCII character
  // reduces the JSON byte count by one, including repeated occurrences.
  let size = originalSize;
  for (const { url, bytes } of images) {
    const replacement = prepared.replacements.get(url);
    if (replacement) size -= bytes - replacement.length;
  }
  if (size > bodyLimit) {
    if (prepared.timedOutImages) throw new ModelRequestImageTimeoutError(true);
    throw new ModelRequestBodyTooLargeError();
  }
  for (const { part, url } of images) {
    const replacement = prepared.replacements.get(url);
    if (replacement) part.image_url = replacement;
  }
  return { timedOutImages: prepared.timedOutImages };
}

async function prepareDistinctImages(
  images: readonly ImagePart[],
  budget: number,
  ownerId: string,
  signal?: AbortSignal,
): Promise<{ replacements: Map<string, string>; timedOutImages: number }> {
  const replacements = new Map<string, string>();
  let timedOutImages = 0;
  const urls = new Set<string>();
  for (const { url, bytes } of images) {
    if (bytes > budget) urls.add(url);
  }
  if (!urls.size) return { replacements, timedOutImages };
  const deadline = performance.now() + PREPARATION_TIMEOUT_MS;
  await withImageDeadline(signal, async work => {
    await runImageJobs(urls, work, async url => {
      const result = await compressModelImage(url, budget, ownerId, deadline, work);
      work.throwIfAborted();
      if (result.timedOut) timedOutImages++;
      if (result.url !== url) replacements.set(url, result.url);
    });
    if (timedOutImages) {
      // Small inline images normally bypass the codec. Before forwarding a
      // timed-out batch, require every retained original to be safe.
      const untouched = new Set<string>();
      for (const { url, bytes } of images) {
        if (bytes <= budget) untouched.add(url);
      }
      await runImageJobs(untouched, work, validateModelImage);
    }
  });
  return { replacements, timedOutImages };
}

export async function readModelImageSizes(
  urls: Set<string>,
  ownerId: string,
  signal?: AbortSignal,
): Promise<Map<string, ModelImageSize>> {
  const sizes = new Map<string, ModelImageSize>();
  if (urls.size) {
    await withImageDeadline(signal, work => runImageJobs(urls, work, async url => {
      sizes.set(url, await readModelImageSize(url, ownerId));
    }));
  }
  return sizes;
}

async function withImageDeadline(
  signal: AbortSignal | undefined,
  process: (work: AbortSignal) => Promise<void>,
): Promise<void> {
  signal?.throwIfAborted();
  const stop = new AbortController();
  const work = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  // A final, bounded window lets the decoder check originals left at the
  // compression deadline. Native Sharp timeouts do not include queue time.
  const timer = setTimeout(
    () => stop.abort(new ModelRequestImageTimeoutError()),
    PREPARATION_TIMEOUT_MS + IMAGE_OPERATION_TIMEOUT_MS,
  );
  const cancellation = new Promise<never>((_, reject) => {
    work.addEventListener("abort", () => reject(work.reason), { once: true });
  });
  try {
    await Promise.race([process(work), cancellation]);
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

// Pull lazily so a long history cannot fill the process-wide codec queue
// ahead of other requests. Never mutate the body from a worker.
async function runImageJobs(
  urls: Set<string>,
  signal: AbortSignal,
  processImage: (url: string) => Promise<void>,
): Promise<void> {
  const pending = urls.values();
  async function processNext(): Promise<void> {
    for (const url of pending) {
      signal.throwIfAborted();
      await runImageJob(() => {
        signal.throwIfAborted();
        return processImage(url);
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, urls.size) }, processNext));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
