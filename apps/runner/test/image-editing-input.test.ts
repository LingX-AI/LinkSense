import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"
import sharp from "sharp"
import { imageGenerationRequestSchema, imageGenerationTimeouts } from "@linksense/shared"

import { imageGenerationCoreMcpModule } from "../src/mcp/core-services/image-generation-service.js"

const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
const conversationId = "01900000-0000-7000-8000-000000000001"
const roots: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function harness(generated = original) {
  const root = await mkdtemp(join(tmpdir(), "linksense-image-edit-"))
  roots.push(root)
  await mkdir(join(root, "attachments"))
  await writeFile(join(root, "attachments", "original.png"), original)
  const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/generate")) imageGenerationRequestSchema.parse(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify(
    String(url).endsWith("/generate") ? {
      success: true, provider: "openai", model: "gpt-image-2", image_count: 1,
      unit_price: "0.25", total_cost: "0.25", currency: "USD",
      transparency: { requested: false, strategy: "none", chroma_key: null },
      images: [{ data_base64: generated.toString("base64"), mime_type: "image/png", display_name: "Edited portrait.png", has_transparency: false }],
    } : {
      success: true, artifact_id: "01900000-0000-7000-8000-000000000010",
      file_id: "01900000-0000-7000-8000-000000000011", display_name: "Edited portrait.png",
      download_card_event_id: "01900000-0000-7000-8000-000000000012",
    },
  ), { headers: { "content-type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetchMock)
  const module = imageGenerationCoreMcpModule.create({ workspaceRoot: root, environment: {
    LINKSENSE_IMAGE_GENERATION_ENDPOINT: "http://images.example.test/generate",
    LINKSENSE_IMAGE_GENERATION_TOKEN: "image-token-000000000000000000000000000000",
    LINKSENSE_FILE_SERVICE_ENDPOINT: "http://files.example.test/register",
    LINKSENSE_FILE_SERVICE_TOKEN: "files-token-000000000000000000000000000000",
    LINKSENSE_CONVERSATION_ID: conversationId,
  } })
  const call = (argumentsValue: Record<string, unknown>, signal = new AbortController().signal) => module.callTool({
    toolName: "generate_image", argumentsValue: { prompt: "Change the background", image_name: "Edited portrait", ...argumentsValue },
    signal,
  })
  return { root, fetchMock, call }
}

describe("image editing file boundary", () => {
  it("submits four task files together for a single output and registers exactly one artifact", async () => {
    const { root, fetchMock, call } = await harness()
    const paths = ["attachments/1.png", "attachments/2.png", "attachments/3.png", "attachments/4.png"]
    const inputs = await Promise.all(paths.map(async (path, index) => {
      const png = await sharp({ create: { width: index + 1, height: 1, channels: 3, background: "red" } }).png().toBuffer()
      await writeFile(join(root, path), png)
      return { mime_type: "image/png", data_base64: png.toString("base64") }
    }))
    const timer = vi.spyOn(AbortSignal, "timeout")
    try {
      const result = await call({ input_images: paths, count: 1 })
      expect(result.isError).toBe(false)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ input_images: inputs, count: 1 })
      expect(timer).toHaveBeenCalledWith(imageGenerationTimeouts.mcpHelperMs)
      expect(timer).toHaveBeenCalledWith(imageGenerationTimeouts.artifactRegistrationMs)
      expect(fetchMock.mock.calls[0]?.[1]).toHaveProperty("dispatcher")
      expect((await call({ input_images: [...paths, paths[0]], count: 1 })).isError).toBe(true)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally { timer.mockRestore() }
  })

  it("returns the original refusal without removing inputs, retrying, or registering an artifact", async () => {
    const { fetchMock, call } = await harness()
    const failure = { code: "IMAGE_GENERATION_PROVIDER_REJECTED", retryable: false, provider_message: "Only one input is supported." }
    fetchMock.mockResolvedValueOnce(Response.json(failure, { status: 422 }))
    const result = await call({ input_images: ["attachments/original.png", "attachments/original.png"] })
    expect(result).toMatchObject({ isError: true, content: [{ text: JSON.stringify(failure) }] })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("propagates cancellation during inference even when the relay returns a late success", async () => {
    const { fetchMock, call } = await harness()
    const caller = new AbortController()
    const send = fetchMock.getMockImplementation()
    if (!send) throw new Error("Missing test transport")
    fetchMock.mockImplementationOnce(async (...args) => {
      caller.abort()
      return send(...args)
    })
    await expect(call({ input_images: ["attachments/original.png"] }, caller.signal)).rejects.toMatchObject({ name: "AbortError" })
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("reports a timed-out response body without a second generation", async () => {
    const { fetchMock, call } = await harness()
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException("expired", "TimeoutError")) },
    })))
    expect(await call({ input_images: ["attachments/original.png"] })).toMatchObject({
      isError: true, content: [{ text: JSON.stringify({ code: "IMAGE_GENERATION_UNAVAILABLE", retryable: true }) }],
    })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("generates a 4 MiB PNG, edits an original WebP and edits the generated artifact again", async () => {
    const generated = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: "blue" } }).png({ compressionLevel: 0 }).toBuffer()
    expect(generated.length).toBeGreaterThan(4 * 1024 * 1024)
    const { root, fetchMock, call } = await harness(generated)
    const webp = await sharp(original).webp().toBuffer()
    await writeFile(join(root, "attachments/original.webp"), webp)
    const first = await call({})
    expect(first.isError).toBe(false)
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).not.toHaveProperty("input_images")
    const registration = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { workspaceRelativePath: string }
    expect((await readFile(join(root, registration.workspaceRelativePath))).equals(generated)).toBe(true)
    expect((await call({ input_images: ["attachments/original.webp"] })).isError).toBe(false)
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({ input_images: [{ mime_type: "image/webp", data_base64: webp.toString("base64") }] })
    expect((await call({ input_images: [registration.workspaceRelativePath] })).isError).toBe(false)
    expect(JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))).toMatchObject({ input_images: [{ mime_type: "image/png", data_base64: generated.toString("base64") }] })
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it.each([
    { code: "INTERNAL_ERROR", retryable: false },
    { error_code: "INTERNAL_ERROR", message: "synthetic-private-token" },
    { code: "UNKNOWN_FAILURE", retryable: true },
  ])("returns an API internal failure as a non-retryable tool error: %j", async (body) => {
    const { fetchMock, call } = await harness()
    fetchMock.mockResolvedValueOnce(Response.json(body, { status: 500 }))
    const result = await call({ input_images: ["attachments/original.png"] })
    expect(result).toMatchObject({ isError: true, content: [{ text: JSON.stringify({ code: "INTERNAL_ERROR", retryable: false }) }] })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("does not invite retries after an unexpected local RangeError", async () => {
    const { fetchMock, call } = await harness()
    fetchMock.mockRejectedValueOnce(new RangeError("Maximum call stack size exceeded; synthetic-private-token"))
    const result = await call({})
    expect(result).toMatchObject({ isError: true, content: [{ text: JSON.stringify({ code: "INTERNAL_ERROR", retryable: false }) }] })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it.each([500, 502])("does not turn an unreadable API error (%i) into a retryable tool failure", async (status) => {
    const { fetchMock, call } = await harness()
    fetchMock.mockResolvedValueOnce(new Response("<html>synthetic-private-token</html>", { status }))
    expect(await call({})).toMatchObject({ isError: true, content: [{ text: JSON.stringify({ code: "INTERNAL_ERROR", retryable: false }) }] })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("keeps a transport failure retryable without issuing another request", async () => {
    const { fetchMock, call } = await harness()
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed; synthetic-private-token"))
    const result = await call({})
    expect(result).toMatchObject({ isError: true, content: [{ text: JSON.stringify({ code: "IMAGE_GENERATION_UNAVAILABLE", retryable: true }) }] })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("sends exact original bytes, registers a new image and allows editing that result again", async () => {
    const { root, fetchMock, call } = await harness()
    const first = await call({ input_images: ["attachments/original.png"] })
    expect(first.isError).toBe(false)
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      input_images: [{ mime_type: "image/png", data_base64: original.toString("base64") }],
    })
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).not.toContain("attachments/original.png")
    const registration = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { workspaceRelativePath: string }
    expect(await readFile(join(root, registration.workspaceRelativePath))).toEqual(original)
    expect(await readFile(join(root, "attachments/original.png"))).toEqual(original)
    expect((await call({ input_images: [registration.workspaceRelativePath] })).isError).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it.each(["../private.png", "/etc/passwd", "https://example.test/image.png", "attachments/missing.png", "attachments"])(
    "rejects unsafe or missing image %s before any network call", async (inputPath) => {
      const { fetchMock, call } = await harness()
      expect((await call({ input_images: [inputPath] })).isError).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each(["file", "directory"])("rejects a symbolic link through a %s", async (kind) => {
    const { root, fetchMock, call } = await harness()
    if (kind === "file") await symlink(join(root, "attachments/original.png"), join(root, "attachments/link.png"))
    else await symlink(join(root, "attachments"), join(root, "linked"))
    const result = await call({ input_images: [kind === "file" ? "attachments/link.png" : "linked/original.png"] })
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("IMAGE_GENERATION_INPUT_INVALID") }] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects non-image bytes and a different conversation without a provider request", async () => {
    const { root, fetchMock, call } = await harness()
    await writeFile(join(root, "attachments/fake.png"), "private document")
    expect((await call({ input_images: ["attachments/fake.png"] })).isError).toBe(true)
    expect((await call({ conversation_id: "01900000-0000-7000-8000-000000000099", input_images: ["attachments/original.png"] })).isError).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("rejects images exceeding individual or combined byte limits", async () => {
    const { root, fetchMock, call } = await harness()
    await writeFile(join(root, "attachments/large.png"), Buffer.alloc(8 * 1024 * 1024 + 1))
    expect((await call({ input_images: ["attachments/large.png"] })).isError).toBe(true)
    await writeFile(join(root, "attachments/padded.png"), Buffer.concat([original, Buffer.alloc(6 * 1024 * 1024)]))
    expect((await call({ input_images: ["attachments/padded.png", "attachments/padded.png"] })).isError).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
