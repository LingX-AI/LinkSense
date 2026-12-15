import { describe, expect, it, vi } from "vitest"

import { AgentRuntimeCatalogReader } from "../src/modules/system/agent-runtime-catalog.js"

const envelope = { manifest: Buffer.from("{}").toString("base64"), signature: Buffer.alloc(64).toString("base64") }
const tags = ["1.9.0", "1.10.0", "2.0.0-alpha.1"].map(version => ({ ref: "refs/tags/agent-runtime-v" + version }))

function cache() {
  let data: string | null = null
  return {
    getSystemUpdateCache: vi.fn(async () => data),
    setSystemUpdateCache: vi.fn(async (value: string) => { data = value }),
  }
}

describe("Agent Runtime release catalog", () => {
  it("coalesces concurrent reads, picks the newest stable tag and isolates the shared cache from product releases", async () => {
    const store = cache()
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(tags, { headers: { etag: '"runtime-1"' } }))
      .mockResolvedValueOnce(Response.redirect("https://release-assets.githubusercontent.com/asset"))
      .mockResolvedValueOnce(Response.json(envelope))
    const reader = new AgentRuntimeCatalogReader(store, request)
    const expected = { version: "1.10.0", signed: envelope }
    await expect(Promise.all([reader.read(false), reader.read(false)])).resolves.toEqual([expected, expected])
    expect(String(request.mock.calls[1]?.[0])).toBe("https://github.com/LingX-AI/LinkSense/releases/download/agent-runtime-v1.10.0/agent-runtime.json")
    const replica = new AgentRuntimeCatalogReader(store, request)
    await expect(replica.read(false)).resolves.toEqual(expected)
    expect(store.getSystemUpdateCache).toHaveBeenCalledWith("agent-runtime")
    expect(store.setSystemUpdateCache).toHaveBeenCalledWith(expect.any(String), expect.any(Number), "agent-runtime")
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValueOnce(Response.json([]))
    await expect(replica.read(true)).resolves.toBeNull()
    expect(request).toHaveBeenCalledTimes(4)
  })

  it("revalidates the last successful result with ETag and bounds asset responses", async () => {
    const store = cache()
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
      .mockResolvedValueOnce(Response.json(tags))
      .mockResolvedValueOnce(new Response("x".repeat(64_001)))
    await store.setSystemUpdateCache(JSON.stringify({ checked: 0, etag: '"runtime"', release: { version: "1.0.0", signed: envelope } }))
    const reader = new AgentRuntimeCatalogReader(store, request)
    await expect(reader.read(false)).resolves.toMatchObject({ version: "1.0.0" })
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ "If-None-Match": '"runtime"' })
    await expect(reader.read(true)).rejects.toThrow()
  })

  it.each(["https://example.test/asset", "https://release-assets.githubusercontent.com.evil.test/asset", "http://localhost/"])(
    "never follows an untrusted release redirect to %s", async (url) => {
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(tags)).mockResolvedValueOnce(Response.redirect(url))
      const reader = new AgentRuntimeCatalogReader(cache(), request)
      await expect(reader.read(true)).rejects.toThrow()
      expect(request).toHaveBeenCalledTimes(2)
    },
  )
})
