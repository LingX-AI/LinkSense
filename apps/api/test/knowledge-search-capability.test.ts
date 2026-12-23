import { describe, expect, it, vi } from "vitest"

import { KnowledgeProcessingHealthProbe } from "../src/modules/knowledge-processing/health.js"
import {
  createNotInstalledKnowledgeSearchCapability,
  KnowledgeSearchCapabilityReader,
  mapKnowledgeSearchCapability,
} from "../src/modules/knowledge/search-capability.js"

const CHECKED_AT = "2026-07-22T08:00:00.000Z"
const available = { status: "available", reason_code: null } as const

describe("public knowledge-search capability", () => {
  it("reports the stable Core-edition not-installed state without probing", () => {
    expect(
      createNotInstalledKnowledgeSearchCapability(() =>
        Date.parse(CHECKED_AT),
      ),
    ).toEqual({
      status: "not_installed",
      reason_code: "KNOWLEDGE_NOT_INSTALLED",
      checked_at: CHECKED_AT,
    })
  })

  it("maps internal failures to an exact stable-code-only response", () => {
    const internalHealth = {
      checked_at: CHECKED_AT,
      embedding_model: available,
      knowledge_search_and_indexing: {
        status: "unavailable",
        reason_code: "KNOWLEDGE_ELASTICSEARCH_UNAVAILABLE",
        latency_ms: 321,
        model: "private-model",
        endpoint: "https://private.example/elasticsearch",
      },
    } as const
    const mapped = mapKnowledgeSearchCapability(internalHealth)

    expect(mapped).toEqual({
      status: "unavailable",
      reason_code: "KNOWLEDGE_SEARCH_UNAVAILABLE",
      checked_at: CHECKED_AT,
    })
    expect(mapped).not.toHaveProperty("latency_ms")
    expect(mapped).not.toHaveProperty("model")
    expect(mapped).not.toHaveProperty("endpoint")
  })

  it("preserves only the actionable dimension-mismatch reason", () => {
    expect(
      mapKnowledgeSearchCapability({
        checked_at: CHECKED_AT,
        embedding_model: available,
        knowledge_search_and_indexing: {
          status: "unavailable",
          reason_code: "EMBEDDING_DIMENSION_MISMATCH",
        },
      }),
    ).toEqual({
      status: "unavailable",
      reason_code: "EMBEDDING_DIMENSION_MISMATCH",
      checked_at: CHECKED_AT,
    })
  })

  it("fails closed when an inconsistent snapshot claims availability", () => {
    expect(
      mapKnowledgeSearchCapability({
        checked_at: CHECKED_AT,
        embedding_model: available,
        knowledge_search_and_indexing: {
          status: "available",
          reason_code: "KNOWLEDGE_ELASTICSEARCH_UNAVAILABLE",
        },
      }),
    ).toEqual({
      status: "unavailable",
      reason_code: "KNOWLEDGE_SEARCH_UNAVAILABLE",
      checked_at: CHECKED_AT,
    })
  })

  it.each([
    ["KNOWLEDGE_MODEL_NOT_CONFIGURED", "KNOWLEDGE_SEARCH_UNAVAILABLE"],
    ["KNOWLEDGE_EMBEDDING_UNAVAILABLE", "KNOWLEDGE_SEARCH_UNAVAILABLE"],
    ["EMBEDDING_DIMENSION_MISMATCH", "EMBEDDING_DIMENSION_MISMATCH"],
  ])("does not advertise search with a healthy index and %s", (reason, expected) => {
    expect(mapKnowledgeSearchCapability({
      checked_at: CHECKED_AT,
      embedding_model: { status: "unavailable", reason_code: reason },
      knowledge_search_and_indexing: available,
    })).toEqual({ status: "unavailable", reason_code: expected, checked_at: CHECKED_AT })
  })

  it("can search indexed content while parsing and reranking are offline", async () => {
    const online = { health: async () => {} }
    const offline = { health: async () => { throw new Error("offline") } }
    const probe = new KnowledgeProcessingHealthProbe({
      minio: online,
      embedding: online,
      docling: offline,
      elasticsearch: online,
      rerank: offline,
    })
    const reader = new KnowledgeSearchCapabilityReader(() => probe.check())

    await expect(reader.read()).resolves.toMatchObject({ status: "available", reason_code: null })
  })

  it("coalesces callers and never outlives a refreshed health snapshot", async () => {
    let now = 1_000
    const health = vi.fn(async () => {})
    const embedding = vi.fn(async () => {})
    const probe = new KnowledgeProcessingHealthProbe({
      minio: { health: async () => {} },
      embedding: { health: embedding },
      docling: { health: async () => {} },
      elasticsearch: { health },
      rerank: null,
    }, {
      cacheTtlMs: 30_000,
      now: () => now,
    })
    const reader = new KnowledgeSearchCapabilityReader(() => probe.check())

    const [first, second] = await Promise.all([reader.read(), reader.read()])
    expect(first).toEqual(second)
    expect(first.status).toBe("available")
    expect(health).toHaveBeenCalledOnce()

    await reader.read()
    expect(health).toHaveBeenCalledOnce()

    now += 30_001
    await reader.read()
    expect(health).toHaveBeenCalledTimes(2)
    embedding.mockRejectedValueOnce(new Error("offline"))
    probe.invalidate()
    expect((await reader.read()).status).toBe("unavailable")
  })

  it("does not cache a rejected probe and can recover on the next request", async () => {
    const checkHealth = vi
      .fn<
        () => Promise<{
          checked_at: string
          embedding_model: typeof available
          knowledge_search_and_indexing: {
            status: "available"
            reason_code: null
          }
        }>
      >()
      .mockRejectedValueOnce(new Error("probe failed"))
      .mockResolvedValueOnce({
        checked_at: CHECKED_AT,
        embedding_model: available,
        knowledge_search_and_indexing: {
          status: "available",
          reason_code: null,
        },
      })
    const reader = new KnowledgeSearchCapabilityReader(checkHealth)

    await expect(reader.read()).rejects.toThrow("probe failed")
    await expect(reader.read()).resolves.toMatchObject({ status: "available" })
    expect(checkHealth).toHaveBeenCalledTimes(2)
  })
})
