import {
  agentRuntimeCatalogSchema,
  agentRuntimeSemverSchema,
  compareAgentRuntimeVersions,
  signedAgentRuntimeSchema,
  type AgentRuntimeCatalog,
} from "@linksense/shared"
import { z } from "zod"

import type { LinkSenseRedis } from "../../adapters/redis.js"
import { AppError } from "../../lib/errors.js"
import { readResponseWithLimit } from "../../lib/safe-http-fetch.js"

const tagPrefix = "refs/tags/agent-runtime-v"
const refsUrl = "https://api.github.com/repos/LingX-AI/LinkSense/git/matching-refs/tags/agent-runtime-v"
const cacheSchema = z.strictObject({
  etag: z.string().max(512).nullable(),
  checked: z.number().int().nonnegative(),
  release: agentRuntimeCatalogSchema,
})
type Cache = Pick<LinkSenseRedis, "getSystemUpdateCache" | "setSystemUpdateCache">

async function readJson(response: Response, limit: number): Promise<unknown> {
  if (!response.ok || !response.body) throw new AppError("RUNNER_UNAVAILABLE")
  const bytes = await readResponseWithLimit(response.body, limit, "RUNNER_UNAVAILABLE")
  return JSON.parse(bytes.toString("utf8"))
}

// Keep this channel separate from GitHub's latest product release. Neither a
// tag nor the shared cache is a source of authority for a Docker image.
export class AgentRuntimeCatalogReader {
  private inFlight: Promise<AgentRuntimeCatalog> | undefined

  constructor(private readonly cache: Cache, private readonly request: typeof fetch = fetch) {}

  async read(refresh: boolean): Promise<AgentRuntimeCatalog> {
    if (!this.inFlight) {
      this.inFlight = this.load(refresh).finally(() => { this.inFlight = undefined })
    }
    return this.inFlight
  }

  private async load(refresh: boolean): Promise<AgentRuntimeCatalog> {
    const raw = await this.cache.getSystemUpdateCache("agent-runtime").catch(() => null)
    let cached: z.infer<typeof cacheSchema> | undefined
    if (raw) {
      try {
        cached = cacheSchema.parse(JSON.parse(raw))
      } catch {
        // Ignore invalid cache entries, including entries from older releases.
      }
    }
    const now = Date.now()
    if (!refresh && cached && cached.checked <= now && now - cached.checked < 6 * 60 * 60_000) {
      return cached.release
    }
    const signal = AbortSignal.timeout(15_000)
    const response = await this.request(refsUrl, {
      signal,
      redirect: "error",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "LinkSense-update-checker",
        ...(!refresh && cached?.etag ? { "If-None-Match": cached.etag } : {}),
      },
    })
    let release: AgentRuntimeCatalog = null
    if (response.status === 304 && cached && !refresh) {
      release = cached.release
    } else {
      const refs = z.array(z.object({ ref: z.string().startsWith(tagPrefix) }))
        .parse(await readJson(response, 2_000_000))
      const versions = refs.map(({ ref }) => ref.slice(tagPrefix.length))
        .filter((value) => agentRuntimeSemverSchema.safeParse(value).success)
      const version = versions.sort(compareAgentRuntimeVersions).at(-1)
      if (version) release = { version, signed: await this.readAsset(version, signal) }
    }
    const entry = {
      checked: now,
      etag: response.headers.get("etag") ?? (response.status === 304 ? cached?.etag : null),
      release,
    }
    await this.cache.setSystemUpdateCache(JSON.stringify(entry), 7 * 24 * 3600, "agent-runtime").catch(() => {
      // The durable check schedule belongs to the Controller, not the cache.
    })
    return release
  }

  private async readAsset(version: string, signal: AbortSignal) {
    const url = new URL(`https://github.com/LingX-AI/LinkSense/releases/download/agent-runtime-v${version}/agent-runtime.json`)
    let response = await this.request(url, { signal, redirect: "manual" })
    if (response.status === 302) {
      await response.body?.cancel()
      const target = new URL(response.headers.get("location") ?? "")
      if (target.protocol !== "https:" || target.port || target.username || target.password ||
          !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(target.hostname)) {
        throw new AppError("RUNNER_UNAVAILABLE")
      }
      response = await this.request(target, { signal, redirect: "error" })
    }
    return signedAgentRuntimeSchema.parse(await readJson(response, 64_000))
  }
}
