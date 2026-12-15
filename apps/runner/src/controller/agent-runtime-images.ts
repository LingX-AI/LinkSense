import { createPublicKey, verify, type KeyObject } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import {
  AGENT_RUNTIME_COMPATIBILITY,
  agentRuntimeCatalogSchema,
  agentRuntimeManifestSchema,
  signedAgentRuntimeSchema,
  type AgentRuntimeCatalog,
  type AgentRuntimeManifest,
  type SignedAgentRuntime,
} from "@linksense/shared"
import { z } from "zod"

import type { RunnerConfig } from "../config.js"
import { DockerEngineError, type DockerEngineClient } from "../docker/engine-client.js"
import type { WorkerImage } from "./worker-provider.js"

const origin = "ghcr.io/lingx-ai/linksense-worker"
const mirror = "linksense-registry.cn-shenzhen.cr.aliyuncs.com/rainbow/linksense"
const repositories = [mirror, origin] as const
export const installedRuntimeSchema = z.union([
  z.literal("bundled"),
  z.strictObject({
    repository: z.enum(repositories),
    signed: signedAgentRuntimeSchema,
    downloaded: z.boolean(),
  }),
])
export type InstalledRuntime = z.infer<typeof installedRuntimeSchema>
type RuntimeDocker = Pick<DockerEngineClient, "inspectImage" | "pullImage" | "removeUnusedImage">

export class IncompatibleRuntime extends Error {}
export class InvalidRuntimeSignature extends Error {}

export function runtimePublicKey(encoded: string): KeyObject {
  const key = createPublicKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "spki" })
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Invalid Agent Runtime verification key")
  return key
}

export function verifyRuntimeManifest(signed: SignedAgentRuntime, key: KeyObject): AgentRuntimeManifest {
  const bytes = Buffer.from(signed.manifest, "base64")
  if (!verify(null, bytes, key, Buffer.from(signed.signature, "base64"))) {
    throw new InvalidRuntimeSignature()
  }
  const parsed = agentRuntimeManifestSchema.safeParse(JSON.parse(bytes.toString("utf8")))
  if (!parsed.success || !isDeepStrictEqual(AGENT_RUNTIME_COMPATIBILITY, parsed.data.compatibility)) {
    throw new IncompatibleRuntime()
  }
  return parsed.data
}

export async function fetchRuntimeCatalog(config: RunnerConfig, refresh: boolean, signal: AbortSignal): Promise<AgentRuntimeCatalog> {
  const url = new URL("/internal/runner/agent-runtime", config.LINKSENSE_API_INTERNAL_URL)
  url.searchParams.set("refresh", String(refresh))
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${config.LINKSENSE_RUNNER_SHARED_SECRET}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    redirect: "error",
  })
  if (!response.ok) throw new Error("Agent Runtime check failed")
  return z.object({ success: z.literal(true), data: agentRuntimeCatalogSchema }).parse(await response.json()).data
}

export class RuntimeImages {
  constructor(
    readonly bundled: WorkerImage,
    private readonly key: KeyObject,
    private readonly docker: RuntimeDocker,
  ) {}

  verify(signed: SignedAgentRuntime): AgentRuntimeManifest {
    return verifyRuntimeManifest(signed, this.key)
  }

  reference(slot: InstalledRuntime): WorkerImage {
    if (slot === "bundled") return this.bundled
    const revision = this.verify(slot.signed).digest
    return { image: `${slot.repository}@${revision}`, revision }
  }

  private async present(image: string): Promise<boolean> {
    try {
      await this.docker.inspectImage(image)
      return true
    } catch (error) {
      if (error instanceof DockerEngineError && error.statusCode === 404) return false
      throw error
    }
  }

  // The only mutable input is the signed index digest. Do not accept image
  // names, registry credentials or locations from the catalog or admin request.
  async download(signed: SignedAgentRuntime, signal: AbortSignal): Promise<InstalledRuntime> {
    const { digest } = this.verify(signed)
    for (const repository of repositories) {
      if (await this.present(`${repository}@${digest}`)) return { signed, repository, downloaded: false }
    }
    for (const repository of repositories) {
      signal.throwIfAborted()
      try {
        await this.docker.pullImage(repository, digest, signal)
        return { signed, repository, downloaded: true }
      } catch (error) {
        if (repository === origin || signal.aborted) throw error
      }
    }
    throw new Error("Agent Runtime image unavailable")
  }

  async restore(slot: InstalledRuntime, signal: AbortSignal): Promise<InstalledRuntime> {
    if (slot === "bundled" || await this.present(this.reference(slot).image)) return slot
    return this.download(slot.signed, signal)
  }

  async discard(slot: InstalledRuntime): Promise<void> {
    if (slot === "bundled" || !slot.downloaded) return
    const image = this.reference(slot)
    if (image.revision !== this.bundled.revision) await this.docker.removeUnusedImage(image.image)
  }
}
