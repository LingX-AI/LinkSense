import sharp, { type Sharp } from "sharp";
import { countTokens } from "gpt-tokenizer/encoding/cl100k_base";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ModelRequestBodyTooLargeError,
  ModelRequestImageError,
  ModelRequestImageTimeoutError,
  prepareModelRequestImages,
} from "../src/model-gateway/image-input.js";
import { estimateModelTokens, serializeModelContent } from "../src/model-gateway/token-estimation.js";
import { noisePng } from "./fixtures/model-image.js";

const bodyLimit = 128 * 1024 * 1024;
const codec: { webp: Sharp["webp"]; toBuffer: () => Promise<Buffer> } = sharp.prototype;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("multimodal token estimation", () => {
  const signal = new AbortController().signal;
  const estimate = (body: unknown, model = "gpt-4o") =>
    estimateModelTokens(serializeModelContent(body), { ownerId: "image-sizes", model }, { signal });

  it("preserves all text including tool definitions, arguments and textual results", async () => {
    const body = { instructions: "system", tools: [{ name: "tool", parameters: { example: { type: "image_url", description: "schema" } } }],
      input: [{ role: "user", content: "history" },
        { type: "function_call", arguments: JSON.stringify({ type: "input_image", file_id: "argument" }) },
        { type: "function_call_output", output: [{ type: "input_text", text: "tool text" }] }] };
    const tokens = countTokens(JSON.stringify(body));
    expect(await estimate(body)).toMatchObject({ textTokens: tokens, imageCount: 0, imageTokens: 0, totalTokens: tokens });
  });

  it("reads repeated pixels once but counts each visual part across protocols without mutating history", async () => {
    const url = await noisePng(641, 496);
    const body = { messages: [{ role: "user", content: [
      { type: "image_url", image_url: { url, detail: "low" } },
      { type: "input_image", image_url: url, detail: "high" },
      { type: "tool_result", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: url.split(",")[1] } }] },
    ] }] };
    const before = JSON.stringify(body);
    const decode = vi.spyOn(codec, "toBuffer");
    const content = serializeModelContent(body);
    expect(content.text).not.toContain("base64");
    expect(content.text.length).toBeLessThan(160);
    const result = await estimate(body, "openai/gpt-4o-2024-08-06");
    expect(result).toMatchObject({ imageCount: 3, imageTokens: 85 + 2 * (85 + 2 * 170) });
    expect(result.totalTokens).toBe(countTokens(content.text) + result.imageTokens);
    expect(decode).toHaveBeenCalledOnce();
    expect(JSON.stringify(body) === before).toBe(true);
  });

  it("uses model and detail sizing rules independently of the file encoding", async () => {
    const image = await noisePng(1024, 1024);
    const compressed = await sharp(imageBytes(image)).webp({ quality: 35 }).toBuffer();
    const webp = "data:image/webp;base64," + compressed.toString("base64");
    const part = (image_url: string, detail: string) => ({ type: "input_image", image_url, detail });
    expect((await estimate(part(image, "high"))).imageTokens).toBe(765);
    expect((await estimate(part(webp, "high"))).imageTokens).toBe(765);
    expect((await estimate(part(image, "high"), "gpt-5.5")).imageTokens).toBe(1229);
    expect((await estimate(part(image, "low"), "gpt-5.5")).imageTokens).toBe(308);
    expect((await estimate(part(image, "auto"), "claude-sonnet-4-6")).imageTokens).toBe(37 * 37);
    const large = await noisePng(2048, 2048);
    expect((await estimate(part(large, "high"), "gpt-5.4")).imageTokens).toBe(3000);
    expect((await estimate(part(large, "original"), "gpt-5.4")).imageTokens).toBe(4916);
  });

  it("reserves nonzero estimates for URLs and files without network access or trusting unknown dimensions", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not fetch"));
    const result = await estimate([{ type: "input_image", file_id: "file-fixture" },
      { type: "image_url", image_url: { url: "https://images.example.test/image.png", detail: "high" } }], "other-vision");
    expect(result.imageCount).toBe(2);
    expect(result.imageTokens).toBeGreaterThan(0);
    expect(result.uncertainImageTokens).toBe(result.imageTokens);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("distinguishes truncated inline images from a decoder timeout during budgeting", async () => {
    const url = await noisePng(640, 497);
    const truncated = "data:image/png;base64," + imageBytes(url).subarray(0, -2500).toString("base64");
    await expect(estimate({ type: "input_image", image_url: truncated })).rejects.toBeInstanceOf(ModelRequestImageError);
    vi.spyOn(codec, "toBuffer").mockRejectedValueOnce(new Error("timeout: 51% complete"));
    await expect(estimate({ type: "input_image", image_url: url })).rejects.toBeInstanceOf(ModelRequestImageTimeoutError);
  });
});

