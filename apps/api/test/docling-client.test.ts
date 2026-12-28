import { spawnSync } from "node:child_process"
import { syncBuiltinESMExports } from "node:module"
import path from "node:path"
import timers from "node:timers/promises"

import { describe, expect, it, vi } from "vitest"

import { DoclingServeClient } from "../src/modules/knowledge-processing/docling.js"

const baseConfig = {
  baseUrl: "https://docling.example.test",
  apiKey: "docling-key",
}

describe("Docling Serve HTTP error classification", () => {
  it.each([
    ["poll", (client: DoclingServeClient) => client.poll("expired-task")],
    ["result", (client: DoclingServeClient) => client.result("expired-task")],
  ])(
    "classifies a task-not-found response from %s as an expired Docling task",
    async (_operation, request) => {
      const client = new DoclingServeClient(
        baseConfig,
        vi.fn<typeof fetch>().mockResolvedValue(
          Response.json(
            { detail: "Task not found." },
            { status: 404 },
          ),
        ),
      )

      await expect(request(client)).rejects.toMatchObject({
        code: "KNOWLEDGE_DOCLING_TASK_NOT_FOUND",
        retryable: false,
      })
    },
  )

  it("keeps an unrelated task-endpoint 404 safely classified as unavailable", async () => {
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          { detail: "Route not found." },
          { status: 404 },
        ),
      ),
    )

    await expect(client.poll("task-id")).rejects.toMatchObject({
      code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
      retryable: false,
    })
  })

  it("does not treat a task-not-found body from a non-task endpoint as an expired task", async () => {
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          { detail: "Task not found." },
          { status: 404 },
        ),
      ),
    )

    await expect(client.verifyContract()).rejects.toMatchObject({
      code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
      retryable: false,
    })
  })

  it("preserves authentication failure classification for HTTP 401", async () => {
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          { detail: "Unauthorized" },
          { status: 401 },
        ),
      ),
    )

    await expect(client.poll("task-id")).rejects.toMatchObject({
      code: "KNOWLEDGE_EXTERNAL_SERVICE_AUTHENTICATION_FAILED",
      retryable: false,
    })
  })

  it("preserves retryable service-unavailable classification for HTTP 5xx", async () => {
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          { detail: "Internal server error" },
          { status: 503 },
        ),
      ),
    )

    await expect(client.result("task-id")).rejects.toMatchObject({
      code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
      retryable: true,
    })
  })
})

describe("Docling Serve pinned OpenAPI contract", () => {
  it("accepts the deployed Docling Serve 1.40.0 contract", async () => {
    const contract = openApiFixture()
    contract.info.version = "1.40.0"
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(contract)),
    )

    await expect(client.verifyContract()).resolves.toBeUndefined()
  })

  it("rejects the previous Docling Serve 1.27.0 contract", async () => {
    const contract = openApiFixture()
    contract.info.version = "1.27.0"
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(contract)),
    )

    await expect(client.verifyContract()).rejects.toMatchObject({
      code: "KNOWLEDGE_DOCLING_CONTRACT_INCOMPATIBLE",
    })
  })

  it("requires both async conversion and async Hybrid chunking", async () => {
    const client = new DoclingServeClient(
      baseConfig,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json(openApiFixture())),
    )

    await expect(client.verifyContract()).resolves.toBeUndefined()
  })

  it("rejects a contract without the async Hybrid endpoint", async () => {
    const openApi = openApiFixture()
    Reflect.deleteProperty(openApi.paths, "/v1/chunk/hybrid/file/async")
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(openApi)),
    )

    await expect(client.verifyContract()).rejects.toMatchObject({
      code: "KNOWLEDGE_DOCLING_CONTRACT_INCOMPATIBLE",
    })
  })

  it("rejects a Hybrid multipart contract missing a field sent by LinkSense", async () => {
    const openApi = openApiFixture()
    Reflect.deleteProperty(
      openApi.components.schemas.HybridBody.properties,
      "chunking_include_raw_text",
    )
    const client = new DoclingServeClient(
      baseConfig,
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(openApi)),
    )

    await expect(client.verifyContract()).rejects.toMatchObject({
      code: "KNOWLEDGE_DOCLING_CONTRACT_INCOMPATIBLE",
    })
  })
})

