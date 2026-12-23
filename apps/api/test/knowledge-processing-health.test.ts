import { describe, expect, it, vi } from "vitest"

import { AppError } from "../src/lib/errors.js"
import { KnowledgeProcessingError } from "../src/modules/knowledge-processing/errors.js"
import {
  KnowledgeProcessingHealthProbe,
  type KnowledgeHealthDependency,
} from "../src/modules/knowledge-processing/health.js"

describe("KnowledgeProcessingHealthProbe", () => {
  it("checks required storage independently of optional model and parsing probes", async () => {
    const optionalHealth = vi.fn(async () => {})
    const probe = new KnowledgeProcessingHealthProbe({
      minio: availableDependency(),
      docling: { health: optionalHealth },
      embedding: { health: optionalHealth },
      elasticsearch: { health: optionalHealth },
      rerank: null,
    })
    await expect(probe.checkStorage()).resolves.toMatchObject({ status: "available" })
    expect(optionalHealth).not.toHaveBeenCalled()
  })
  it("preserves a failed Hybrid runtime probe for deployment diagnostics", async () => {
    const probe = new KnowledgeProcessingHealthProbe({
      minio: availableDependency(),
      docling: failingDependency(
        new KnowledgeProcessingError(
          "KNOWLEDGE_DOCLING_CHUNKER_UNAVAILABLE",
        ),
      ),
      embedding: availableDependency(),
      elasticsearch: availableDependency(),
      rerank: null,
    })

    await expect(probe.check()).resolves.toMatchObject({
      document_parsing: {
        status: "unavailable",
        reason_code: "KNOWLEDGE_DOCLING_CHUNKER_UNAVAILABLE",
      },
    })
  })

  it("preserves the stable Elasticsearch contract error for diagnostics", async () => {
    const probe = new KnowledgeProcessingHealthProbe({
      minio: availableDependency(),
      docling: availableDependency(),
      embedding: availableDependency(),
      elasticsearch: failingDependency(
        new KnowledgeProcessingError(
          "KNOWLEDGE_ELASTICSEARCH_CONTRACT_INCOMPATIBLE",
        ),
      ),
      rerank: null,
    })

    await expect(probe.check()).resolves.toMatchObject({
      readiness: "ready",
      knowledge_search_and_indexing: {
        status: "unavailable",
        reason_code: "KNOWLEDGE_ELASTICSEARCH_CONTRACT_INCOMPATIBLE",
      },
    })
  })

  it("does not expose arbitrary Elasticsearch failures", async () => {
    const probe = new KnowledgeProcessingHealthProbe({
      minio: availableDependency(),
      docling: availableDependency(),
      embedding: availableDependency(),
      elasticsearch: failingDependency(new Error("sensitive upstream detail")),
      rerank: null,
    })

    await expect(probe.check()).resolves.toMatchObject({
      knowledge_search_and_indexing: {
        status: "unavailable",
        reason_code: "KNOWLEDGE_ELASTICSEARCH_UNAVAILABLE",
      },
    })
  })

  it("reuses external knowledge health probes for one minute by default", async () => {
    let now = 0
    const elasticsearchHealth = vi.fn(async () => undefined)
    const probe = new KnowledgeProcessingHealthProbe(
      {
        minio: availableDependency(),
        docling: availableDependency(),
        embedding: availableDependency(),
        elasticsearch: { health: elasticsearchHealth },
        rerank: null,
      },
      { now: () => now },
    )

    await probe.check()
    now = 59_999
    await probe.check()

    expect(elasticsearchHealth).toHaveBeenCalledTimes(1)

    now = 60_000
    await probe.check()

    expect(elasticsearchHealth).toHaveBeenCalledTimes(2)
  })

  it("shares concurrent manual refreshes for the same settings", async () => {
    const health = vi.fn(async () => {})
    const probe = new KnowledgeProcessingHealthProbe({
      minio: availableDependency(),
      docling: availableDependency(),
      elasticsearch: availableDependency(),
      embedding: { health },
      rerank: null,
    })
    const pending = probe.check()
    probe.invalidate()
    expect(await probe.check()).toBe(await pending)
    expect(health).toHaveBeenCalledOnce()
  })

  it("does not join a probe for previous settings or cache its late result", async () => {
    vi.useFakeTimers()
    try {
      let version = 1
      const embedding = vi.fn(async () => availableDependency())
        .mockImplementationOnce(async () => {
          await new Promise((resolve) => setTimeout(resolve, 100))
          throw new AppError("KNOWLEDGE_MODEL_NOT_CONFIGURED")
        })
      const probe = new KnowledgeProcessingHealthProbe({
        settingsVersion: async () => version,
        minio: availableDependency(),
        docling: availableDependency(),
        elasticsearch: availableDependency(),
        embedding,
        rerank: null,
      })
      const old = probe.check()
      await vi.advanceTimersByTimeAsync(0)
      version += 1
      const fresh = probe.check()
      await vi.advanceTimersByTimeAsync(100)
      const current = await fresh
      expect(current.embedding_model.status).toBe("available")
      expect((await old).embedding_model.status).toBe("unavailable")
      expect(await probe.check()).toBe(current)
    } finally {
      vi.useRealTimers()
    }
  })

  it("allows cold document parsing to outlast the ordinary five-second deadline", async () => {
    vi.useFakeTimers()
    try {
      const delayed = { health: () => new Promise<void>((done) => setTimeout(done, 6_100)) }
      const probe = new KnowledgeProcessingHealthProbe({
        minio: availableDependency(),
        docling: delayed,
        elasticsearch: availableDependency(),
        embedding: delayed,
        rerank: null,
      })
      const result = probe.check()
      await vi.advanceTimersByTimeAsync(6_100)
      expect(await result).toMatchObject({
        document_parsing: { status: "available", latency_ms: 6_100 },
        embedding_model: { status: "unavailable", latency_ms: 5_000 },
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("bounds a stalled parsing probe and retries on the next ten-second capability poll", async () => {
    vi.useFakeTimers()
    try {
      const health = vi.fn<KnowledgeHealthDependency["health"]>()
        .mockImplementationOnce((signal) => new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
        }))
        .mockResolvedValue(undefined)
      const probe = new KnowledgeProcessingHealthProbe({
        minio: availableDependency(),
        docling: { health },
        elasticsearch: availableDependency(),
        embedding: availableDependency(),
        rerank: null,
      })
      const result = probe.check()
      await vi.advanceTimersByTimeAsync(15_000)
      expect((await result).document_parsing).toMatchObject({
        status: "unavailable",
        reason_code: "KNOWLEDGE_DOCLING_UNAVAILABLE",
        latency_ms: 15_000,
      })
      expect(await probe.check()).toBe(await result)
      await vi.advanceTimersByTimeAsync(10_000)
      expect((await probe.check()).document_parsing.status).toBe("available")
    } finally {
      vi.useRealTimers()
    }
  })

  it("distinguishes an unconfigured embedding model from a service outage", async () => {
    const probe = new KnowledgeProcessingHealthProbe({
      minio: availableDependency(),
      docling: availableDependency(),
      embedding: async () => {
        throw new AppError("KNOWLEDGE_MODEL_NOT_CONFIGURED")
      },
      elasticsearch: availableDependency(),
      rerank: null,
    })

    await expect(probe.check()).resolves.toMatchObject({
      embedding_model: {
        status: "unavailable",
        reason_code: "KNOWLEDGE_MODEL_NOT_CONFIGURED",
      },
    })
  })
})

function availableDependency(): KnowledgeHealthDependency {
  return {
    health: () => Promise.resolve(),
  }
}

function failingDependency(error: Error): KnowledgeHealthDependency {
  return {
    health: () => Promise.reject(error),
  }
}
