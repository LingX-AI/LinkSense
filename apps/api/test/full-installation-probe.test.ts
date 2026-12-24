import { Readable } from "node:stream"

import sharp from "sharp"
import { describe, expect, it, vi } from "vitest"

import { validateDoclingJsonBytes } from "../src/modules/knowledge-processing/docling-hybrid.js"
import type { DoclingServeClient } from "../src/modules/knowledge-processing/docling.js"
import { KnowledgeProcessingError } from "../src/modules/knowledge-processing/errors.js"
import {
  formatFullProbeFailure,
  FullInstallationProbeError,
  runFullInstallationProbe,
} from "../src/release/full-installation-probe.js"

describe("runFullInstallationProbe", () => {
  it("submits a PNG that a real image decoder can read", async () => {
    const client = probeClient("LinkSense OPEN SOURCE 中文测试")
    await runFullInstallationProbe(client, "/models/tokenizer", 768)
    const [file] = client.submitConversion.mock.calls[0]!
    const chunks: Buffer[] = []
    for await (const chunk of await file.openStream()) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }

    await expect(sharp(Buffer.concat(chunks)).png().toBuffer()).resolves.toBeInstanceOf(Buffer)
  })

  it("runs contract, RapidOCR, result, and Hybrid Chunker probes", async () => {
    const client = probeClient("LinkSense OPEN SOURCE 中文测试")

    await runFullInstallationProbe(client, "/models/tokenizer", 768)

    expect(client.verifyContract).toHaveBeenCalledOnce()
    expect(client.submitConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "linksense-rapidocr-zh-en.png",
        contentType: "image/png",
      }),
      { documentTimeoutSeconds: 420, ocrEnabled: true },
    )
    expect(client.waitForSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "conversion-probe" }),
    )
    const [waitArgs] = client.waitForSuccess.mock.calls[0]!
    expect(waitArgs.deadlineEpochMs - Date.now()).toBeLessThanOrEqual(480_000)
    expect(waitArgs.deadlineEpochMs - Date.now()).toBeGreaterThan(460_000)
    expect(client.verifyHybridChunker).toHaveBeenCalledWith({
      tokenizer: "/models/tokenizer",
      maxTokens: 768,
      taskTimeoutMs: 90_000,
      document: {
        filename: "linksense-hybrid-table.json",
        json: expect.any(Buffer),
      },
    })
    const [hybrid] = client.verifyHybridChunker.mock.calls[0]!
    expect(validateDoclingJsonBytes(hybrid.document!.json)).toMatchObject({
      body: {
        children: [{ $ref: "#/texts/0" }, { $ref: "#/tables/0" }],
      },
      texts: [{ label: "section_header" }],
      tables: [{
        data: {
          table_cells: [
            { column_header: true },
            { text: expect.stringMatching(/^(?:sample ){767}sample$/u) },
          ],
        },
      }],
    })
  })

  it("fails before Hybrid Chunker when OCR loses either language", async () => {
    const client = probeClient("LinkSense OPEN SOURCE")

    await expect(
      runFullInstallationProbe(client, "/models/tokenizer", 768),
    ).rejects.toThrow(/English and Chinese/u)
    expect(client.verifyHybridChunker).not.toHaveBeenCalled()
  })

  it("tags OCR text verification failures with a specific probe reason code", async () => {
    const client = probeClient("LinkSense OPEN SOURCE")
    await expect(
      runFullInstallationProbe(client, "/models/tokenizer", 768),
    ).rejects.toMatchObject({
      name: "FullInstallationProbeError",
      stage: "ocr_verify",
      code: "PROBE_OCR_TEXT_MISMATCH",
    })
  })

  it("surfaces failing stage and stable error code without leaking nested secret messages", async () => {
    const timeoutCause = new DOMException("The operation timed out.", "TimeoutError")
    const processingError = new KnowledgeProcessingError(
      "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE",
      { retryable: true, cause: timeoutCause },
    )
    Object.defineProperty(processingError, "message", {
      value: "KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE token=supersecret-value",
    })
    const client = probeClient("LinkSense 中文")
    client.waitForSuccess.mockRejectedValueOnce(processingError)

    let caught: unknown
    await runFullInstallationProbe(client, "/models/tokenizer", 768).catch((error: unknown) => {
      caught = error
    })
    expect(caught).toBeInstanceOf(FullInstallationProbeError)
    const failure = caught as FullInstallationProbeError
    expect(failure.stage).toBe("ocr_poll")
    expect(failure.code).toBe("KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE")

    const summary = formatFullProbeFailure(failure)
    expect(summary).toContain("stage=ocr_poll")
    expect(summary).toContain("code=KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE")
    expect(summary).toContain("TimeoutError")
    expect(summary).not.toContain("supersecret-value")

    const plainError = new Error("connect failed password=topsecret")
    const contractFailure = formatFullProbeFailure(plainError)
    expect(contractFailure).not.toContain("topsecret")
  })
})

function probeClient(projectedText: string) {
  return {
    verifyContract: vi.fn(async () => undefined),
    submitConversion: vi.fn(async (file: { openStream: () => Promise<Readable> }) => {
      const stream = await file.openStream()
      let bytes = 0
      for await (const chunk of stream) bytes += Buffer.byteLength(chunk)
      expect(bytes).toBeGreaterThan(1_000)
      return {
        task_id: "conversion-probe",
        task_type: "convert" as const,
        task_status: "started" as const,
      }
    }),
    waitForSuccess: vi.fn(async (input: Parameters<DoclingServeClient["waitForSuccess"]>[0]) => {
      expect(input.deadlineEpochMs).toBeGreaterThan(Date.now())
      return {
        task_id: "conversion-probe",
        task_type: "convert" as const,
        task_status: "success" as const,
      }
    }),
    getConversionResult: vi.fn(async () => ({
      kind: "direct" as const,
      result: {
        document: {
          filename: "linksense-rapidocr-zh-en.png",
          md_content: projectedText,
          json_content: { text: projectedText },
        },
        status: "success" as const,
        errors: [],
        processing_time: 1,
        timings: {},
      },
    })),
    verifyHybridChunker:
      vi.fn<DoclingServeClient["verifyHybridChunker"]>(async () => undefined),
  }
}