describe("Docling Serve Hybrid capability probe", () => {
  it("keeps a standalone poller alive until a pending task succeeds", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
import { DoclingServeClient } from "./src/modules/knowledge-processing/docling.ts";
let polls = 0;
const client = new DoclingServeClient({ baseUrl: "https://docling.example.test", apiKey: "fixture-key", pollIntervalMs: 20 }, async () => Response.json({ task_id: "fixture-task", task_type: "convert", task_status: ++polls === 1 ? "pending" : "success" }));
client.waitForSuccess({ taskId: "fixture-task", deadlineEpochMs: Date.now() + 5_000 }).then(() => process.stdout.write("poll completed\\n"), () => { process.exitCode = 1; });
`], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 10_000 })

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain("poll completed")
  })

  it("runs a real non-empty Hybrid request and caches a successful probe", async () => {
    const fetcher = hybridProbeFetcher(hybridProbeResult())
    const client = new DoclingServeClient(
      {
        ...baseConfig,
        pollIntervalMs: 1,
        hybridProbe: {
          tokenizer: "/models/tokenizers/Qwen3-Embedding-4B",
          maxTokens: 768,
          successCacheTtlMs: 60_000,
        },
      },
      fetcher,
    )

    await expect(client.health()).resolves.toBeUndefined()
    await expect(client.health()).resolves.toBeUndefined()

    expect(
      fetcher.mock.calls.filter(([url]) =>
        String(url).endsWith("/v1/chunk/hybrid/file/async"),
      ),
    ).toHaveLength(1)
    expect(
      fetcher.mock.calls.filter(([url]) =>
        String(url).endsWith("/openapi.json"),
      ),
    ).toHaveLength(2)
  })

  it("rejects Docling's false-success empty result when the default chunker is unavailable", async () => {
    const result = hybridProbeResult()
    result.chunks = []
    const client = new DoclingServeClient(
      {
        ...baseConfig,
        pollIntervalMs: 1,
        hybridProbe: {
          tokenizer: "/models/tokenizers/Qwen3-Embedding-4B",
          maxTokens: 768,
        },
      },
      hybridProbeFetcher(result),
    )

    await expect(client.health()).rejects.toMatchObject({
      code: "KNOWLEDGE_DOCLING_CHUNKER_UNAVAILABLE",
      retryable: true,
    })
  })
})

function hybridProbeFetcher(result: ReturnType<typeof hybridProbeResult>) {
  return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === "/openapi.json") {
      return Response.json(openApiFixture())
    }
    if (path === "/v1/chunk/hybrid/file/async") {
      const multipart = await new Response(init?.body).text()
      expect(multipart).toContain(
        'name="files"; filename="linksense-hybrid-health.json"',
      )
      expect(multipart).toContain(
        'name="chunking_tokenizer"\r\n\r\n/models/tokenizers/Qwen3-Embedding-4B',
      )
      return Response.json(hybridTaskStatus("started"))
    }
    if (path === "/v1/status/poll/hybrid-health-task") {
      return Response.json(hybridTaskStatus("success"))
    }
    if (path === "/v1/result/hybrid-health-task") {
      return Response.json(result)
    }
    return Response.json({ detail: "Route not found." }, { status: 404 })
  })
}

function hybridTaskStatus(status: "started" | "success") {
  return {
    task_id: "hybrid-health-task",
    task_type: "chunk",
    task_status: status,
    task_position: null,
    task_meta: {
      num_docs: 1,
      num_processed: status === "success" ? 1 : 0,
      num_succeeded: status === "success" ? 1 : 0,
      num_partially_succeeded: 0,
      num_failed: 0,
    },
    error_message: null,
    failure: null,
  }
}

function hybridProbeResult() {
  return {
    chunks: [
      {
        filename: "linksense-hybrid-health.json",
        chunk_index: 0,
        text:
          "LinkSense verifies that Docling Hybrid Chunker can tokenize this document.",
        raw_text:
          "LinkSense verifies that Docling Hybrid Chunker can tokenize this document.",
        num_tokens: 13,
        headings: null,
        captions: null,
        doc_items: ["#/texts/0"],
        page_numbers: [],
        metadata: {},
      },
    ],
    documents: [
      {
        kind: "ExportResult" as const,
        content: {
          filename: "linksense-hybrid-health.json",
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
    processing_time: 0.1,
  }
}

function openApiFixture() {
  const convertFields = [
    "files",
    "to_formats",
    "target_type",
    "image_export_mode",
    "include_images",
    "include_page_images",
    "pipeline",
    "table_mode",
    "do_ocr",
    "force_ocr",
    "ocr_preset",
    "do_code_enrichment",
    "do_formula_enrichment",
    "do_picture_classification",
    "do_picture_description",
    "document_timeout",
  ]
  const hybridFields = [
    "files",
    "convert_from_formats",
    "chunking_use_markdown_tables",
    "chunking_use_markdown_images",
    "chunking_image_placeholder",
    "chunking_include_raw_text",
    "chunking_tokenizer",
    "chunking_max_tokens",
    "chunking_merge_peers",
    "include_converted_doc",
    "target_type",
  ]
  const operation = (reference: string) => ({
    requestBody: {
      content: {
        "multipart/form-data": {
          schema: { $ref: reference },
        },
      },
    },
  })
  return {
    openapi: "3.1.0",
    info: { version: "1.40.0" },
    paths: {
      "/v1/convert/file/async": {
        post: operation("#/components/schemas/ConvertBody"),
      },
      "/v1/chunk/hybrid/file/async": {
        post: operation("#/components/schemas/HybridBody"),
      },
      "/v1/status/poll/{task_id}": { get: {} },
      "/v1/result/{task_id}": { get: {} },
    },
    components: {
      schemas: {
        ConvertBody: {
          type: "object",
          properties: Object.fromEntries(
            convertFields.map((field) => [field, {}]),
          ),
        },
        HybridBody: {
          type: "object",
          properties: Object.fromEntries(
            hybridFields.map((field) => [field, {}]),
          ),
        },
      },
    },
  }
}

describe("Docling Serve waitForSuccess polling resilience", () => {
  const statusResponse = (status: string) =>
    Response.json({
      task_id: "task-1",
      task_type: "convert",
      task_status: status,
    })

  it("retries transient poll timeouts and 5xx responses until the task succeeds", async () => {
    let calls = 0
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
      calls += 1
      if (calls === 1) throw new DOMException("The operation timed out.", "TimeoutError")
      if (calls === 2) {
        return Response.json({ detail: "bad gateway" }, { status: 503 })
      }
      if (calls === 3) return statusResponse("started")
      return statusResponse("success")
    })
    const client = new DoclingServeClient(
      { ...baseConfig, pollIntervalMs: 10 },
      fetcher,
    )

    await expect(
      client.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 5_000,
      }),
    ).resolves.toMatchObject({ task_status: "success" })
    expect(calls).toBe(4)
  })

  it.each(["TimeoutError", "AbortError"])(
    "retries %s while reading the successful HTTP response body",
    async (name) => {
      const fetcher = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(new ReadableStream({
          start(controller) {
            controller.error(new DOMException("Body read timed out", name))
          },
        })))
        .mockResolvedValueOnce(statusResponse("success"))
      const client = new DoclingServeClient({ ...baseConfig, pollIntervalMs: 1 }, fetcher)

      await expect(client.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 5_000,
      })).resolves.toMatchObject({ task_status: "success" })
      expect(fetcher).toHaveBeenCalledTimes(2)
    },
  )

  it("does not retry malformed status JSON", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{"))
    const client = new DoclingServeClient(baseConfig, fetcher)

    await expect(client.waitForSuccess({
      taskId: "task-1",
      deadlineEpochMs: Date.now() + 5_000,
    })).rejects.toMatchObject({ code: "KNOWLEDGE_EXTERNAL_RESPONSE_INVALID" })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("aborts an in-flight response body at the task deadline", async () => {
    vi.useFakeTimers()
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms)
      return controller.signal
    })
    try {
      const fetcher = vi.fn<typeof fetch>(async (_url, init) =>
        new Response(new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason))
          },
        })),
      )
      const client = new DoclingServeClient(baseConfig, fetcher)
      const result = client.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 70,
        signal: new AbortController().signal,
      }).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(70)
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
      expect(await result).toMatchObject({
        code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
        retryable: true,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      timeout.mockRestore()
      vi.useRealTimers()
    }
  })

  it("rejects a retry that returns success after the deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const deadlineEpochMs = Date.now() + 5_000
      const fetcher = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockImplementationOnce(async () => {
          vi.setSystemTime(deadlineEpochMs + 1)
          return statusResponse("success")
        })
      const client = new DoclingServeClient({ ...baseConfig, pollIntervalMs: 1 }, fetcher)

      await expect(client.waitForSuccess({
        taskId: "task-1", deadlineEpochMs,
      })).rejects.toMatchObject({ code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE", retryable: true })
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("limits ordinary pending-task delays to the remaining budget", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => statusResponse("started"))
    const client = new DoclingServeClient({ ...baseConfig, pollIntervalMs: 5_000 }, fetcher)

    await expect(client.waitForSuccess({
      taskId: "task-1",
      deadlineEpochMs: Date.now() + 50,
      signal: AbortSignal.timeout(1_000),
    })).rejects.toMatchObject({ code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE", retryable: true })
    expect(fetcher).toHaveBeenCalled()
  })

  it("preserves a definitive authentication failure at the deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const deadlineEpochMs = Date.now() + 5_000
      const fetcher = vi.fn<typeof fetch>(async () => {
        vi.setSystemTime(deadlineEpochMs)
        return new Response(null, { status: 403 })
      })
      const client = new DoclingServeClient(baseConfig, fetcher)

      await expect(client.waitForSuccess({ taskId: "task-1", deadlineEpochMs }))
        .rejects.toMatchObject({
          code: "KNOWLEDGE_EXTERNAL_SERVICE_AUTHENTICATION_FAILED",
          retryable: false,
        })
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not retry authentication failures or missing tasks", async () => {
    const authFetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ detail: "Unauthorized" }, { status: 401 }),
    )
    const authClient = new DoclingServeClient(
      { ...baseConfig, pollIntervalMs: 10 },
      authFetcher,
    )
    await expect(
      authClient.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 5_000,
      }),
    ).rejects.toMatchObject({
      code: "KNOWLEDGE_EXTERNAL_SERVICE_AUTHENTICATION_FAILED",
    })
    expect(authFetcher).toHaveBeenCalledTimes(1)

    const missingFetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ detail: "Task not found." }, { status: 404 }),
    )
    const missingClient = new DoclingServeClient(
      { ...baseConfig, pollIntervalMs: 10 },
      missingFetcher,
    )
    await expect(
      missingClient.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 5_000,
      }),
    ).rejects.toMatchObject({
      code: "KNOWLEDGE_DOCLING_TASK_NOT_FOUND",
    })
    expect(missingFetcher).toHaveBeenCalledTimes(1)
  })

  it("maps caller cancellation during a failing poll to PROCESSING_CANCELLED without retrying", async () => {
    const controller = new AbortController()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      controller.abort()
      const signal = init?.signal
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError")
      }
      throw new DOMException("The operation timed out.", "TimeoutError")
    })
    const client = new DoclingServeClient(
      { ...baseConfig, pollIntervalMs: 20 },
      fetcher,
    )

    await expect(
      client.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 5_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_PROCESSING_CANCELLED" })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it("bounds transient poll retries by the overall deadline and stops promptly on abort during backoff", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const nativeDelay = timers.setTimeout
    const delay = vi.spyOn(timers, "setTimeout")
    // Docling imports the named export from the same Node module.
    syncBuiltinESMExports()
    try {
      delay.mockImplementation(async (milliseconds = 1) => {
        vi.setSystemTime(Date.now() + milliseconds)
      })
      const timeoutFetcher = vi.fn<typeof fetch>().mockRejectedValue(
        new DOMException("The operation timed out.", "TimeoutError"),
      )
      const client = new DoclingServeClient(
        { ...baseConfig, pollIntervalMs: 30 },
        timeoutFetcher,
      )
      const startedAt = Date.now()
      await expect(client.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: startedAt + 200,
      })).rejects.toMatchObject({
        code: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
        retryable: true,
      })
      expect(Date.now()).toBe(startedAt + 200)
      expect(timeoutFetcher.mock.calls.length).toBeGreaterThanOrEqual(2)

      timeoutFetcher.mockClear()
      const backoffStarted = Promise.withResolvers<void>()
      delay.mockImplementationOnce((...args) => {
        const waiting = nativeDelay(...args)
        backoffStarted.resolve()
        return waiting
      })
      const abortController = new AbortController()
      const backoffClient = new DoclingServeClient(
        { ...baseConfig, pollIntervalMs: 2_000 },
        timeoutFetcher,
      )
      const rejected = expect(backoffClient.waitForSuccess({
        taskId: "task-1",
        deadlineEpochMs: Date.now() + 30_000,
        signal: abortController.signal,
      })).rejects.toMatchObject({ code: "KNOWLEDGE_PROCESSING_CANCELLED" })

      await backoffStarted.promise
      expect(delay).toHaveBeenLastCalledWith(expect.any(Number), undefined, { signal: abortController.signal })
      abortController.abort()
      await rejected
      expect(timeoutFetcher).toHaveBeenCalledTimes(1)
    } finally {
      delay.mockRestore()
      syncBuiltinESMExports()
      vi.useRealTimers()
    }
  })
})
