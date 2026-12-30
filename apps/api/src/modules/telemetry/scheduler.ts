import { Queue, Worker } from "bullmq"

import { bullMqConnection } from "../../adapters/jobs.js"
import type { TelemetryService } from "./service.js"

const queueName = "linksense-community-statistics"

export class TelemetryScheduler {
  private queue?: Queue
  private worker?: Worker

  constructor(
    private readonly redisUrl: string,
    private readonly service: TelemetryService,
    private readonly disabled: boolean,
  ) {}

  async start(): Promise<void> {
    if (this.disabled) return this.service.suspend()
    if (this.queue) return
    const connection = bullMqConnection(this.redisUrl)
    this.queue = new Queue(queueName, { connection })
    await this.queue.setGlobalConcurrency(1)
    // A single recurring wake-up. Payloads, authorizations and retry times never enter Redis.
    await this.queue.upsertJobScheduler("check", { every: 60_000 }, {
      name: "check", data: {}, opts: { attempts: 1, removeOnComplete: true, removeOnFail: 10 },
    })
    this.worker = new Worker(queueName, async (_job, _token, signal) => {
      try {
        await this.service.tick(signal ?? new AbortController().signal)
      } catch {
        throw new Error("Statistics check failed")
      }
    }, { connection, concurrency: 1 })
  }

  async close(): Promise<void> {
    const closing = this.worker?.close()
    this.worker?.cancelAllJobs()
    await Promise.all([closing, this.queue?.close()])
  }
}
