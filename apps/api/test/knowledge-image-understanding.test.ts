import { createHash } from "node:crypto"

import sharp from "sharp"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createAssetReferenceId } from "../src/modules/knowledge-processing/asset-processor.js"
import {
  buildImageProjection,
  type ImageProjectionAsset,
} from "../src/modules/knowledge-processing/image-projection.js"
import {
  createImageUnderstandingProviderOptions,
  type ImageUnderstandingClient,
  VercelAiImageUnderstandingClient,
} from "../src/modules/knowledge-processing/image-understanding-client.js"
import {
  hasReasoningEvidence,
  resolveImageThinkingStrategy,
} from "../src/modules/knowledge-processing/image-thinking-policy.js"
import { KnowledgeProcessingError } from "../src/modules/knowledge-processing/errors.js"
import { buildKnowledgeParents } from "../src/modules/knowledge-processing/parent-builder.js"
import type { HybridChunkResult } from "../src/modules/knowledge-processing/docling-hybrid.js"
import {
  createImageUnderstandingSnapshot,
  type ResolvedImageUnderstandingRuntime,
} from "../src/modules/system/image-understanding-settings.js"

const ORIGINAL_SHA256 = "a".repeat(64)
const FIRST_SAFE_SHA256 = "b".repeat(64)
const SECOND_SAFE_SHA256 = "c".repeat(64)
const THIRD_SAFE_SHA256 = "d".repeat(64)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("image-model configuration probe", () => {
  it.each([
    ["https://models.example.test/proxy", "https://models.example.test/proxy/v1"],
    ["https://models.example.test/proxy/v1", "https://models.example.test/proxy"],
  ])("adapts /v1 for the scoped image-model endpoint %s", async (baseUrl, resolvedBaseUrl) => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input) =>
      String(input) === `${resolvedBaseUrl}/chat/completions`
        ? imageModelResponse(JSON.stringify({ description: "A document image." }))
        : new Response(null, { status: 404 }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(new VercelAiImageUnderstandingClient().describe(imageUnderstandingInput(), {
      ...runtime("openai_compatible", "qwen3.8-flash", "vllm_qwen_disabled"), baseUrl,
    })).resolves.toEqual({ description: "A document image." })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[1]).toEqual(fetchMock.mock.calls[0]?.[1])
    expect(fetchMock.mock.calls[1]?.[1]?.redirect).toBe("error")
  })

  it("sends Alibaba a strictly decodable PNG above the Qwen minimum dimensions", async () => {
    let serializedRequestBody = ""
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        serializedRequestBody = String(init?.body ?? "")
        return new Response(
          JSON.stringify({
            id: "probe-response",
            created: 1,
            model: "qwen3.7-flash",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    description:
                      "A deterministic configuration image with contrasting color blocks.",
                  }),
                },
              },
            ],
            usage: {
              prompt_tokens: 20,
              completion_tokens: 30,
              total_tokens: 50,
              completion_tokens_details: { reasoning_tokens: 0 },
            },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        )
      }),
    )

    await new VercelAiImageUnderstandingClient().probe({
      ...runtime("alibaba", "qwen3.7-flash", "alibaba_disabled"),
      baseUrl: "https://models.example.test/v1",
    })

    expect(JSON.parse(serializedRequestBody)).toMatchObject({
      enable_thinking: false,
      response_format: { type: "json_object" },
    })
    expect(JSON.parse(serializedRequestBody)).not.toHaveProperty(
      "response_format.json_schema",
    )
    expect(serializedRequestBody).toContain(
      "used directly as both Markdown image alternative text and retrieval text",
    )
    expect(serializedRequestBody).toContain('\\"description\\"')
    expect(serializedRequestBody).not.toContain('"searchable_text"')
    expect(serializedRequestBody).not.toContain('"context_relation"')
    expect(serializedRequestBody).not.toContain('"decorative"')
    const imageMatch = /data:image\/png;base64,([A-Za-z0-9+/=]+)/u.exec(
      serializedRequestBody,
    )
    if (!imageMatch?.[1]) throw new Error("probe PNG data URL was not sent")
    const image = Buffer.from(imageMatch[1], "base64")
    const metadata = await sharp(image, { failOn: "error" }).metadata()
    await expect(
      sharp(image, { failOn: "error" }).raw().toBuffer(),
    ).resolves.not.toHaveLength(0)
    expect(metadata).toMatchObject({ format: "png" })
    expect(metadata.width).toBeGreaterThan(10)
    expect(metadata.height).toBeGreaterThan(10)
  })

  it("retries invalid output twice, includes validation feedback, and accepts the third response", async () => {
    const requestBodies: string[] = []
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_input, init) => {
        requestBodies.push(String(init?.body ?? ""))
        return imageModelResponse(
          JSON.stringify([{ description: "Unexpected array wrapper." }]),
        )
      })
      .mockImplementationOnce(async (_input, init) => {
        requestBodies.push(String(init?.body ?? ""))
        return imageModelResponse(JSON.stringify({ wrong_field: "Missing." }))
      })
      .mockImplementationOnce(async (_input, init) => {
        requestBodies.push(String(init?.body ?? ""))
        return imageModelResponse(
          JSON.stringify({ description: "A valid document image." }),
        )
      })
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      new VercelAiImageUnderstandingClient().describe(
        imageUnderstandingInput(),
        runtime("openai_compatible", "qwen3.8-flash", "vllm_qwen_disabled"),
      ),
    ).resolves.toEqual({ description: "A valid document image." })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(requestBodies[0]).not.toContain("Correction required:")
    expect(requestBodies[1]).toContain("Correction required:")
    expect(requestBodies[1]).toContain(
      "previous response failed schema validation",
    )
    expect(requestBodies[1]).toContain("expected object, received array")
    expect(requestBodies[2]).toContain("Correction required:")
    expect(requestBodies[2]).toContain("description")
  })

  it("fails after retrying invalid JSON output exactly twice", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        imageModelResponse(
          JSON.stringify([
            {
              type: "object",
              properties: { description: { type: "string" } },
            },
          ]),
        ),
      )
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      new VercelAiImageUnderstandingClient().describe(
        imageUnderstandingInput(),
        runtime("openai_compatible", "qwen3.8-flash", "vllm_qwen_disabled"),
      ),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_IMAGE_MODEL_OUTPUT_INVALID" })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe("image-model request timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // Node's native AbortSignal timer needs to use the controllable test clock.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController()
      setTimeout(
        () => controller.abort(new DOMException("Timed out", "TimeoutError")),
        milliseconds,
      )
      return controller.signal
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("accepts an image description returned just before the five-minute deadline", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          setTimeout(
            () =>
              resolve(
                imageModelResponse(
                  JSON.stringify({ description: "A document image." }),
                ),
              ),
            299_999,
          )
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          )
        }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const result = new VercelAiImageUnderstandingClient()
      .describe(
        imageUnderstandingInput(),
        runtime("openai_compatible", "qwen3.8-flash", "vllm_qwen_disabled"),
      )
      .then(
        (description) => ({ description }),
        (error: unknown) => ({ error }),
      )

    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(239_999)

    await expect(result).resolves.toEqual({
      description: { description: "A document image." },
    })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it("aborts a pending image request at five minutes and reports model unavailability", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          )
        }),
    )
    vi.stubGlobal("fetch", fetchMock)
    const result = expect(
      new VercelAiImageUnderstandingClient().describe(
        imageUnderstandingInput(),
        runtime("openai_compatible", "qwen3.8-flash", "vllm_qwen_disabled"),
      ),
    ).rejects.toMatchObject({
      code: "KNOWLEDGE_IMAGE_MODEL_UNAVAILABLE",
      retryable: true,
    })

    await vi.advanceTimersByTimeAsync(299_999)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    await result
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})

