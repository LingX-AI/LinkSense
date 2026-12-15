import { Readable } from "node:stream"

import { assert, describe, expect, it, vi } from "vitest"

import {
  DOCLING_HYBRID_MAX_TOKENS,
  parseHybridChunkResponse,
} from "../src/modules/knowledge-processing/docling-hybrid.js"
import { DoclingServeClient } from "../src/modules/knowledge-processing/docling.js"
import { buildKnowledgeParents } from "../src/modules/knowledge-processing/parent-builder.js"

const hybridOptions = {
  tokenizer: "/models/tokenizers/Qwen3-Embedding-4B",
  maxTokens: DOCLING_HYBRID_MAX_TOKENS,
  mergePeers: false as const,
  includeRawText: true as const,
}

const parentOptions = {
  documentVersionId: "00000000-0000-4000-8000-000000000001",
  maximumTokens: 100,
}

describe("Docling Hybrid chunk protocol", () => {
  it("submits the exact Docling JSON through the pinned async Hybrid contract", async () => {
    const json = Buffer.from(JSON.stringify(doclingDocumentFixture()))
    let multipart = ""
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(String(url)).toBe(
        "https://docling.example.test/v1/chunk/hybrid/file/async",
      )
      const headers = new Headers(init?.headers)
      expect(headers.get("x-api-key")).toBe("secret")
      expect(headers.get("x-tenant-id")).toBe("knowledge")
      multipart = await new Response(init?.body).text()
      return Response.json(taskStatus("chunk"))
    })
    const client = new DoclingServeClient(
      {
        baseUrl: "https://docling.example.test",
        apiKey: "secret",
        tenantId: "knowledge",
      },
      fetcher,
    )

    await expect(
      client.submitHybridChunk({
        filename: "policy.pdf",
        json,
        options: hybridOptions,
      }),
    ).resolves.toMatchObject({ task_id: "task-id", task_type: "chunk" })

    expect(multipart).toContain(
      'name="files"; filename="policy.json"\r\nContent-Type: application/json',
    )
    expect(multipart).toContain(
      'name="convert_from_formats"\r\n\r\njson_docling',
    )
    expect(multipart).toContain(
      'name="chunking_include_raw_text"\r\n\r\ntrue',
    )
    expect(multipart).toContain(
      'name="chunking_tokenizer"\r\n\r\n/models/tokenizers/Qwen3-Embedding-4B',
    )
    expect(multipart).toContain(
      `name="chunking_max_tokens"\r\n\r\n${DOCLING_HYBRID_MAX_TOKENS}`,
    )
    expect(multipart).toContain(
      'name="chunking_merge_peers"\r\n\r\nfalse',
    )
    expect(multipart).toContain(
      'name="chunking_use_markdown_tables"\r\n\r\ntrue',
    )
    expect(multipart).toContain(
      'name="chunking_use_markdown_images"\r\n\r\ntrue',
    )
    expect(multipart).toContain(
      'name="chunking_image_placeholder"\r\n\r\n![IMAGE]',
    )
    expect(multipart).toContain(
      'name="include_converted_doc"\r\n\r\nfalse',
    )
    expect(multipart).toContain('name="target_type"\r\n\r\ninbody')
    expect(multipart).toContain(json.toString("utf8"))
  })

  it.each([false, true])(
    "requests only models bundled in the offline Full image with OCR enabled=%s",
    async (ocrEnabled) => {
      const forms: FormData[] = []
      const client = new DoclingServeClient(
        { baseUrl: "https://docling.example.test", apiKey: "secret" },
        async (_url, init) => {
          const request = new Response(init?.body, {
            headers: new Headers(init?.headers),
          })
          forms.push(await request.formData())
          return Response.json(taskStatus("convert"))
        },
      )
      await client.submitConversion(
        {
          filename: "policy.pdf",
          contentType: "application/pdf",
          openStream: async () => Readable.from(Buffer.from("document")),
        },
        { documentTimeoutSeconds: 60, ocrEnabled },
      )
      expect(forms).toHaveLength(1)
      const [form] = forms
      assert.isDefined(form)
      expect(form.get("pipeline")).toBe("standard")
      expect(form.get("table_mode")).toBe("accurate")
      expect(form.get("do_ocr")).toBe(String(ocrEnabled))
      expect(form.get("ocr_preset")).toBe(ocrEnabled ? "rapidocr" : null)
      expect(form.get("do_picture_classification")).toBe("false")
      expect(form.get("do_picture_description")).toBe("false")
      expect(form.get("do_code_enrichment")).toBe("false")
      expect(form.get("do_formula_enrichment")).toBe("false")
    },
  )

  it("uses the same tenant for conversion submission, status, and result", async () => {
    const seenHeaders: Headers[] = []
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      seenHeaders.push(new Headers(init?.headers))
      const requestUrl = String(url)
      if (requestUrl.endsWith("/v1/convert/file/async")) {
        await new Response(init?.body).arrayBuffer()
        return Response.json(taskStatus("convert"))
      }
      if (requestUrl.endsWith("/v1/status/poll/task-id")) {
        return Response.json(taskStatus("convert"))
      }
      return new Response(Buffer.from("archive"), {
        headers: { "content-type": "application/zip" },
      })
    })
    const client = new DoclingServeClient(
      {
        baseUrl: "https://docling.example.test",
        apiKey: "secret",
        tenantId: "knowledge",
      },
      fetcher,
    )

    await client.submitConversion(
      {
        filename: "policy.pdf",
        contentType: "application/pdf",
        openStream: async () => Readable.from(Buffer.from("document")),
      },
      { documentTimeoutSeconds: 60, ocrEnabled: false },
    )
    await client.getTaskStatus("task-id")
    await client.getConversionResult("task-id")

    expect(seenHeaders).toHaveLength(3)
    expect(
      seenHeaders.every((headers) => headers.get("x-tenant-id") === "knowledge"),
    ).toBe(true)
  })

  it("maps a strict response without losing child retrieval evidence", async () => {
    const response = hybridResponseFixture()
    const client = new DoclingServeClient(
      {
        baseUrl: "https://docling.example.test",
        apiKey: "secret",
      },
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(response)),
    )

    await expect(
      client.getHybridChunkResult("task-id", {
        maxTokens: DOCLING_HYBRID_MAX_TOKENS,
      }),
    ).resolves.toEqual({
      filename: "policy.json",
      chunks: [
        {
          chunkIndex: 0,
          text: "Policy\nPassword requirements",
          rawText: "Password requirements",
          numTokens: 12,
          headings: ["Policy"],
          captions: [],
          docItems: ["#/texts/0"],
          pageNumbers: [1, 2],
          metadata: { has_image: false },
        },
      ],
    })
  })

  it.each([
    ["empty", { raw_text: "" }],
    ["whitespace-only", { raw_text: "\u3000\n" }],
    ["null", { raw_text: null }],
    ["omitted", {}],
  ])(
    "keeps a heading-only child with %s raw text without repeating the parent heading",
    (_scenario, raw) => {
      const response = hybridResponseFixture()
      const chunk = {
        ...response.chunks[0]!,
        ...raw,
        text: "单相电源\n",
        headings: ["单相电源"],
        page_numbers: [42],
      }
      if (!("raw_text" in raw)) Reflect.deleteProperty(chunk, "raw_text")
      const parsed = parseHybridChunkResponse(
        { ...response, chunks: [chunk] },
        hybridOptions,
      )

      expect(parsed.chunks[0]).toMatchObject({
        text: "单相电源\n",
        rawText: "单相电源\n",
        docItems: chunk.doc_items,
        pageNumbers: [42],
      })
      expect(buildKnowledgeParents(parsed.chunks, parentOptions)[0]).toMatchObject({
        parentText: "# 单相电源",
        childCount: 1,
      })
    },
  )

  it("preserves captions and literal heading lines in neighboring raw text", () => {
    const response = hybridResponseFixture()
    const original = response.chunks[0]!
    const headings = ["Manual", "", "Power"]
    const parsed = parseHybridChunkResponse(
      {
        ...response,
        chunks: [
          {
            ...original,
            headings,
            captions: ["Figure 1"],
            text: "Manual\n\nPower\nFigure 1\n",
            raw_text: "",
          },
          {
            ...original,
            chunk_index: 1,
            doc_items: ["#/texts/1"],
            headings,
            text: "Manual\n\nPower\nManual\n\nPower\nSafety instructions",
            raw_text: "Manual\n\nPower\nSafety instructions",
          },
        ],
      },
      hybridOptions,
    )

    expect(buildKnowledgeParents(parsed.chunks, parentOptions)[0]).toMatchObject({
      parentText: "# Manual\n## Power\n\nFigure 1\n\nManual\n\nPower\nSafety instructions",
      childCount: 2,
    })
  })

  it.each([
    { installation: true, elapsed: 15_600, succeeds: true },
    { installation: true, elapsed: 60_000, succeeds: false },
    { installation: false, elapsed: 10_000, succeeds: false },
  ])("bounds a single Hybrid task after $elapsed ms (installation=$installation)", async ({ installation, elapsed, succeeds }) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0)
    const started = taskStatus("chunk")
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(started))
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(elapsed)
        return Response.json(started)
      })
      .mockResolvedValueOnce(Response.json({ ...started, task_status: "success" }))
      .mockResolvedValueOnce(Response.json(hybridResponseFixture()))
    const client = new DoclingServeClient(
      { baseUrl: "https://docling.example.test", apiKey: "secret", pollIntervalMs: 0 },
      fetcher,
    )

    try {
      const probe = client.verifyHybridChunker(
        installation ? { ...hybridOptions, taskTimeoutMs: 60_000 } : hybridOptions,
      )
      if (succeeds) await expect(probe).resolves.toBeUndefined()
      else await expect(probe).rejects.toMatchObject({ code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE" })
      expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1)
      expect(fetcher).toHaveBeenCalledTimes(succeeds ? 4 : 2)
    } finally {
      clock.mockRestore()
    }
  })

  it.each([
    ["missing", {}, false],
    ["null", { raw_text: null }, false],
    ["empty", { raw_text: "" }, false],
    ["whitespace-only", { raw_text: " " }, false],
    ["valid", { raw_text: "Password requirements" }, true],
  ])("checks %s raw text in the Hybrid probe response", async (_scenario, raw, ok) => {
    const response = hybridResponseFixture()
    const chunk = { ...response.chunks[0]!, ...raw }
    if (!("raw_text" in raw)) Reflect.deleteProperty(chunk, "raw_text")
    const status = { ...taskStatus("chunk"), task_status: "success" }
    const client = new DoclingServeClient(
      { baseUrl: "https://docling.example.test", apiKey: "secret" },
      vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(status))
        .mockResolvedValueOnce(Response.json(status))
        .mockResolvedValueOnce(Response.json({ ...response, chunks: [chunk] })),
    )

    const verified = client.verifyHybridChunker(hybridOptions)
    if (ok) {
      await expect(verified).resolves.toBeUndefined()
    } else {
      await expect(verified).rejects.toMatchObject({
        code: "KNOWLEDGE_DOCLING_RESULT_INVALID",
      })
    }
  })

  it.each([
    {
      scenario: "omitted metadata",
      metadata: {},
      titlePath: [],
      pageNumbers: [],
      headingMarkdown: "",
    },
    {
      scenario: "null metadata",
      metadata: { headings: null, captions: null, page_numbers: null },
      titlePath: [],
      pageNumbers: [],
      headingMarkdown: "",
    },
    {
      scenario: "empty metadata arrays",
      metadata: { headings: [], captions: [], page_numbers: [] },
      titlePath: [],
      pageNumbers: [],
      headingMarkdown: "",
    },
    {
      scenario: "blank and Unicode-whitespace headings on a paginated document",
      metadata: { headings: ["", "\u00a0\u3000", "Setup"], page_numbers: [1, 2] },
      titlePath: ["Setup"],
      pageNumbers: [1, 2],
      headingMarkdown: "# Setup\n\n",
    },
  ])(
    "retains searchable body and references with $scenario",
    ({ metadata, titlePath, pageNumbers, headingMarkdown }) => {
      const body = "Read **installation notes** before starting."
      const result = parseHybridChunkResponse(
        {
          ...hybridResponseFixture(),
          chunks: [
            {
              filename: "policy.json",
              chunk_index: 0,
              text: body,
              raw_text: body,
              num_tokens: 8,
              doc_items: ["#/texts/3"],
              ...metadata,
            },
          ],
        },
        hybridOptions,
      )
      const parents = buildKnowledgeParents(result.chunks, parentOptions)

      expect(parents).toHaveLength(1)
      expect(parents[0]).toMatchObject({
        titlePath,
        pageNumbers,
        parentText: headingMarkdown + body,
        children: [
          expect.objectContaining({ rawText: body, docItems: ["#/texts/3"] }),
        ],
      })
    },
  )

  it.each([
    [
      "blank contextualized text",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.text = "\u3000\n"
        response.chunks[0]!.raw_text = ""
      },
    ],
    [
      "non-contiguous chunk indexes",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.chunk_index = 1
      },
    ],
    [
      "over-budget chunks",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.num_tokens = DOCLING_HYBRID_MAX_TOKENS + 1
      },
    ],
    [
      "unsorted page numbers",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.page_numbers = [2, 1]
      },
    ],
    [
      "non-positive page numbers",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.page_numbers = [0]
      },
    ],
    [
      "malformed doc-item references",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.doc_items = ["text"]
      },
    ],
    [
      "duplicate doc-item references",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.chunks[0]!.doc_items = ["#/texts/0", "#/texts/0"]
      },
    ],
    [
      "unexpected response fields",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        Reflect.set(response.chunks[0]!, "future_field", true)
      },
    ],
    [
      "mismatched filenames",
      (response: ReturnType<typeof hybridResponseFixture>) => {
        response.documents[0]!.content.filename = "other.json"
      },
    ],
  ])("rejects %s", (_name, mutate) => {
    const response = hybridResponseFixture()
    mutate(response)
    expect(() =>
      parseHybridChunkResponse(response, {
        maxTokens: DOCLING_HYBRID_MAX_TOKENS,
      }),
    ).toThrowError(
      expect.objectContaining({ code: "KNOWLEDGE_DOCLING_RESULT_INVALID" }),
    )
  })

  it("classifies an empty successful response as an unavailable Hybrid chunker", () => {
    const response = hybridResponseFixture()
    response.chunks = []

    expect(() =>
      parseHybridChunkResponse(response, {
        maxTokens: DOCLING_HYBRID_MAX_TOKENS,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KNOWLEDGE_DOCLING_CHUNKER_UNAVAILABLE",
        retryable: true,
      }),
    )
  })
})