describe("prepareModelRequestImages", () => {
  it("leaves small images, remote URLs, file references, and text containing data URLs unchanged", async () => {
    const image = await pngImage(8);
    const untouched = [
      { type: "input_image", image_url: image, detail: "original" },
      { type: "input_image", image_url: "https://images.example.test/image.png" },
      { type: "input_image", file_id: "file-existing" },
      { type: "input_text", text: image },
    ];
    const large = { type: "input_image", image_url: await pngImage(128) };
    const body = { input: [{ role: "user", content: [...untouched, large] }] };
    const before = JSON.stringify(untouched);

    await prepareModelRequestImages(body, 8 * 1024);

    expect(JSON.stringify(body.input[0]?.content.slice(0, 4))).toBe(before);
    expect(large.image_url).toMatch(/^data:image\/webp;base64,/u);
  });

  it("preserves existing original-image requests below the preparation threshold", async () => {
    const image = await pngImage(768, 4);
    const part = { type: "input_image", image_url: image, detail: "original" };
    const body = { input: [{ role: "user", content: [part] }] };
    expect(image.length).toBeGreaterThan(1024 * 1024);

    await prepareModelRequestImages(body, bodyLimit);

    expect(part.image_url).toBe(image);
  });

  it("losslessly compresses original-size images while preserving dimensions, pixels, alpha, detail, and tool history", async () => {
    const image = await pngImage(768, 4);
    const part = { type: "input_image", image_url: image, detail: "original" };
    const body = { input: [{ type: "function_call_output", call_id: "view-image", output: [
      { type: "input_text", text: "original image" }, part,
    ] }] };

    await prepareModelRequestImages(body, 256 * 1024);

    expect(part.image_url).toMatch(/^data:image\/webp;base64,/u);
    expect(part.image_url.length).toBeLessThan(1024 * 1024);
    expect(part.detail).toBe("original");
    const original = await sharp(imageBytes(image)).raw().toBuffer({ resolveWithObject: true });
    const prepared = await sharp(imageBytes(part.image_url)).raw().toBuffer({ resolveWithObject: true });
    expect(prepared.info).toMatchObject({ width: 768, height: 768, channels: 4 });
    expect(prepared.data.equals(original.data)).toBe(true);
    expect(body.input[0]).toMatchObject({ call_id: "view-image", output: [{ text: "original image" }, { detail: "original" }] });
  });

  it("compresses each occurrence of repeated historical images without deleting duplicates", async () => {
    const image = await pngImage(128);
    const parts = Array.from({ length: 12 }, () => ({ type: "input_image", image_url: image }));
    const body = { input: [{ role: "user", content: parts }] };

    await prepareModelRequestImages(body, 16 * 1024);

    expect(parts).toHaveLength(12);
    expect(new Set(parts.map(part => part.image_url)).size).toBe(1);
    expect(parts.every(part => part.image_url !== image)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(16 * 1024);
  });

  it("reuses historical encodings as the conversation grows, without sharing them across owners", async () => {
    const image = await pngImage(129);
    const encode = vi.spyOn(codec, "webp");
    const request = async (owner: string, count: number) => {
      const input = Array.from({ length: count }, () => ({ type: "input_image", image_url: image }));
      await prepareModelRequestImages({ input }, 16 * 1024, undefined, owner);
      return input.map(part => part.image_url);
    };
    const [first] = await request("owner-a", 1);
    expect(await request("owner-a", 2)).toEqual([first, first]);
    expect(encode).toHaveBeenCalledTimes(1);
    await request("owner-b", 1);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("evicts old entries when the worker cache reaches its item limit", async () => {
    const image = await pngImage(24);
    const request = async (index: number) => {
      const body = { input: [{ type: "input_image", image_url: image }] };
      await prepareModelRequestImages(body, 512, undefined, `cache-owner-${index}`);
    };
    for (let index = 0; index <= 512; index++) await request(index);
    const encode = vi.spyOn(codec, "webp");
    await request(512);
    expect(encode).not.toHaveBeenCalled();
    await request(0);
    expect(encode).toHaveBeenCalledOnce();
  });

  it("resumes a cached pass under a tighter budget and restores lossless output when it fits again", async () => {
    const pixels = Buffer.alloc(128 * 128 * 3);
    fillNoise(pixels.subarray(0, pixels.length / 2));
    const png = await sharp(pixels, { raw: { width: 128, height: 128, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
    const image = `data:image/png;base64,${png.toString("base64")}`;
    const encode = vi.spyOn(codec, "webp");
    const request = async (limit: number) => {
      const part = { type: "input_image", image_url: image };
      await prepareModelRequestImages({ input: [part] }, limit);
      return part.image_url;
    };
    const lossless = await request(48 * 1024);
    const smaller = await request(10 * 1024);
    expect(smaller.length).toBeLessThan(lossless.length);
    expect(await request(10 * 1024)).toBe(smaller);
    expect(await request(48 * 1024)).toBe(lossless);
    expect(encode.mock.calls.map(([options]) => options?.quality ?? "lossless")).toEqual(["lossless", 85, "lossless"]);
  });

  it("limits concurrent encodes across requests and shares identical work already in progress", async () => {
    const images = await Promise.all([130, 131, 132, 133, 134].map(size => pngImage(size)));
    const toBuffer = codec.toBuffer;
    let active = 0;
    let peak = 0;
    const encode = vi.spyOn(codec, "toBuffer").mockImplementation(async function (this: Sharp) {
      peak = Math.max(peak, ++active);
      try {
        return await toBuffer.call(this);
      } finally {
        active -= 1;
      }
    });
    const body = () => ({ input: images.map(image_url => ({ type: "input_image", image_url })) });
    const a = body();
    const b = body();
    await Promise.all([prepareModelRequestImages(a, 16 * 1024), prepareModelRequestImages(b, 16 * 1024)]);
    expect(peak).toBe(2);
    expect(encode).toHaveBeenCalledTimes(images.length);
    expect(a).toEqual(b);
  });

  it("keeps a validated original on a codec timeout when other compressed images make it fit, without caching the timeout", async () => {
    const images = await Promise.all([135, 136].map(size => pngImage(size)));
    const body = () => ({ input: images.map(image_url => ({ type: "input_image", image_url, detail: "original" })) });
    const first = body();
    const encode = vi.spyOn(codec, "webp").mockImplementationOnce(() => {
      throw new Error("timeout: 51% complete\nVipsImage: killed for image");
    });
    await prepareModelRequestImages(first, 90 * 1024);
    expect(first.input.filter(part => images.includes(part.image_url))).toHaveLength(1);
    expect(first.input.every(part => part.detail === "original")).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(90 * 1024);
    const second = body();
    await prepareModelRequestImages(second, 90 * 1024);
    expect(second.input.every(part => part.image_url.startsWith("data:image/webp;"))).toBe(true);
    expect(encode).toHaveBeenCalledTimes(3);
  });

  it("retains completed work and checks the remaining originals when the batch deadline expires", async () => {
    const images = await Promise.all([137, 138, 139, 140].map(size => pngImage(size)));
    const body = { input: images.map(image_url => ({ type: "input_image", image_url })) };
    const webp = codec.webp;
    const now = vi.spyOn(performance, "now").mockReturnValue(1);
    const encode = vi.spyOn(codec, "webp").mockImplementation(function (this: Sharp, options) {
      now.mockReturnValue(30_501);
      return webp.call(this, options);
    });
    await prepareModelRequestImages(body, 240 * 1024);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(body.input.filter(part => images.includes(part.image_url))).toHaveLength(3);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(240 * 1024);
  });

  it("never forwards a corrupt original on timeout, even with a valid header and enough room", async () => {
    const png = imageBytes(await pngImage(141));
    const truncated = `data:image/png;base64,${png.subarray(0, png.length - 1024).toString("base64")}`;
    const input = [await pngImage(142), truncated].map(image_url => ({ type: "input_image", image_url }));
    vi.spyOn(codec, "webp").mockImplementationOnce(() => {
      throw new Error("timeout: 12% complete");
    });
    await expect(prepareModelRequestImages({ input }, 100 * 1024)).rejects.toEqual(new ModelRequestImageError());
  });

  it("checks even small inline originals before allowing a timed-out batch to continue", async () => {
    const input = [
      "data:image/png;base64,PHN2Zy8+",
      await pngImage(146),
      await pngImage(147),
    ].map(image_url => ({ type: "input_image", image_url }));
    const before = structuredClone(input);
    vi.spyOn(codec, "webp").mockImplementationOnce(() => {
      throw new Error("timeout: 4% complete");
    });
    await expect(prepareModelRequestImages({ input }, 110 * 1024)).rejects.toEqual(new ModelRequestImageError());
    expect(input).toEqual(before);
  });

  it("rejects an invalid raster signature before invoking a decoder", async () => {
    const bytes = Buffer.from("RIFF0000WEBP", "ascii");
    bytes[0] = 0xd2;
    const image = `data:image/webp;base64,${bytes.toString("base64")}`;
    const body = { input: [{ type: "input_image", image_url: image }] };
    const encode = vi.spyOn(codec, "webp");
    await expect(prepareModelRequestImages(body, JSON.stringify(body).length - 1)).rejects.toEqual(new ModelRequestImageError());
    expect(encode).not.toHaveBeenCalled();
  });

  it("does not treat a validation timeout as a safe original or an ordinary size error", async () => {
    const image = await pngImage(143);
    const body = { input: [{ type: "input_image", image_url: image }] };
    vi.spyOn(codec, "toBuffer").mockRejectedValue(new Error("timeout: 3% complete"));
    await expect(prepareModelRequestImages(body, 8192)).rejects.toBeInstanceOf(ModelRequestImageTimeoutError);
  });

  it("stops a stalled batch at the hard deadline without writing late results", async () => {
    const image = await pngImage(144);
    const body = { input: [{ type: "input_image", image_url: image }] };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(codec, "toBuffer").mockImplementationOnce(() =>
      new Promise(resolve => setTimeout(() => resolve(Buffer.from("late result")), 35_001)),
    );
    const result = expect(prepareModelRequestImages(body, 8192)).rejects.toBeInstanceOf(ModelRequestImageTimeoutError);
    await vi.advanceTimersByTimeAsync(35_000);
    await result;
    await vi.advanceTimersByTimeAsync(1);
    expect(body.input[0]?.image_url === image).toBe(true);
  });

  it("cancels one request during a shared encoding without stopping the other request", async () => {
    const image = await pngImage(145);
    const first = { input: [{ type: "input_image", image_url: image }] };
    const second = structuredClone(first);
    const controller = new AbortController();
    const webp = codec.webp;
    const encode = vi.spyOn(codec, "webp").mockImplementationOnce(function (this: Sharp, options) {
      queueMicrotask(() => controller.abort());
      return webp.call(this, options);
    });
    await Promise.all([
      expect(prepareModelRequestImages(first, 8192, controller.signal)).rejects.toMatchObject({ name: "AbortError" }),
      prepareModelRequestImages(second, 8192),
    ]);
    expect(encode).toHaveBeenCalledOnce();
    expect(first.input[0]?.image_url === image).toBe(true);
    expect(second.input[0]?.image_url).toMatch(/^data:image\/webp;base64,/u);
  });

  it("uses bounded lossy encoding for dense images while retaining original dimensions", async () => {
    const pixels = Buffer.alloc(256 * 256 * 3);
    fillNoise(pixels);
    const png = await sharp(pixels, { raw: { width: 256, height: 256, channels: 3 } }).png().toBuffer();
    const part = { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}`, detail: "original" };
    const body = { input: [{ role: "user", content: [part] }] };

    await prepareModelRequestImages(body, 100 * 1024);

    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(100 * 1024);
    expect(await sharp(imageBytes(part.image_url)).metadata()).toMatchObject({ width: 256, height: 256 });
    expect(part.detail).toBe("original");
  });

  it("applies EXIF orientation so displayed coordinates survive metadata removal", async () => {
    const png = await sharp({ create: { width: 512, height: 768, channels: 3, background: "#563398" } })
      .withMetadata({ orientation: 6 }).png({ compressionLevel: 0 }).toBuffer();
    const part = { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}` };

    await prepareModelRequestImages({ input: [part] }, 128 * 1024);

    expect(await sharp(imageBytes(part.image_url)).metadata()).toMatchObject({ width: 768, height: 512 });
  });

  it("rejects excess non-image bytes instead of deleting messages or truncating text", async () => {
    const body = { input: [{ type: "input_text", text: "文".repeat(300) }] };
    const before = JSON.stringify(body);
    await expect(prepareModelRequestImages(body, 512)).rejects.toBeInstanceOf(ModelRequestBodyTooLargeError);
    expect(JSON.stringify(body)).toBe(before);
  });

  it("rejects a request that cannot fit after all bounded encoding attempts", async () => {
    const image = await pngImage(128);
    const part = { type: "input_image", image_url: image };
    await expect(prepareModelRequestImages({ input: [part] }, 96)).rejects.toBeInstanceOf(ModelRequestBodyTooLargeError);
  });

  it.each([
    `data:image/png;base64,${"图".repeat(64)}`,
    "data:image/png;base64,%%%invalid%%%",
    `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64")}`,
    `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
    `data:image/png;base64,${Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString("base64")}`,
  ])("redacts invalid or disguised image decoder errors", async (image) => {
    const body = { input: [{ type: "input_image", image_url: image }] };
    const limit = Buffer.byteLength(JSON.stringify(body)) - 1;
    await expect(prepareModelRequestImages(body, limit)).rejects.toEqual(new ModelRequestImageError());
  });

  it("stops preparing images when the client aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    const body = { input: [{ type: "input_image", image_url: await pngImage(128) }] };
    await expect(prepareModelRequestImages(body, 16 * 1024, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});

function fillNoise(pixels: Buffer): void {
  let seed = 17;
  for (let index = 0; index < pixels.length; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[index] = seed >>> 24;
  }
}

async function pngImage(size: number, channels: 3 | 4 = 3): Promise<string> {
  const png = await sharp({ create: { width: size, height: size, channels, background: { r: 120, g: 160, b: 200, alpha: 0.5 } } })
    .png({ compressionLevel: 0 }).toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

function imageBytes(url: string): Buffer {
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}
