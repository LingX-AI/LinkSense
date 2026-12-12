import type { FastifyReply, FastifyRequest } from "fastify"

import { AppError } from "../../lib/errors.js"

export const requestLimit = 16 * 1024 * 1024
export const requestDeadlineMs = 180_000
export const streamIdleDeadlineMs = 180_000

export function requestDeadline(
  request: FastifyRequest,
  reply: FastifyReply,
  milliseconds: number,
): {
  signal: AbortSignal
  handOff(): AbortSignal
} {
  const setup = new AbortController()
  const client = new AbortController()
  const signal = AbortSignal.any([setup.signal, client.signal])
  const timer = setTimeout(() => {
    setup.abort()
    if (reply.sent || reply.raw.destroyed) return
    if (reply.raw.headersSent) {
      reply.raw.destroy()
      return
    }
    reply.header("connection", "close")
    void reply.send(
      new AppError(
        "RUNNER_UNAVAILABLE",
        undefined,
        request.raw.complete ? 504 : 408,
      ),
    )
  }, milliseconds)
  timer.unref()
  reply.raw.once("close", () => {
    clearTimeout(timer)
    if (!reply.raw.writableFinished) client.abort()
  })
  return {
    signal,
    handOff: () => {
      clearTimeout(timer)
      return client.signal
    },
  }
}