function taskStatus(taskType: "convert" | "chunk") {
  return {
    task_id: "task-id",
    task_type: taskType,
    task_status: "started",
    task_position: null,
    task_meta: {
      num_docs: 1,
      num_processed: 0,
      num_succeeded: 0,
      num_partially_succeeded: 0,
      num_failed: 0,
    },
    error_message: null,
    failure: null,
  }
}

function hybridResponseFixture() {
  return {
    chunks: [
      {
        filename: "policy.json",
        chunk_index: 0,
        text: "Policy\nPassword requirements",
        raw_text: "Password requirements",
        num_tokens: 12,
        headings: ["Policy"],
        captions: null,
        doc_items: ["#/texts/0"],
        page_numbers: [1, 2],
        metadata: { has_image: false },
      },
    ],
    documents: [
      {
        kind: "ExportResult" as const,
        content: {
          filename: "policy.json",
          md_content: null,
          json_content: null,
          html_content: null,
          text_content: null,
          doctags_content: null,
          doclang_content: null,
        },
        status: "success" as const,
        errors: [],
        timings: {},
        confidence: null,
      },
    ],
    processing_time: 0.25,
  }
}

function doclingDocumentFixture(): Record<string, unknown> {
  return {
    schema_name: "DoclingDocument",
    version: "1.12.0",
    name: "fixture",
    origin: null,
    body: root("body"),
    furniture: root("furniture"),
    groups: [],
    texts: [],
    pictures: [],
    tables: [],
    key_value_items: [],
    form_items: [],
    field_regions: [],
    field_items: [],
    pages: {},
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
