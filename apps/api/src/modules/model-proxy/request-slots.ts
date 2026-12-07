import { randomUUID } from "node:crypto"

import type { Redis } from "ioredis"
import { z } from "zod"

import { AppError } from "../../lib/errors.js"

const concurrentRequests = 4
const slotTtlMs = 190_000
const slotRenewalMs = 60_000

export type LocalModelSlotReservation = {
  signal: AbortSignal
  release(): Promise<void>
}

export async function reserveLocalModelSlot(
  redis: Pick<Redis, "eval" | "zrem">,
  ownerId: string,
): Promise<LocalModelSlotReservation> {
  const key = `linksense:desktop-local-model-slots:${z
    .uuid()
    .parse(ownerId)
    .toLowerCase()}`
  const ticket = randomUUID()
  const acquired = await redis.eval(
    `
      local clock = redis.call('TIME')
      local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
      redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
      if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
      redis.call('ZADD', KEYS[1], now + tonumber(ARGV[2]), ARGV[3])
      redis.call('PEXPIRE', KEYS[1], ARGV[2])
      return 1
    `,
    1,
    key,
    concurrentRequests,
    slotTtlMs,
    ticket,
  )
  if (acquired !== 1) {
    throw new AppError("RUNNER_UNAVAILABLE", undefined, 429)
  }

  const controller = new AbortController()
  let released = false
  let renewalStopped = false
  let renewing: Promise<void> | null = null
  const timer = setInterval(() => {
    if (released || renewalStopped || renewing) return
    renewing = renewLocalModelSlot(redis, key, ticket)
      .then((renewed) => {
        if (!renewed && !released) {
          renewalStopped = true
          clearInterval(timer)
          controller.abort(new AppError("RUNNER_UNAVAILABLE"))
        }
      })
      .catch(() => {
        if (!released) {
          renewalStopped = true
          clearInterval(timer)
          controller.abort(new AppError("RUNNER_UNAVAILABLE"))
        }
      })
      .finally(() => {
        renewing = null
      })
  }, slotRenewalMs)
  timer.unref()

  return {
    signal: controller.signal,
    release: async () => {
      if (released) return
      released = true
      renewalStopped = true
      clearInterval(timer)
      await renewing
      await redis.zrem(key, ticket)
    },
  }
}

async function renewLocalModelSlot(
  redis: Pick<Redis, "eval">,
  key: string,
  ticket: string,
): Promise<boolean> {
  const renewed = await redis.eval(
    `
      local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
      if not score then return 0 end
      local clock = redis.call('TIME')
      local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
      if tonumber(score) <= now then
        redis.call('ZREM', KEYS[1], ARGV[1])
        return 0
      end
      redis.call('ZADD', KEYS[1], 'XX', now + tonumber(ARGV[2]), ARGV[1])
      redis.call('PEXPIRE', KEYS[1], ARGV[2])
      return 1
    `,
    1,
    key,
    ticket,
    slotTtlMs,
  )
  return renewed === 1
}
