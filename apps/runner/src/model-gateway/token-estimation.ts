import { countTokens } from "gpt-tokenizer/encoding/cl100k_base";
import { isModelImagePart } from "@linksense/shared";

import type { ModelImageSize } from "./image-compression.js";
import { ModelRequestImageError, ModelRequestImageTimeoutError, readModelImageSizes } from "./image-input.js";

type Image = { url?: string; detail: string };
type ModelContent = { text: string; images: Image[] };
export type ModelTokenEstimate = {
  textTokens: number;
  imageCount: number;
  imageTokens: number;
  uncertainImageTokens: number;
  totalTokens: number;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function imagePart(part: Record<string, unknown>): Image | undefined {
  const nested = record(part.image_url) ? part.image_url : undefined;
  const rawDetail = nested?.detail ?? part.detail;
  const detail = typeof rawDetail === "string" ? rawDetail : "auto";
  if (isModelImagePart(part) || part.type === "output_image") {
    const url = nested?.url ?? part.image_url ?? part.url ?? part.image;
    return typeof url === "string" && url.startsWith("data:") ? { url, detail } : { detail };
  }
  if (part.type === "image" && record(part.source)) {
    const { type, media_type, data } = part.source;
    return type === "base64" && typeof media_type === "string" && typeof data === "string"
      ? { url: `data:${media_type};base64,${data}`, detail } : { detail };
  }
  if (part.type === "image_generation_call" && typeof part.result === "string") return { detail };
  return undefined;
}

/** Project only the estimate. JSON strings (including tool arguments and results)
 * stay literal. Schemas and arguments can themselves describe image-shaped data. */
export function serializeModelContent(value: unknown): ModelContent {
  const images: Image[] = [];
  const opaque = new WeakSet<object>();
  const text = JSON.stringify(value, function (this: object, key, child: unknown) {
    if (!child || typeof child !== "object") return child;
    if (opaque.has(this) || key === "tools" || key === "tool_choice" ||
        key === "parameters" || key === "arguments" || key === "input_schema") {
      opaque.add(child);
      return child;
    }
    const image = record(child) && imagePart(child);
    if (!image) return child;
    images.push(image);
    return null;
  }) ?? "";
  return { text, images };
}

export async function estimateModelTokens(
  content: ModelContent,
  lease: { model: string; ownerId: string },
  options: { signal: AbortSignal } | { metering: true },
): Promise<ModelTokenEstimate> {
  const signal = "signal" in options ? options.signal : undefined;
  const urls = new Set<string>();
  for (const image of content.images) if (image.url) urls.add(image.url);
  const sizes = await readModelImageSizes(urls, lease.ownerId, signal).catch((error: unknown) => {
    // Post-response metering cannot invalidate an already completed inference.
    if (!("metering" in options) ||
        !(error instanceof ModelRequestImageError || error instanceof ModelRequestImageTimeoutError)) throw error;
    return new Map<string, ModelImageSize>();
  });
  signal?.throwIfAborted();
  const model = lease.model.toLowerCase().replace(/^.*\//u, "").replace(/-\d{4}-\d\d-\d\d$/u, "");
  let imageTokens = 0;
  let uncertainImageTokens = 0;
  for (const { url, detail } of content.images) {
    const estimate = visionTokens(model, detail, url ? sizes.get(url) : undefined);
    imageTokens += estimate.tokens;
    if (estimate.uncertain) uncertainImageTokens += estimate.tokens;
  }
  let textTokens: number;
  try {
    // A literal special-token marker in user text is ordinary text here.
    textTokens = countTokens(content.text, { disallowedSpecial: new Set() });
  } catch {
    textTokens = Math.ceil(content.text.length / 4);
  }
  return { textTokens, imageCount: content.images.length, imageTokens, uncertainImageTokens, totalTokens: textTokens + imageTokens };
}

// https://developers.openai.com/api/docs/guides/images-vision
const tiles = new Map<string, [number, number]>([
  ["gpt-4o", [85, 170]], ["gpt-4.1", [85, 170]], ["gpt-4o-mini", [2833, 5667]],
  ["gpt-5", [70, 140]], ["gpt-5.1", [70, 140]], ["o1", [75, 150]], ["o1-pro", [75, 150]], ["o3", [75, 150]],
]);

function visionTokens(model: string, detail: string, size?: ModelImageSize): { tokens: number; uncertain: boolean } {
  const tile = tiles.get(model);
  if (tile) {
    const [base, rate] = tile;
    if (detail === "low") return { tokens: base, uncertain: false };
    if (!size) return { tokens: base + 8 * rate, uncertain: true };
    const { width, height } = size;
    const scale = Math.min(1, 2048 / Math.max(width, height), 768 / Math.min(width, height));
    const count = Math.ceil(Math.max(1, Math.floor(width * scale)) / 512) *
      Math.ceil(Math.max(1, Math.floor(height * scale)) / 512);
    return { tokens: base + count * rate, uncertain: detail === "auto" };
  }
  const patch = patchRule(model, detail);
  if (patch) {
    const { edge, limit, multiplier } = patch;
    const count = size ? patchCount(size, edge, limit) : Math.min(limit, Math.ceil(edge / 32) ** 2);
    return { tokens: Math.ceil(count * multiplier), uncertain: !size };
  }

  // https://platform.claude.com/docs/en/build-with-claude/vision
  // For unrecognized models use the same bounded 28px grid as a reservation.
  // Never reject solely on this approximation or on unknown URL/file dimensions.
  const claude = /^claude-(?:\d|(?:opus|sonnet|haiku)-\d)/u.test(model);
  const large = claude ? /^claude-(?:opus|sonnet|haiku)-(?:4[-.][789]|[5-9])/u.test(model) : detail === "original";
  const limit = large ? 4784 : 1568;
  const edge = large ? 2576 : !claude && detail === "low" ? 512 : 1568;
  const scale = size ? Math.min(1, edge / Math.max(size.width, size.height)) : 1;
  const width = size ? size.width * scale : edge;
  const height = size ? size.height * scale : edge;
  const tokens = Math.min(limit, Math.ceil(width / 28) * Math.ceil(height / 28));
  return { tokens, uncertain: !size || !claude };
}

function patchRule(model: string, detail: string): { edge: number; limit: number; multiplier: number } | undefined {
  if (model === "gpt-4.1-mini" || model === "gpt-5.2") {
    return { edge: 2048, limit: 6144, multiplier: model === "gpt-4.1-mini" ? 1.62 : 1.2 };
  }
  const v54 = /^gpt-5\.4(?:-mini|-nano)?$/u.test(model);
  if (!v54 && model !== "gpt-5.5") return;
  if (detail === "low") return { edge: v54 ? 2048 : 512, limit: 6144, multiplier: 1.2 };
  if (detail === "original" || (!v54 && detail === "auto")) return { edge: 6000, limit: 10000, multiplier: 1.2 };
  return { edge: 2048, limit: 2500, multiplier: 1.2 };
}

function patchCount(size: ModelImageSize, edge: number, limit: number): number {
  const scale = Math.min(1, edge / Math.max(size.width, size.height));
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  const count = Math.ceil(width / 32) * Math.ceil(height / 32);
  if (count <= limit) return count;
  const shrink = Math.sqrt(limit * 32 ** 2 / (width * height));
  const x = width * shrink / 32;
  const y = height * shrink / 32;
  const adjusted = shrink * Math.min(Math.floor(x) / x, Math.floor(y) / y);
  return Math.ceil(Math.floor(width * adjusted) / 32) * Math.ceil(Math.floor(height * adjusted) / 32);
}
