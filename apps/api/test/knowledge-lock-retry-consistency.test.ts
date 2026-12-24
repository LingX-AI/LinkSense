import { UnrecoverableError } from "bullmq"
import type { Job } from "bullmq"
import { Redis } from "ioredis"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { KnowledgeProcessingError } from "../src/modules/knowledge-processing/errors.js"
import {
  KnowledgePipelineProcessor,
  KnowledgeProcessingScheduler,
  RedisKnowledgeDocumentLock,
  RedisKnowledgeIndexingExecutor,
  type KnowledgePipelineStateStore,
  type KnowledgeProcessingJob,
} from "../src/modules/knowledge-processing/pipeline.js"
import { createImageUnderstandingSnapshot } from "../src/modules/system/image-understanding-settings.js"

const ids = {
  knowledgeBase: "00000000-0000-4000-8000-000000000001",
  document: "00000000-0000-4000-8000-000000000002",
  version: "00000000-0000-4000-8000-000000000003",
  generation: "00000000-0000-4000-8000-000000000004",
  actor: "00000000-0000-4000-8000-000000000005",
}

function job(overrides: Partial<KnowledgeProcessingJob> = {}): KnowledgeProcessingJob {
  return {
    operation: "upload",
    knowledgeBaseId: ids.knowledgeBase,
    documentId: ids.document,
    documentVersionId: ids.version,
    processingGeneration: ids.generation,
    requestedBy: ids.actor,
    sourceFormat: "pdf",
    ocrEnabled: false,
    startStage: "parsing",
    parserConfigDigest: "a".repeat(64),
    chunking: {
      tokenizer: "/models/tokenizers/Qwen3-Embedding-4B",
      childMaxTokens: 768,
      parentMaxTokens: 3_000,
      embeddingMaxInputTokens: 8_192,
      configDigest: "c".repeat(64),
    },
    imageUnderstanding: createImageUnderstandingSnapshot(null),
    embeddingProfileHash: "d".repeat(64),
    ...overrides,
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function withDeadline<T>(promise: Promise<T>, ms = 4_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("operation exceeded test deadline")), ms)
  })
  return Promise.race([promise, deadline]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

class FakeRedis {
  values = new Map<string, string>()
  renewFailuresRemaining = 0
  renewResultOverride: number | null = null
  hangRenewEval = false

  async set(key: string, token: string): Promise<"OK" | null> {
    if (this.values.has(key)) return null
    this.values.set(key, token)
    return "OK"
  }

  async eval(script: string, _numKeys: number, ...args: unknown[]): Promise<number> {
    if (script.includes("PEXPIRE")) {
      if (this.hangRenewEval) {
        return new Promise<number>(() => undefined)
      }
      if (this.renewFailuresRemaining > 0) {
        this.renewFailuresRemaining -= 1
        throw new Error("simulated transient Redis socket reset")
      }
      if (this.renewResultOverride !== null) return this.renewResultOverride
      const [key, token] = args as [string, string, string]
      return this.values.get(key) === token ? 1 : 0
    }
    const [key, token] = args as [string, string]
    if (this.values.get(key) === token) {
      this.values.delete(key)
      return 1
    }
    return 0
  }

  async quit(): Promise<"OK"> {
    return "OK"
  }
}

describe.each([
  { resource: "document lock", code: "KNOWLEDGE_DOCUMENT_BUSY" },
  { resource: "indexing slot", code: "KNOWLEDGE_ELASTICSEARCH_OPERATION_FAILED" },
])("Redis $resource deadlines", ({ resource, code }) => {
  let redis: Redis
  beforeEach(() => {
    vi.useFakeTimers()
    redis = new Redis({ lazyConnect: true, enableOfflineQueue: false })
    vi.spyOn(redis, "set").mockResolvedValue("OK")
    vi.spyOn(redis, "eval").mockResolvedValue(1)
  })
  afterEach(() => {
    redis.disconnect()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function run(operation: (signal: AbortSignal) => Promise<void>) {
    return resource === "document lock"
      ? new RedisKnowledgeDocumentLock("redis://localhost", {}, redis)
          .runExclusive(ids.document, operation)
      : new RedisKnowledgeIndexingExecutor("redis://localhost", "test", 1, {}, redis)
          .run({ operation })
  }

  it("does not start work when the SET reply arrives after the TTL", async () => {
    vi.mocked(redis.set).mockImplementationOnce(async () => {
      await sleep(60_001)
      return "OK" as const
    })
    const operation = vi.fn(async () => undefined)
    const result = run(operation).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(60_001)
    expect(operation).not.toHaveBeenCalled()
    expect(await result).toMatchObject({ code, retryable: true })
  })

  it("expires at the server deadline despite a delayed PEXPIRE reply and later outages", async () => {
    let expiresAt = 0
    const start = performance.now()
    vi.mocked(redis.eval).mockImplementationOnce(async () => {
      expiresAt = performance.now() + 60_000
      await sleep(15_000)
      return 1
    }).mockRejectedValue(new Error("Redis offline"))
    let reason: unknown
    const result = run(async (signal) => {
      await sleep(80_001)
      reason = signal.reason
    }).catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(80_001)
    expect(expiresAt - start).toBe(80_000)
    expect(reason).toMatchObject({ code, retryable: true })
    expect(await result).toMatchObject({ code, retryable: true })
  })

  it("rejects completion at expiry even when the renewal timer is delayed", async () => {
    const result = run(async () => {
      // Simulate an occupied event loop without yielding to timer callbacks.
      vi.advanceTimersByTime(60_000)
    })
    await expect(result).rejects.toMatchObject({ code, retryable: true })
  })
})

describe("RedisKnowledgeDocumentLock lease renewal resilience", () => {
  it("survives transient Redis renewal errors within the active lease window", async () => {
    const fakeRedis = new FakeRedis()
    fakeRedis.renewFailuresRemaining = 2
    const lock = new RedisKnowledgeDocumentLock(
      "redis://localhost:6379",
      { leaseMs: 1_500, renewalMs: 120 },
      fakeRedis as unknown as Redis,
    )
    let observedAbort = false

    const result = await withDeadline(
      lock.runExclusive(ids.document, async (signal) => {
        for (let i = 0; i < 8; i += 1) {
          await sleep(80)
          if (signal.aborted) observedAbort = true
        }
        return "completed"
      }),
    )

    expect(result).toBe("completed")
    expect(observedAbort).toBe(false)
  })

  it("aborts hung renewal commands on completion instead of deadlocking runExclusive", async () => {
    const fakeRedis = new FakeRedis()
    const lock = new RedisKnowledgeDocumentLock(
      "redis://localhost:6379",
      { leaseMs: 900, renewalMs: 100 },
      fakeRedis as unknown as Redis,
    )
    // Start operation only once the renewal timer has had a chance to fire.
    const pending = lock.runExclusive(ids.document, async () => {
      await sleep(220)
      return "fast-finish"
    })
    fakeRedis.hangRenewEval = true
    const result = await withDeadline(pending, 3_000)
    expect(result).toBe("fast-finish")
  })

  it("surfaces genuine lock loss as a retryable BUSY reason and never as user cancellation", async () => {
    const fakeRedis = new FakeRedis()
    fakeRedis.renewResultOverride = 0
    const lock = new RedisKnowledgeDocumentLock(
      "redis://localhost:6379",
      { leaseMs: 1_500, renewalMs: 120 },
      fakeRedis as unknown as Redis,
    )
    let abortReason: unknown

    const error = await lock
      .runExclusive(ids.document, async (lockSignal) => {
        await new Promise<void>((resolve) => {
          lockSignal.addEventListener("abort", () => resolve(), { once: true })
        })
        abortReason = lockSignal.reason
        // Mimics assertCanContinue throwing PROCESSING_CANCELLED on an aborted signal.
        throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
      })
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(KnowledgeProcessingError)
    expect((error as KnowledgeProcessingError).code).toBe("KNOWLEDGE_DOCUMENT_BUSY")
    expect((error as KnowledgeProcessingError).retryable).toBe(true)
    expect(isBusyError(abortReason)).toBe(true)
  })

  it("preserves external caller cancellation as PROCESSING_CANCELLED", async () => {
    const fakeRedis = new FakeRedis()
    const lock = new RedisKnowledgeDocumentLock(
      "redis://localhost:6379",
      { leaseMs: 1_500, renewalMs: 120 },
      fakeRedis as unknown as Redis,
    )
    const outer = new AbortController()

    const error = await lock
      .runExclusive(
        ids.document,
        async (lockSignal) => {
          await sleep(120)
          outer.abort()
          await sleep(40)
          expect(lockSignal.aborted).toBe(true)
          throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
        },
        outer.signal,
      )
      .catch((caught: unknown) => caught)

    expect(error).toMatchObject({
      code: "KNOWLEDGE_PROCESSING_CANCELLED",
      retryable: false,
    })
  })
})

describe("RedisKnowledgeIndexingExecutor slot renewal resilience", () => {
  it("survives transient Redis errors during slot renewal", async () => {
    const fakeRedis = new FakeRedis()
    fakeRedis.renewFailuresRemaining = 2
    const executor = new RedisKnowledgeIndexingExecutor(
      "redis://localhost:6379",
      "test-namespace",
      1,
      { leaseMs: 1_500, renewalMs: 120, pollMs: 50 },
      fakeRedis as unknown as Redis,
    )
    let observedAbort = false

    const result = await withDeadline(
      executor.run({
        operation: async (signal) => {
          for (let i = 0; i < 7; i += 1) {
            await sleep(80)
            if (signal.aborted) observedAbort = true
          }
          return "indexed"
        },
      }),
    )

    expect(result).toBe("indexed")
    expect(observedAbort).toBe(false)
  })

  it("reports lost indexing slots as retryable Elasticsearch unavailable errors", async () => {
    const fakeRedis = new FakeRedis()
    fakeRedis.renewResultOverride = 0
    const executor = new RedisKnowledgeIndexingExecutor(
      "redis://localhost:6379",
      "test-namespace",
      1,
      { leaseMs: 1_500, renewalMs: 120, pollMs: 50 },
      fakeRedis as unknown as Redis,
    )

    const error = await executor
      .run({
        operation: async (signal) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
          expect(isElasticsearchError(signal.reason)).toBe(true)
          throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
        },
      })
      .catch((caught: unknown) => caught)

    expect(isElasticsearchError(error)).toBe(true)
  })
})

function isBusyError(value: unknown): boolean {
  return (
    value instanceof KnowledgeProcessingError &&
    value.code === "KNOWLEDGE_DOCUMENT_BUSY" &&
    value.retryable
  )
}

function isElasticsearchError(value: unknown): boolean {
  return (
    value instanceof KnowledgeProcessingError &&
    value.code === "KNOWLEDGE_ELASTICSEARCH_OPERATION_FAILED" &&
    value.retryable
  )
}

describe("KnowledgeProcessingScheduler processQueueJob terminal/retry consistency", () => {
  function harness(
    processorProcess: (
      job: KnowledgeProcessingJob,
      stage: string,
      signal?: AbortSignal,
    ) => Promise<unknown>,
  ) {
    const state: KnowledgePipelineStateStore = {
      isCurrentGeneration: vi.fn(async () => true),
      isCancellationRequested: vi.fn(async () => false),
      requestCancellation: vi.fn(async () => undefined),
      transition: vi.fn(async () => undefined),
      getActiveExternalTask: vi.fn(async () => null),
      recordExternalTask: vi.fn(async (_job, _kind, taskId) => ({ taskId, attemptNo: 1 })),
      discardExternalTask: vi.fn(async () => true),
      completeExternalTask: vi.fn(async () => true),
      markFailed: vi.fn(async () => undefined),
      recordRetry: vi.fn(async () => undefined),
    }
    const scheduler = Object.create(
      KnowledgeProcessingScheduler.prototype,
    ) as KnowledgeProcessingScheduler
    Object.assign(scheduler as unknown as Record<string, unknown>, {
      state,
      processor: { process: vi.fn(processorProcess) },
      documentLock: {
        runExclusive: vi.fn(
          async (
            _documentId: string,
            operation: (signal: AbortSignal) => Promise<unknown>,
            signal?: AbortSignal,
          ) => operation(signal ?? new AbortController().signal),
        ),
      },
      activeControllers: new Map<string, Set<AbortController>>(),
      queues: new Map(),
      documentRebuildQueues: new Map(),
      queuesForLane: () => new Map(),
      requiredQueue: () => ({ add: vi.fn(async () => undefined), getJob: vi.fn(async () => null) }),
    })
    const queueAdd = vi.fn(async () => undefined)
    Object.assign(scheduler as unknown as Record<string, unknown>, {
      requiredQueue: () => ({ add: queueAdd, getJob: vi.fn(async () => null) }),
    })
    type QueueStage = KnowledgeProcessingJob["startStage"]
    const run = (
      attemptsMade: number,
      attemptsStarted: number,
      stage: QueueStage = "indexing",
      overrides: Partial<KnowledgeProcessingJob> = {},
    ) => {
      const queueJob = {
        data: job(overrides),
        attemptsMade,
        attemptsStarted,
      } as unknown as Job<KnowledgeProcessingJob, void, QueueStage>
      return (
        scheduler as unknown as {
          processQueueJob: (
            stage: QueueStage,
            job: Job<KnowledgeProcessingJob, void, QueueStage>,
            lane: "normal",
          ) => Promise<void>
        }
      ).processQueueJob(stage, queueJob, "normal")
    }
    return { scheduler, state, run, queueAdd }
  }

  it("never lets BullMQ retry after marking the document failed on attempt-exhaustion from stalls", async () => {
    const { state, run } = harness(async () => {
      throw new KnowledgeProcessingError("KNOWLEDGE_EXTERNAL_SERVICE_UNAVAILABLE", {
        retryable: true,
      })
    })
    // attemptsMade is still 0 (e.g. after stalls), but attemptsStarted exhausted budget.
    const error = await run(0, 3).catch((caught: unknown) => caught)

    expect(state.markFailed).toHaveBeenCalledTimes(1)
    expect(state.recordRetry).not.toHaveBeenCalled()
    expect(error).toBeInstanceOf(UnrecoverableError)
  })

  it("treats KNOWLEDGE_DOCUMENT_BUSY as retryable even if constructed with default retryable=false", async () => {
    const { state, run } = harness(async () => {
      throw new KnowledgeProcessingError("KNOWLEDGE_DOCUMENT_BUSY")
    })
    const error = await run(0, 1).catch((caught: unknown) => caught)

    expect(state.markFailed).not.toHaveBeenCalled()
    expect(state.recordRetry).toHaveBeenCalledTimes(1)
    expect(error).not.toBeInstanceOf(UnrecoverableError)
    expect(isBusyError(error)).toBe(true)
  })

  it.each([
    { name: "cancelled", current: true, cancelled: true },
    { name: "superseded or completed", current: false, cancelled: false },
  ])("stops $name jobs without marking them failed or retrying", async ({ current, cancelled }) => {
    const { state, run } = harness(async () => {
      throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
    })
    vi.mocked(state.isCurrentGeneration).mockResolvedValue(current)
    vi.mocked(state.isCancellationRequested).mockResolvedValue(cancelled)
    const error = await run(0, 1).catch((caught: unknown) => caught)

    expect(state.markFailed).not.toHaveBeenCalled()
    expect(state.recordRetry).not.toHaveBeenCalled()
    expect(error).toBeInstanceOf(UnrecoverableError)
  })

  it("settles an active job when an internal cancellation left its generation processing", async () => {
    const { state, run, queueAdd } = harness(async () => {
      throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
    })

    await expect(run(0, 1, "activating")).rejects.toBeInstanceOf(UnrecoverableError)
    expect(state.markFailed).toHaveBeenCalledExactlyOnceWith({
      job: job(),
      stage: "activating",
      errorCode: "KNOWLEDGE_PROCESSING_CANCELLED",
    })
    expect(state.recordRetry).not.toHaveBeenCalled()
    expect(queueAdd).not.toHaveBeenCalled()
  })

  it("aborts sibling in-flight controllers for the same document generation on terminal failure", async () => {
    let siblingSignal: AbortSignal | undefined
    let siblingStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      siblingStarted = resolve
    })
    let releaseSibling: (() => void) | undefined
    const siblingGate = new Promise<void>((resolve) => {
      releaseSibling = resolve
    })
    const processorProcess = vi.fn(async (_job: unknown, stage: string, signal?: AbortSignal) => {
      if (stage === "parsing") {
        siblingSignal = signal
        siblingStarted?.()
        await siblingGate
        return
      }
      throw new KnowledgeProcessingError("KNOWLEDGE_DOCUMENT_STRUCTURE_INVALID")
    })
    const { scheduler, run } = harness(async () => undefined)
    Object.assign(scheduler as unknown as Record<string, unknown>, {
      processor: { process: processorProcess },
    })

    const siblingRun = run(0, 1, "parsing")
    const siblingAssertion = expect(siblingRun).rejects.toBeInstanceOf(UnrecoverableError)
    await started
    await expect(run(0, 1, "indexing")).rejects.toBeInstanceOf(UnrecoverableError)
    releaseSibling?.()

    expect(siblingSignal?.aborted).toBe(true)
    await siblingAssertion
  })

  it("never aborts controllers of a newer processing generation on an older generation terminal failure", async () => {
    const genOld = "00000000-0000-4000-8000-0000000000a1"
    const genNew = "00000000-0000-4000-8000-0000000000b2"
    const verOld = "00000000-0000-4000-8000-0000000000a2"
    const verNew = "00000000-0000-4000-8000-0000000000b3"
    let releaseNew: (() => void) | undefined
    const newGate = new Promise<void>((resolve) => {
      releaseNew = resolve
    })
    let newSignal: AbortSignal | undefined
    const base = harness(async (j, _stage, signal) => {
      if (j.processingGeneration === genNew) {
        newSignal = signal
        await newGate
        if (signal?.aborted) {
          throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
        }
        return
      }
      throw new KnowledgeProcessingError("KNOWLEDGE_DOCUMENT_STRUCTURE_INVALID")
    })
    const newRun = base.run(0, 1, "parsing", {
      processingGeneration: genNew,
      documentVersionId: verNew,
    })
    while (!newSignal) await sleep(5)
    await expect(
      base.run(0, 1, "indexing", {
        processingGeneration: genOld,
        documentVersionId: verOld,
      }),
    ).rejects.toBeInstanceOf(UnrecoverableError)
    expect(newSignal!.aborted).toBe(false)
    releaseNew?.()
    await expect(newRun).resolves.toBeUndefined()
  })

  it("does not enqueue the next stage when its controller was aborted during a stage that returns cleanly", async () => {
    const schedulerRef: { current?: KnowledgeProcessingScheduler } = {}
    const { scheduler, run, queueAdd } = harness(async () => {
      await schedulerRef.current!.cancelJob(job())
    })
    schedulerRef.current = scheduler
    await expect(run(0, 1, "parsing")).rejects.toBeInstanceOf(UnrecoverableError)
    expect(queueAdd).not.toHaveBeenCalled()
  })
})