describe("knowledge image projection", () => {
  it("places multiple assets in the exact Hybrid docItems order without changing the display source", async () => {
    const input = projectionFixture()
    const client = disabledClient()

    const projection = await buildImageProjection({
      ...input,
      snapshot: createImageUnderstandingSnapshot(null),
      runtime: null,
      client,
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(client.describe).not.toHaveBeenCalled()
    expect(projection.images).toHaveLength(2)
    expect(projection.chunks[0]?.text).toContain("Before")
    const secondImagePosition =
      projection.chunks[0]?.text.indexOf(input.assets[1]!.assetReferenceId) ??
      -1
    const firstImagePosition =
      projection.chunks[0]?.text.indexOf(input.assets[0]!.assetReferenceId) ??
      -1
    expect(secondImagePosition).toBeGreaterThan(-1)
    expect(firstImagePosition).toBeGreaterThan(secondImagePosition)
    expect(
      projection.chunks[0]?.text.match(/!\[Employee photographs\]\(kb-asset:\/\//gu),
    ).toHaveLength(2)
    expect(projection.chunks[0]?.text).not.toContain("> 图片描述：")
    expect(projection.chunks[0]?.text).not.toContain("> 可检索信息：")
    expect(projection.chunks[0]?.text).not.toContain("> 与正文关系：")
    expect(projection.chunks[0]?.text).not.toContain("> 文档上下文：")
    expect(input.hybrid.chunks[0]?.text).toBe(
      "# People\n\nBefore ![IMAGE] middle ![IMAGE] after",
    )
  })

  it("recovers ordered body images when Hybrid omits their docItems but retains placeholders", async () => {
    const input = projectionFixture()
    hostPicturesInText(input.doclingJson, 0, [0, 1], 1)
    input.hybrid.chunks[0] = {
      ...input.hybrid.chunks[0]!,
      docItems: ["#/texts/0"],
    }

    const projection = await buildImageProjection({
      ...input,
      snapshot: createImageUnderstandingSnapshot(null),
      runtime: null,
      client: disabledClient(),
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(projection.images.map((image) => image.childChunkIndex)).toEqual([0, 0])
    const text = projection.chunks[0]!.text
    const firstPosition = text.indexOf(input.assets[0]!.assetReferenceId)
    const secondPosition = text.indexOf(input.assets[1]!.assetReferenceId)
    expect(firstPosition).toBeGreaterThan(-1)
    expect(secondPosition).toBeGreaterThan(firstPosition)
    expect(text).not.toContain("![IMAGE]")
  })

  it("recovers images in Docling body order instead of picture storage order", async () => {
    const input = projectionFixture()
    resolveFixtureRef(input.doclingJson, "#/pictures/0").prov = textItem(0, 2).prov
    resolveFixtureRef(input.doclingJson, "#/pictures/1").prov = textItem(1, 1).prov
    linkDocumentBody(input.doclingJson, [
      { ref: "#/texts/0", children: ["#/pictures/1"], pageNumber: 1 },
      { ref: "#/texts/1", children: ["#/pictures/0"], pageNumber: 2 },
    ])
    input.hybrid.chunks = [
      {
        ...input.hybrid.chunks[0]!,
        chunkIndex: 0,
        text: "Body B ![IMAGE]",
        rawText: "Body B ![IMAGE]",
        docItems: ["#/texts/0"],
        pageNumbers: [1],
      },
      {
        ...input.hybrid.chunks[0]!,
        chunkIndex: 1,
        text: "Body A ![IMAGE]",
        rawText: "Body A ![IMAGE]",
        docItems: ["#/texts/1"],
        pageNumbers: [2],
      },
    ]

    const projection = await buildImageProjection({
      ...input,
      snapshot: createImageUnderstandingSnapshot(null),
      runtime: null,
      client: disabledClient(),
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(projection.images.map((image) => image.selfRef)).toEqual([
      "#/pictures/1",
      "#/pictures/0",
    ])
    expect(projection.chunks[0]?.text).toContain(input.assets[1]!.assetReferenceId)
    expect(projection.chunks[0]?.text).not.toContain(input.assets[0]!.assetReferenceId)
    expect(projection.chunks[1]?.text).toContain(input.assets[0]!.assetReferenceId)
    expect(projection.chunks[1]?.text).not.toContain(input.assets[1]!.assetReferenceId)
  })

  it("accepts valid body order with an exact anchor after a recovered image", async () => {
    const input = projectionFixture()
    resolveFixtureRef(input.doclingJson, "#/pictures/0").prov = textItem(0, 2).prov
    resolveFixtureRef(input.doclingJson, "#/pictures/1").prov = textItem(1, 1).prov
    linkDocumentBody(input.doclingJson, [
      { ref: "#/texts/0", children: ["#/pictures/1"], pageNumber: 1 },
      { ref: "#/pictures/0" },
    ])
    input.hybrid.chunks = [
      {
        ...input.hybrid.chunks[0]!,
        chunkIndex: 0,
        text: "Recovered B ![IMAGE]",
        rawText: "Recovered B ![IMAGE]",
        docItems: ["#/texts/0"],
        pageNumbers: [1],
      },
      {
        ...input.hybrid.chunks[0]!,
        chunkIndex: 1,
        text: "Exact A ![IMAGE]",
        rawText: "Exact A ![IMAGE]",
        docItems: ["#/pictures/0"],
        pageNumbers: [2],
      },
    ]

    const projection = await buildImageProjection({
      ...input,
      snapshot: createImageUnderstandingSnapshot(null),
      runtime: null,
      client: disabledClient(),
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(projection.images.map((image) => image.selfRef)).toEqual([
      "#/pictures/1",
      "#/pictures/0",
    ])
    expect(projection.images.map((image) => image.childChunkIndex)).toEqual([0, 1])
    expect(projection.chunks[0]?.text).toContain(input.assets[1]!.assetReferenceId)
    expect(projection.chunks[1]?.text).toContain(input.assets[0]!.assetReferenceId)
  })

  it.each([true, false])(
    "preserves a literal marker even with an unrelated trailing title (image=%s)",
    async (withImage) => {
      const input = projectionFixture()
      const literal = "The literal spelling is ![IMAGE]"
      const pictures = input.doclingJson.pictures
      if (!Array.isArray(pictures)) throw new Error("Missing fixture pictures")
      pictures.length = withImage ? 1 : 0
      input.assets.length = pictures.length
      const texts = placeInlinePictures(input, withImage ? [[0]] : [])
      const paragraph = "#/texts/" + texts.length
      input.doclingJson.texts = [
        ...texts.map((item) => ({ ...item, label: "title" })),
        {
          self_ref: paragraph,
          parent: ref("#/body"),
          label: "paragraph",
          text: literal,
          orig: literal,
        },
      ]
      input.doclingJson.body = {
        ...root("body"),
        children: [ref(paragraph), ...texts.map((item) => ref(item.self_ref))],
      }
      input.hybrid.chunks = [chunk(0, literal, [paragraph], [2])]
      const projection = await projectWithoutModel(input)
      expect(projection.images).toEqual([])
      expect(projection.chunks).toEqual(input.hybrid.chunks)
      expect(retrievalParents(projection.chunks)[0]?.parentText).toBe(literal)
    },
  )

  it("bounds recovered images by the surrounding exact chunk anchors", async () => {
    const input = projectionFixture()
    const thirdUri = "artifacts/third.png"
    const pictures = Reflect.get(input.doclingJson, "pictures")
    if (!Array.isArray(pictures)) throw new Error("Missing fixture pictures")
    pictures.push(picture(2, thirdUri, 3))
    linkDocumentBody(input.doclingJson, [
      { ref: "#/pictures/0" },
      { ref: "#/texts/0", children: ["#/pictures/1"], pageNumber: 2 },
      { ref: "#/pictures/2" },
    ])
    input.assets.push({
      assetReferenceId: createAssetReferenceId({
        originalSha256: ORIGINAL_SHA256,
        sourceUri: thirdUri,
        safeSha256: THIRD_SAFE_SHA256,
      }),
      safeSha256: THIRD_SAFE_SHA256,
      bytes: Buffer.from("third"),
    })
    input.hybrid.chunks = [
      {
        chunkIndex: 0,
        text: "First ![IMAGE]",
        rawText: "First ![IMAGE]",
        numTokens: 3,
        headings: ["First section"],
        captions: [],
        docItems: ["#/pictures/0"],
        pageNumbers: [1],
        metadata: {},
      },
      {
        chunkIndex: 1,
        text: "Recovered ![IMAGE]",
        rawText: "Recovered ![IMAGE]",
        numTokens: 3,
        headings: ["Recovered section"],
        captions: ["Recovered caption"],
        docItems: ["#/texts/0"],
        pageNumbers: [2],
        metadata: {},
      },
      {
        chunkIndex: 2,
        text: "Third ![IMAGE]",
        rawText: "Third ![IMAGE]",
        numTokens: 3,
        headings: ["Third section"],
        captions: [],
        docItems: ["#/pictures/2"],
        pageNumbers: [3],
        metadata: {},
      },
    ]

    const projection = await buildImageProjection({
      ...input,
      snapshot: createImageUnderstandingSnapshot(null),
      runtime: null,
      client: disabledClient(),
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(projection.images.map((image) => image.childChunkIndex)).toEqual([0, 1, 2])
    expect(projection.images[1]).toMatchObject({
      selfRef: "#/pictures/1",
      pageNumber: 2,
      headings: ["Recovered section"],
      captions: ["Recovered caption"],
    })
    expect(projection.chunks[1]?.text).toContain(input.assets[1]!.assetReferenceId)
    expect(projection.chunks[1]?.text).not.toContain("![IMAGE]")
  })

  it("recovers inline and exact images in a mixed chunk without moving the exact one", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[1]])
    input.hybrid.chunks = [
      chunk(0, "- Before ![IMAGE] after\n![IMAGE]", ["#/texts/0", "#/pictures/0"], [1, 2]),
    ]
    const projection = await projectWithoutModel(input)
    const [inline, exact] = projection.chunks[0]!.rawText.split("\n")
    expect(inline).toContain(input.assets[1]!.assetReferenceId)
    expect(exact).toContain(input.assets[0]!.assetReferenceId)
  })

  it("skips only the conflicting inline picture in a mixed chunk", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [
      chunk(0, "Uncertain ![IMAGE]\nLinked ![IMAGE]", ["#/texts/0", "#/pictures/1"], [2]),
    ]
    const projection = await projectWithoutModel(input)
    expect(projection.images.map((image) => image.selfRef)).toEqual(["#/pictures/1"])
    expect(projection.chunks[0]?.rawText).toMatch(/^Uncertain \nLinked !\[/u)
    expect(projection.chunks[0]?.text).toContain(input.assets[1]!.assetReferenceId)
  })

  it("never guesses positions when mixed source order contradicts the Docling body", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [
      chunk(0, "Before ![IMAGE] after ![IMAGE]", ["#/pictures/1", "#/texts/0"], [1, 2]),
    ]
    const projection = await projectWithoutModel(input)
    expect(projection.images).toEqual([])
    expect(projection.chunks[0]?.rawText).toContain("Before")
    expect(projection.chunks[0]?.text).not.toContain("kb-asset:")
  })

  it("preserves old exact refs and unrelated text when a body link is missing", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    resolveFixtureRef(input.doclingJson, "#/pictures/0").parent = null
    input.hybrid.chunks = [
      chunk(0, "Uncertain ![IMAGE]", ["#/texts/0"], [1]),
      chunk(1, "Exact ![IMAGE]", ["#/pictures/1"], [2]),
    ]
    const projection = await projectWithoutModel(input)
    expect(projection.images.map((image) => image.selfRef)).toEqual(["#/pictures/1"])
    expect(projection.chunks[0]).toEqual(input.hybrid.chunks[0])
    expect(projection.chunks[1]?.text).toContain(input.assets[1]!.assetReferenceId)
  })

  it.each([true, false])(
    "distinguishes an inline heading image from a literal ahead of a body picture (inline=%s)",
    async (inline) => {
      const input = projectionFixture()
      placeInlinePictures(input, [[0]])
      const heading = "Header ![IMAGE]"
      const text = inline ? "" : heading
      input.doclingJson.texts = [
        {
          ...textItem(0, 1),
          label: "section_header",
          level: 1,
          parent: ref("#/body"),
          children: inline ? [ref("#/groups/0")] : [],
          text,
          orig: text,
        },
        { ...textItem(1, 1), text: "Header ", orig: "Header ", parent: ref("#/groups/0") },
      ]
      resolveFixtureRef(input.doclingJson, "#/groups/0").children = [
        ref("#/texts/1"),
        ref("#/pictures/0"),
      ]
      input.hybrid.chunks = [
        {
          ...chunk(0, "![IMAGE]", ["#/pictures/1"], [2]),
          text: heading + "\n![IMAGE]",
          headings: [heading],
        },
      ]
      const projection = await projectWithoutModel(input)
      expect(projection.images.map((image) => image.selfRef)).toEqual(["#/pictures/1"])
      const projected = projection.chunks[0]!
      expect(projected.rawText).toContain(input.assets[1]!.assetReferenceId)
      const title = inline ? "Header" : heading
      expect(projected.headings).toEqual([title])
      expect(projected.text).toBe(title + "\n" + projected.rawText)
      expect(retrievalParents(projection.chunks)[0]?.parentText).toBe(
        "# " + title + "\n\n" + projected.rawText,
      )
    },
  )

  it("uses rich table cell references to recover images in rendered cell order", async () => {
    const input = projectionFixture()
    const texts = placeInlinePictures(input, [[0], [1]])
    for (const item of texts) item.parent = ref("#/tables/0")
    input.doclingJson.body = { ...root("body"), children: [ref("#/tables/0")] }
    input.doclingJson.tables = [
      {
        self_ref: "#/tables/0",
        label: "table",
        parent: ref("#/body"),
        children: texts.map((item) => ref(item.self_ref)),
        data: {
          num_rows: 1,
          num_cols: 2,
          table_cells: texts.map((item, index) => ({
            start_row_offset_idx: 0,
            end_row_offset_idx: 1,
            start_col_offset_idx: 1 - index,
            end_col_offset_idx: 2 - index,
            ref: ref(item.self_ref),
            text: "",
          })),
        },
      },
    ]
    input.hybrid.chunks = [chunk(0, "| ![IMAGE] | ![IMAGE] |", ["#/tables/0"], [1, 2])]
    const projection = await projectWithoutModel(input)
    const cells = projection.chunks[0]!.rawText.split("|")
    expect(cells[1]).toContain(input.assets[1]!.assetReferenceId)
    expect(cells[2]).toContain(input.assets[0]!.assetReferenceId)
  })

  it("skips a page conflict before calling the model, retaining subsequent image indexes and body text", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [
      chunk(0, "![IMAGE]", ["#/texts/0"], [2]),
      chunk(1, "Useful text ![IMAGE]", ["#/pictures/1"], [2]),
    ]
    const describe = vi.fn(async () => ({ description: "Second picture" }))
    const projection = await buildImageProjection({
      ...input,
      snapshot: { ...createImageUnderstandingSnapshot(null), enabled: true },
      runtime: runtime("openai", "gpt-4o", "non_reasoning_model"),
      client: { ...disabledClient(), describe },
      concurrency: 1,
      projectionMaximumTokens: 3_000,
    })
    expect(describe).toHaveBeenCalledOnce()
    expect(describe).toHaveBeenCalledWith(
      expect.objectContaining({ image: input.assets[1]!.bytes, nearbyText: "Useful text" }),
      expect.anything(),
      expect.anything(),
    )
    expect(projection.images).toMatchObject([
      { selfRef: "#/pictures/1", childChunkIndex: 0 },
    ])
    expect(projection.chunks).toMatchObject([{ chunkIndex: 0 }])
    expect(retrievalParents(projection.chunks)[0]?.parentText).toContain(
      "Useful text ![Second picture]",
    )
  })

  it("keeps the surrounding prose when page evidence contradicts an inline image", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [chunk(0, "Useful ![IMAGE] text", ["#/texts/0"], [2])]
    const projection = await projectWithoutModel(input)
    expect(projection.images).toEqual([])
    expect(projection.chunks[0]?.text).toBe("Useful  text")
    expect(projection.chunks[0]?.rawText).toBe("Useful  text")
  })

  it("does not guess which split of an owner contains the picture", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0], [1]])
    input.hybrid.chunks = [
      chunk(0, "Left ![IMAGE]", ["#/texts/0"], [1]),
      chunk(1, "Right ![IMAGE]", ["#/texts/0"], [1]),
    ]
    const projection = await projectWithoutModel(input)
    expect(projection.images).toEqual([])
    expect(projection.chunks.map((part) => part.rawText.trim())).toEqual(["Left", "Right"])
  })

  it("keeps exact images even when another picture in the same source has no rendered slot", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [
      chunk(0, "Body\n![IMAGE]", ["#/texts/0", "#/pictures/1"], [1, 2]),
    ]
    const projection = await projectWithoutModel(input)
    expect(projection.images.map((image) => image.selfRef)).toEqual(["#/pictures/1"])
    expect(projection.chunks[0]?.rawText).toContain(input.assets[1]!.assetReferenceId)
  })

  it("omits only generated markers when there are fewer slots than unlinked pictures", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0, 1]])
    input.hybrid.chunks = [chunk(0, "Useful text ![IMAGE]", ["#/texts/0"], [1, 2])]
    const projection = await projectWithoutModel(input)
    expect(projection.images).toEqual([])
    expect(projection.chunks[0]?.rawText.trim()).toBe("Useful text")
  })

  it("does not recover across a contradictory exact anchor", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [
      chunk(0, "![IMAGE]", ["#/pictures/1"], [2]),
      chunk(1, "Useful text ![IMAGE]", ["#/texts/0"], [1]),
    ]
    const projection = await projectWithoutModel(input)
    expect(projection.images.map((image) => image.selfRef)).toEqual(["#/pictures/1"])
    expect(projection.chunks[1]?.rawText.trim()).toBe("Useful text")
  })

  it("never pairs a table literal with a nested picture whose own marker was omitted", async () => {
    const input = projectionFixture()
    const texts = placeInlinePictures(input, [[0]])
    texts[0]!.parent = ref("#/tables/0")
    input.doclingJson.body = { ...root("body"), children: [ref("#/tables/0")] }
    input.doclingJson.tables = [
      {
        self_ref: "#/tables/0",
        label: "table",
        parent: ref("#/body"),
        children: [ref("#/texts/0")],
        data: {
          num_rows: 1,
          num_cols: 2,
          table_cells: [
            {
              start_row_offset_idx: 0,
              end_row_offset_idx: 1,
              start_col_offset_idx: 0,
              end_col_offset_idx: 1,
              text: "Literal ![IMAGE]",
            },
            {
              start_row_offset_idx: 0,
              end_row_offset_idx: 1,
              start_col_offset_idx: 1,
              end_col_offset_idx: 2,
              ref: ref("#/texts/0"),
              text: "",
            },
          ],
        },
      },
    ]
    input.hybrid.chunks = [chunk(0, "| Literal ![IMAGE] | |", ["#/tables/0"], [1])]
    const projection = await projectWithoutModel(input)
    expect(projection.images).toEqual([])
    expect(projection.chunks).toEqual(input.hybrid.chunks)
  })

  it("preserves a literal marker ahead of an inline image in the same chunk", async () => {
    const input = projectionFixture()
    const texts = placeInlinePictures(input, [[0]])
    const literal = "Literal ![IMAGE]"
    input.doclingJson.texts = [
      ...texts,
      { ...textItem(1, 1), text: literal, orig: literal, parent: ref("#/groups/0") },
    ]
    resolveFixtureRef(input.doclingJson, "#/groups/0").children = [
      ref("#/texts/1"),
      ref("#/pictures/0"),
    ]
    input.hybrid.chunks = [chunk(0, literal + " ![IMAGE]", ["#/texts/0"], [1])]
    const projection = await projectWithoutModel(input)
    expect(projection.chunks[0]?.rawText).toMatch(
      /^Literal !\[IMAGE\] !\[.*\]\(kb-asset:\/\//u,
    )
    expect(projection.chunks[0]?.text).toContain(input.assets[0]!.assetReferenceId)
  })

  it("returns a coverage error if no usable body remains after skipping a picture", async () => {
    const input = projectionFixture()
    placeInlinePictures(input, [[0]])
    input.hybrid.chunks = [chunk(0, "![IMAGE]", ["#/texts/0"], [2])]
    await expect(projectWithoutModel(input)).rejects.toMatchObject({
      code: "KNOWLEDGE_DOCUMENT_COVERAGE_INVALID",
    })
  })

  it("adds one objective multimodal description per image at that image's exact position", async () => {
    const input = projectionFixture()
    const client: ImageUnderstandingClient = {
      probe: vi.fn(async () => undefined),
      describe: vi.fn(async ({ image }) => {
        const marker = image.equals(Buffer.from("first")) ? "first" : "second"
        return {
          description: `${marker} factual description`,
        }
      }),
    }
    const snapshot = {
      ...createImageUnderstandingSnapshot(null),
      enabled: true,
      revision: 1,
      provider: "openai" as const,
      model: "gpt-4o",
      endpoint_identifier: "provider-default:openai",
      thinking_strategy: "non_reasoning_model" as const,
    }

    const projection = await buildImageProjection({
      ...input,
      snapshot,
      runtime: runtime("openai", "gpt-4o", "non_reasoning_model"),
      client,
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(client.describe).toHaveBeenCalledTimes(2)
    expect(projection.chunks[0]?.text).toContain("second factual description")
    expect(projection.chunks[0]?.text).toContain("first factual description")
    expect(projection.chunks[0]?.text).not.toContain("> 图片描述：")
    expect(projection.chunks[0]?.text).not.toContain("> 可检索信息：")
    expect(projection.chunks[0]?.text).not.toContain("> 与正文关系：")
    expect(projection.chunks[0]?.text).not.toContain("> 文档上下文：")
    expect(
      projection.images.map((image) => image.description?.description),
    ).toEqual(["first factual description", "second factual description"])
  })

  it("fails closed instead of guessing when placeholder coverage is ambiguous", async () => {
    const input = projectionFixture()
    input.hybrid.chunks[0] = {
      ...input.hybrid.chunks[0]!,
      text: "Only one [IMAGE]",
      rawText: "Only one [IMAGE]",
    }

    await expect(
      buildImageProjection({
        ...input,
        snapshot: createImageUnderstandingSnapshot(null),
        runtime: null,
        client: disabledClient(),
        concurrency: 1,
        projectionMaximumTokens: 3_000,
      }),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_IMAGE_POSITION_INVALID" })
  })

  it("allows an unchunked non-body image while retaining exact asset reconciliation", async () => {
    const input = projectionFixture()
    const furnitureUri = "artifacts/header-logo.png"
    const pictures = Reflect.get(input.doclingJson, "pictures")
    if (!Array.isArray(pictures)) throw new Error("Missing fixture pictures")
    pictures.push({
      ...picture(2, furnitureUri, 1),
      content_layer: "furniture",
    })
    input.assets.push({
      assetReferenceId: createAssetReferenceId({
        originalSha256: ORIGINAL_SHA256,
        sourceUri: furnitureUri,
        safeSha256: THIRD_SAFE_SHA256,
      }),
      safeSha256: THIRD_SAFE_SHA256,
      bytes: Buffer.from("header-logo"),
    })
    const client = disabledClient()

    const projection = await buildImageProjection({
      ...input,
      snapshot: createImageUnderstandingSnapshot(null),
      runtime: null,
      client,
      concurrency: 2,
      projectionMaximumTokens: 3_000,
    })

    expect(client.describe).not.toHaveBeenCalled()
    expect(projection.images.map((image) => image.selfRef)).toEqual([
      "#/pictures/0",
      "#/pictures/1",
    ])
    expect(projection.chunks[0]?.text).not.toContain("![IMAGE]")
  })

  it("skips an unpositioned body image but still reconciles its asset", async () => {
    const input = projectionFixture()
    const bodyUri = "artifacts/unpositioned-body.png"
    const pictures = Reflect.get(input.doclingJson, "pictures")
    if (!Array.isArray(pictures)) throw new Error("Missing fixture pictures")
    pictures.push(picture(2, bodyUri, 1))
    input.assets.push({
      assetReferenceId: createAssetReferenceId({
        originalSha256: ORIGINAL_SHA256,
        sourceUri: bodyUri,
        safeSha256: THIRD_SAFE_SHA256,
      }),
      safeSha256: THIRD_SAFE_SHA256,
      bytes: Buffer.from("body-image"),
    })

    const projection = await projectWithoutModel(input)
    expect(projection.images.map((image) => image.selfRef)).toEqual([
      "#/pictures/0",
      "#/pictures/1",
    ])
    expect(projection.chunks[0]?.text).toContain("Before")
    input.assets.pop()
    await expect(projectWithoutModel(input)).rejects.toMatchObject({
      code: "KNOWLEDGE_IMAGE_POSITION_INVALID",
    })
  })

  it("rejects an exact image referenced by multiple chunks", async () => {
    const input = projectionFixture()
    input.hybrid.chunks.push({ ...input.hybrid.chunks[0]!, chunkIndex: 1 })
    await expect(projectWithoutModel(input)).rejects.toMatchObject({
      code: "KNOWLEDGE_IMAGE_POSITION_INVALID",
    })
  })

  it("still rejects an asset that has no Docling image candidate", async () => {
    const input = projectionFixture()
    input.assets.push({
      assetReferenceId: createAssetReferenceId({
        originalSha256: ORIGINAL_SHA256,
        sourceUri: "artifacts/orphan.png",
        safeSha256: THIRD_SAFE_SHA256,
      }),
      safeSha256: THIRD_SAFE_SHA256,
      bytes: Buffer.from("orphan"),
    })

    await expect(
      buildImageProjection({
        ...input,
        snapshot: createImageUnderstandingSnapshot(null),
        runtime: null,
        client: disabledClient(),
        concurrency: 2,
        projectionMaximumTokens: 3_000,
      }),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_IMAGE_POSITION_INVALID" })
  })

  it("honors cancellation before starting image-model calls", async () => {
    const input = projectionFixture()
    const controller = new AbortController()
    controller.abort()
    const client = disabledClient()
    const snapshot = {
      ...createImageUnderstandingSnapshot(null),
      enabled: true,
      revision: 1,
      provider: "openai" as const,
      model: "gpt-4o",
      endpoint_identifier: "provider-default:openai",
      thinking_strategy: "non_reasoning_model" as const,
    }

    await expect(
      buildImageProjection({
        ...input,
        snapshot,
        runtime: runtime("openai", "gpt-4o", "non_reasoning_model"),
        client,
        concurrency: 1,
        projectionMaximumTokens: 3_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_PROCESSING_CANCELLED" })
    expect(client.describe).not.toHaveBeenCalled()
  })

  it("cancels the remaining image calls after the first image fails", async () => {
    const input = projectionFixture()
    const client: ImageUnderstandingClient = {
      probe: vi.fn(async () => undefined),
      describe: vi.fn(async ({ image }, _runtime, signal) => {
        if (image.equals(Buffer.from("first"))) {
          throw new KnowledgeProcessingError(
            "KNOWLEDGE_IMAGE_MODEL_OUTPUT_INVALID",
          )
        }
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(
              new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED"),
            )
            return
          }
          signal?.addEventListener(
            "abort",
            () =>
              reject(
                new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED"),
              ),
            { once: true },
          )
          setTimeout(resolve, 1_000)
        })
        throw new Error("unexpected completed image call")
      }),
    }
    const snapshot = {
      ...createImageUnderstandingSnapshot(null),
      enabled: true,
      revision: 1,
      provider: "openai" as const,
      model: "gpt-4o",
      endpoint_identifier: "provider-default:openai",
      thinking_strategy: "non_reasoning_model" as const,
    }

    await expect(
      buildImageProjection({
        ...input,
        snapshot,
        runtime: runtime("openai", "gpt-4o", "non_reasoning_model"),
        client,
        concurrency: 2,
        projectionMaximumTokens: 3_000,
      }),
    ).rejects.toMatchObject({
      code: "KNOWLEDGE_IMAGE_MODEL_OUTPUT_INVALID",
    })
    expect(client.describe).toHaveBeenCalledTimes(2)
  })
})

describe("image-model no-thinking policies", () => {
  it.each([
    ["openai", "gpt-4o", "non_reasoning_model"],
    ["azure_openai", "gpt-5.1", "openai_none"],
    ["anthropic", "claude-sonnet-4", "anthropic_disabled"],
    ["google", "gemini-2.5-flash", "google_zero_budget"],
    ["google_vertex", "gemini-2.5-flash-lite", "google_zero_budget"],
    ["alibaba", "qwen-vl-max", "alibaba_disabled"],
    ["deepseek", "deepseek-vl2", "deepseek_disabled"],
    ["openrouter", "google/gemini-2.5-flash", "openrouter_none"],
    ["openai_compatible", "qwen2.5-vl", "vllm_qwen_disabled"],
  ] as const)(
    "selects a verified adapter for %s/%s",
    (provider, model, expected) => {
      expect(resolveImageThinkingStrategy({ provider, model })).toBe(expected)
    },
  )

  it.each([
    ["openai", "o3"],
    ["alibaba", "qwq-32b"],
    ["deepseek", "deepseek-reasoner"],
    ["google", "gemini-2.5-pro"],
    ["google_vertex", "gemini-3.1-pro-preview"],
    ["openai_compatible", "unknown-vl"],
    ["openrouter", "google/gemini-2.5-pro"],
    ["openrouter", "unknown/vendor-model"],
  ] as const)(
    "rejects forced or unknown reasoning models for %s/%s",
    (provider, model) => {
      expect(resolveImageThinkingStrategy({ provider, model })).toBeNull()
    },
  )

  it("emits the provider-specific disable parameters", () => {
    expect(
      createImageUnderstandingProviderOptions(
        runtime("google", "gemini-2.5-flash", "google_zero_budget"),
      ),
    ).toEqual({
      google: {
        thinkingConfig: { thinkingBudget: 0, includeThoughts: false },
      },
    })
    expect(
      createImageUnderstandingProviderOptions(
        runtime("google_vertex", "gemini-2.5-flash-lite", "google_zero_budget"),
      ),
    ).toEqual({
      googleVertex: {
        thinkingConfig: { thinkingBudget: 0, includeThoughts: false },
      },
    })
    expect(
      createImageUnderstandingProviderOptions(
        runtime("alibaba", "qwen-vl-max", "alibaba_disabled"),
      ),
    ).toEqual({ alibaba: { enableThinking: false } })
    expect(
      createImageUnderstandingProviderOptions(
        runtime("openrouter", "qwen/qwen-vl", "openrouter_none"),
      ),
    ).toEqual({ openrouter: { reasoning: { effort: "none" } } })
  })

  it("accepts zero reasoning usage but detects any returned thought evidence", () => {
    expect(
      hasReasoningEvidence({
        usage: { outputTokenDetails: { reasoningTokens: 0 } },
      }),
    ).toBe(false)
    expect(
      hasReasoningEvidence({
        usage: { outputTokenDetails: { reasoningTokens: 1 } },
      }),
    ).toBe(true)
    expect(hasReasoningEvidence({ reasoningText: "hidden thought" })).toBe(true)
    expect(
      hasReasoningEvidence({
        reasoning: [{ type: "reasoning", text: "hidden thought" }],
      }),
    ).toBe(true)
  })
})

function ref($ref: string) {
  return { $ref }
}

function placeInlinePictures(
  input: ReturnType<typeof projectionFixture>,
  owners: number[][],
) {
  const pictures = input.doclingJson.pictures
  if (!Array.isArray(pictures)) throw new Error("Missing fixture pictures")
  const texts = owners.map((_, index) => ({
    self_ref: "#/texts/" + index,
    parent: ref("#/body"),
    children: [ref("#/groups/" + index)],
    label: "paragraph",
    text: "",
    orig: "",
  }))
  input.doclingJson.texts = texts
  input.doclingJson.groups = owners.map((indexes, index) => ({
    self_ref: "#/groups/" + index,
    parent: ref(texts[index]!.self_ref),
    label: "inline",
    children: indexes.map((id) => ref("#/pictures/" + id)),
  }))
  const children = texts.map((item) => ref(item.self_ref))
  for (const [index, picture] of pictures.entries()) {
    const group = owners.findIndex((indexes) => indexes.includes(index))
    picture.parent = ref(group < 0 ? "#/body" : "#/groups/" + group)
    if (group < 0) children.push(ref(picture.self_ref))
  }
  input.doclingJson.body = { ...root("body"), children }
  return texts
}

function chunk(
  chunkIndex: number,
  rawText: string,
  docItems: string[],
  pageNumbers: number[],
) {
  return {
    chunkIndex,
    text: rawText,
    rawText,
    numTokens: 12,
    headings: [],
    captions: [],
    docItems,
    pageNumbers,
    metadata: {},
  }
}

function projectWithoutModel(input: ReturnType<typeof projectionFixture>) {
  return buildImageProjection({
    ...input,
    snapshot: createImageUnderstandingSnapshot(null),
    runtime: null,
    client: disabledClient(),
    concurrency: 2,
    projectionMaximumTokens: 3_000,
  })
}

function retrievalParents(chunks: HybridChunkResult["chunks"]) {
  return buildKnowledgeParents(chunks, {
    documentVersionId: "00000000-0000-4000-8000-000000000001",
    maximumTokens: 3_000,
  })
}

function projectionFixture(): {
  filename: string
  doclingJson: Record<string, unknown>
  originalSha256: string
  hybrid: HybridChunkResult
  assets: ImageProjectionAsset[]
} {
  const firstUri = "artifacts/first.png"
  const secondUri = "artifacts/second.png"
  return {
    filename: "resume.json",
    doclingJson: doclingDocument([
      picture(0, firstUri, 1),
      picture(1, secondUri, 2),
    ]),
    originalSha256: ORIGINAL_SHA256,
    hybrid: {
      filename: "resume.json",
      chunks: [
        {
          chunkIndex: 0,
          text: "# People\n\nBefore ![IMAGE] middle ![IMAGE] after",
          rawText: "Before ![IMAGE] middle ![IMAGE] after",
          numTokens: 12,
          headings: ["People"],
          captions: ["Employee photographs"],
          docItems: ["#/pictures/1", "#/pictures/0"],
          pageNumbers: [1, 2],
          metadata: {},
        },
      ],
    },
    assets: [
      {
        assetReferenceId: createAssetReferenceId({
          originalSha256: ORIGINAL_SHA256,
          sourceUri: firstUri,
          safeSha256: FIRST_SAFE_SHA256,
        }),
        safeSha256: FIRST_SAFE_SHA256,
        bytes: Buffer.from("first"),
      },
      {
        assetReferenceId: createAssetReferenceId({
          originalSha256: ORIGINAL_SHA256,
          sourceUri: secondUri,
          safeSha256: SECOND_SAFE_SHA256,
        }),
        safeSha256: SECOND_SAFE_SHA256,
        bytes: Buffer.from("second"),
      },
    ],
  }
}

function doclingDocument(pictures: Record<string, unknown>[]) {
  const document = {
    schema_name: "DoclingDocument",
    version: "1.12.0",
    name: "resume",
    origin: null,
    body: root("body"),
    furniture: root("furniture"),
    groups: [],
    texts: [] as Record<string, unknown>[],
    pictures,
    tables: [],
    key_value_items: [],
    form_items: [],
    field_regions: [],
    field_items: [],
    pages: {},
  }
  linkDocumentBody(
    document,
    pictures.map((item) => ({ ref: String(item.self_ref) })),
  )
  return document
}

function hostPicturesInText(
  document: Record<string, unknown>,
  textIndex: number,
  pictureIndexes: number[],
  pageNumber: number,
) {
  linkDocumentBody(document, [
    {
      ref: `#/texts/${textIndex}`,
      children: pictureIndexes.map((index) => `#/pictures/${index}`),
      pageNumber,
    },
  ])
}

function linkDocumentBody(
  document: Record<string, unknown>,
  entries: Array<{ ref: string; children?: string[]; pageNumber?: number }>,
) {
  const body = Reflect.get(document, "body") as Record<string, unknown>
  body.children = entries.map((entry) => ({ $ref: entry.ref }))
  for (const entry of entries) {
    if (entry.children) {
      const texts = Reflect.get(document, "texts")
      if (!Array.isArray(texts)) throw new Error("Missing fixture texts")
      const textIndex = Number(entry.ref.split("/").at(-1))
      texts[textIndex] = textItem(textIndex, entry.pageNumber ?? 1)
    }
    const node = resolveFixtureRef(document, entry.ref)
    node.parent = { $ref: "#/body" }
    if (entry.children) {
      node.children = entry.children.map((ref) => ({ $ref: ref }))
      for (const childRef of entry.children) {
        resolveFixtureRef(document, childRef).parent = { $ref: entry.ref }
      }
    }
  }
}

function resolveFixtureRef(
  document: Record<string, unknown>,
  ref: string,
): Record<string, unknown> {
  let current: unknown = document
  for (const token of ref.slice(2).split("/")) {
    current = Array.isArray(current)
      ? current[Number(token)]
      : Reflect.get(current as Record<string, unknown>, token)
  }
  if (typeof current !== "object" || current === null) {
    throw new Error(`Unresolvable fixture ref ${ref}`)
  }
  return current as Record<string, unknown>
}

function textItem(index: number, pageNumber: number) {
  return {
    self_ref: `#/texts/${index}`,
    parent: null,
    children: [],
    content_layer: "body",
    label: "text",
    prov: [
      {
        page_no: pageNumber,
        charspan: [0, 0],
        bbox: {
          l: 0,
          t: 0,
          r: 10,
          b: 10,
          coord_origin: "TOPLEFT",
        },
      },
    ],
    text: `Hosting text ${index}`,
    orig: `Hosting text ${index}`,
  }
}

function picture(index: number, uri: string, pageNumber: number) {
  return {
    self_ref: `#/pictures/${index}`,
    parent: null,
    children: [],
    content_layer: "body",
    label: "picture",
    prov: [
      {
        page_no: pageNumber,
        charspan: [0, 0],
        bbox: {
          l: 0,
          t: 0,
          r: 10,
          b: 10,
          coord_origin: "TOPLEFT",
        },
      },
    ],
    captions: [],
    references: [],
    footnotes: [],
    image: {
      mimetype: "image/png",
      dpi: 72,
      size: { width: 10, height: 10 },
      uri,
    },
    annotations: [],
  }
}

function root(layer: "body" | "furniture") {
  return {
    self_ref: `#/${layer}`,
    parent: null,
    children: [],
    content_layer: layer,
    name: "_root_",
    label: "unspecified",
  }
}

function disabledClient(): ImageUnderstandingClient {
  return {
    probe: vi.fn(async () => undefined),
    describe: vi.fn(async () => {
      throw new Error("disabled image understanding must not be called")
    }),
  }
}

function imageUnderstandingInput() {
  return {
    image: Buffer.from("image"),
    pageNumber: 1,
    headings: ["Printing"],
    captions: ["Application screenshot"],
    nearbyText: "Configure the printer before printing.",
  }
}

function imageModelResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "image-response",
      created: 1,
      model: "qwen3.8-flash",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content },
        },
      ],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 30,
        total_tokens: 50,
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  )
}

function runtime(
  provider: ResolvedImageUnderstandingRuntime["provider"],
  model: string,
  thinkingStrategy: ResolvedImageUnderstandingRuntime["thinkingStrategy"],
): ResolvedImageUnderstandingRuntime {
  return {
    revision: 1,
    provider,
    baseUrl:
      provider === "azure_openai" || provider === "openai_compatible"
        ? "https://models.example.test/v1"
        : null,
    apiKey: "secret",
    model,
    project: provider === "google_vertex" ? "project" : null,
    location: provider === "google_vertex" ? "us-central1" : null,
    thinkingStrategy,
    promptVersion: "image-alt-description-3",
    outputSchemaVersion: "image-understanding-output-2",
    configDigest: createHash("sha256").update("runtime").digest("hex"),
  }
}
