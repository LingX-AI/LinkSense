import { beforeEach, describe, expect, it, vi } from "vitest"

const undiciFetch = vi.hoisted(() => vi.fn())

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>()
  return { ...actual, fetch: undiciFetch }
})

import { trustedModelFetch } from "../src/lib/trusted-model-fetch.js"

describe("trustedModelFetch", () => {
  beforeEach(() => {
    undiciFetch.mockReset()
  })

  it("routes through undici fetch with the dedicated dispatcher", async () => {
    const response = new Response(null, { status: 204 })
    undiciFetch.mockResolvedValue(response)

    await expect(
      trustedModelFetch("https://models.example.test/v1", { method: "POST" }),
    ).resolves.toBe(response)

    expect(undiciFetch).toHaveBeenCalledOnce()
    const [input, init] = undiciFetch.mock.calls[0]!
    expect(input).toBe("https://models.example.test/v1")
    expect(init).toMatchObject({ method: "POST", redirect: "error" })
    expect(init?.dispatcher).toBeDefined()
  })
})