describe("KnowledgePipelineProcessor lock-loss signal propagation", () => {
  it("propagates a lock-loss Busy signal reason instead of masking it as PROCESSING_CANCELLED", async () => {
    const lostSignal = AbortSignal.abort(
      new KnowledgeProcessingError("KNOWLEDGE_DOCUMENT_BUSY", { retryable: true }),
    )
    const state = {
      transition: vi.fn(async () => undefined),
      isCurrentGeneration: vi.fn(async () => true),
      isCancellationRequested: vi.fn(async () => false),
    }
    const processor = new KnowledgePipelineProcessor({
      state: state as unknown as KnowledgePipelineStateStore,
      workspace: {} as never,
      docling: {} as never,
      embedding: {} as never,
      elasticsearch: {} as never,
      indexingExecutor: {} as never,
      documentLock: {
        async runExclusive<T>(
          _documentId: string,
          operation: (signal: AbortSignal) => Promise<T>,
        ): Promise<T> {
          return operation(lostSignal);
        },
        close: vi.fn(async () => undefined),
      },
      imageUnderstandingClient: {} as never,
      imageUnderstandingSettings: {} as never,
      imageUnderstandingConcurrency: 1,
      doclingTimeoutSeconds: 60,
    })

    const error = await processor
      .process(job(), "activating")
      .catch((caught: unknown) => caught)

    expect(isBusyError(error)).toBe(true)
  })
})
