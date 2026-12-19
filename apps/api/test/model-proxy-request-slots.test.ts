import { afterEach, describe, expect, it, vi } from "vitest"

import { reserveLocalModelSlot } from "../src/modules/model-proxy/request-slots.js"

afterEach(() => {
  vi.useRealTimers()
})

describe("desktop model request slots", () => {
  it("renews an owned slot while active and stops after release", async () => {
    vi.useFakeTimers()
    const evaluate = vi.fn(async () => 1)
    const remove = vi.fn<(key: string, ticket: string) => Promise<number>>(
      async () => 1,
    )
    const reservation = await reserveLocalModelSlot(
      { eval: evaluate, zrem: remove } as never,
      "10000000-0000-4000-8000-000000000001",
    )
    const ticket = evaluate.mock.calls[0]?.at(-1)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(evaluate).toHaveBeenCalledTimes(2)
    expect(evaluate.mock.calls[1]?.at(-2)).toBe(ticket)
    expect(reservation.signal.aborted).toBe(false)

    await reservation.release()
    await vi.advanceTimersByTimeAsync(190_000)

    expect(evaluate).toHaveBeenCalledTimes(2)
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      "linksense:desktop-local-model-slots:10000000-0000-4000-8000-000000000001",
      ticket,
    )
  })

  it("fences only the reservation whose ownership renewal fails", async () => {
    vi.useFakeTimers()
    const tickets: unknown[] = []
    const evaluate = vi.fn(async (...args: unknown[]) => {
      const script = String(args[0])
      const ticket = args.at(-2)
      if (!script.includes("ZSCORE")) {
        tickets.push(args.at(-1))
        return 1
      }
      return ticket === tickets[0] ? 0 : 1
    })
    const remove = vi.fn<(key: string, ticket: string) => Promise<number>>(
      async () => 1,
    )
    const redis = { eval: evaluate, zrem: remove } as never
    const first = await reserveLocalModelSlot(
      redis,
      "10000000-0000-4000-8000-000000000001",
    )
    const second = await reserveLocalModelSlot(
      redis,
      "10000000-0000-4000-8000-000000000001",
    )

    await vi.advanceTimersByTimeAsync(60_000)

    expect(first.signal.aborted).toBe(true)
    expect(second.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(evaluate.mock.calls.filter((call) =>
      String(call[0]).includes("ZSCORE") && call.at(-2) === tickets[0]
    )).toHaveLength(1)

    await Promise.all([first.release(), second.release()])
    expect(remove).toHaveBeenCalledTimes(2)
    expect(new Set(remove.mock.calls.map((call) => call[1]))).toEqual(
      new Set(tickets),
    )
  })
})
