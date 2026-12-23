import { execFile } from "node:child_process"
import { createHash, randomUUID, verify, type KeyObject } from "node:crypto"
import { constants } from "node:fs"
import { access, chmod, lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual, promisify } from "node:util"
import {
  agentRuntimeSemverSchema, agentRuntimeVersionSchema, signedAgentRuntimeSchema,
  type AgentRuntimeVersion, type AiHarnessKind,
} from "@linksense/shared"
import { PACKAGED_AGENT_KINDS } from "@linksense/ai-adapter/versions"
import { z } from "zod"
import { IdentityOwnedFileBoundaryError, readPrivateRegularFile } from "../workspace/filesystem.js"
import { IncompatibleRuntime, InvalidRuntimeSignature } from "./agent-runtime-images.js"
import { isNodeError, safeChildPath } from "./worker-provider-utils.js"

const releaseRoot = "https://github.com/LingX-AI/LinkSense/releases/download/agent-packages-v"
const cdnPrefix = "/linksense/agent-packages/v"
const asset = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  bytes: z.number().int().positive().max(512 * 1024 * 1024),
})
const platform = z.strictObject({ codex: asset, pi: asset, dsh: asset, claude: asset.optional() })
const packageManifest = agentRuntimeVersionSchema.extend({
  format: z.literal(1),
  files: z.strictObject({ amd64: platform, arm64: platform }),
}).refine(({ files, components }) => [files.amd64, files.arm64].every(
  assets => (assets.claude === undefined) === (components.runtimes.claude === undefined),
))
const entries = {
  codex: "bin/codex",
  pi: "node_modules/@ai-sdk/harness-pi/dist/index.js",
  dsh: "node_modules/.bin/dsh",
  claude: "claude",
} satisfies Record<(typeof PACKAGED_AGENT_KINDS)[number], string>
export type PackagedAiHarness = (typeof PACKAGED_AGENT_KINDS)[number]
// Older signed releases have no Claude binary. Retain their exact component
// lists for startup, rollback and package verification.
export function runtimeHarnesses(runtime: AgentRuntimeVersion): PackagedAiHarness[] {
  return PACKAGED_AGENT_KINDS.filter(
    (kind): kind is PackagedAiHarness =>
      runtime.components.runtimes[kind] !== undefined,
  )
}

const extract = promisify(execFile)
type Request = (url: URL, options: RequestInit) => Promise<Response>
export type AgentPackageDownloadProgress = {
  phase: "downloading" | "verifying"
  downloaded_bytes: number
  total_bytes: number
  bytes_per_second: number
}

class PackageCacheError extends Error {}

function cacheFailure(cause: unknown): never {
  throw new PackageCacheError("Cannot write Agent package to cache", { cause })
}

function packageArchitecture(arch: string): "amd64" | "arm64" {
  if (arch === "x64") return "amd64"
  if (arch === "arm64") return "arm64"
  throw new Error("Unsupported Agent package platform")
}

export function agentPackageSubpath(version: string, arch: string = process.arch): string {
  return ".agent-runtime/packages/" + agentRuntimeSemverSchema.parse(version) + "-" + packageArchitecture(arch)
}

async function ownedDirectory(directory: string, mode: number): Promise<void> {
  await mkdir(directory, { mode }).catch((error: unknown) => {
    if (!isNodeError(error, "EEXIST")) throw error
  })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== mode) {
    throw new Error("Invalid Agent package directory")
  }
}

async function readAsset(
  request: Request,
  url: URL,
  limit: number,
  signal: AbortSignal,
  consume: (bytes: Buffer) => Promise<void>,
  onProgress?: (bytes: number) => void,
): Promise<void> {
  const github = url.href.startsWith(releaseRoot)
  let response = await request(url, { signal, redirect: github ? "manual" : "error" })
  if (github && response.status === 302) {
    await response.body?.cancel()
    const target = new URL(response.headers.get("location") ?? "")
    if (target.protocol !== "https:" || target.port || target.username || target.password ||
        !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(target.hostname)) {
      throw new Error("Unexpected Agent release redirect")
    }
    response = await request(target, { signal, redirect: "error" })
  }
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel()
    throw new Error("Agent release asset unavailable")
  }
  const reader = response.body.getReader()
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return
      size += chunk.value.byteLength
      if (size > limit) throw new Error("Agent package size exceeded")
      await consume(Buffer.from(chunk.value))
      onProgress?.(size)
    }
  } finally {
    await reader.cancel()
  }
}

async function assertEntry(directory: string, kind: PackagedAiHarness): Promise<void> {
  const entry = await realpath(path.join(directory, entries[kind]))
  if (!entry.startsWith(await realpath(directory) + path.sep) || !(await lstat(entry)).isFile()) {
    throw new IncompatibleRuntime("Agent package entry is invalid")
  }
  await access(entry, kind === "pi" ? constants.R_OK : constants.X_OK)
}

// Only the Controller writes the private cache. Workers mount one version
// read-only, so an atomic rename also exposes a newly selected Agent to a
// running Worker without restarting other turns or sharing staging files.
export class AgentPackages {
  private readonly pending = new Map<string, Promise<void>>()
  // Removing a damaged package from the mount must not make it look uninstalled
  // to a subsequent ensure or runtime upgrade in the same Controller session.
  private readonly rejected = new Set<string>()
  private readonly shutdown = new AbortController()

  constructor(
    private readonly root: string,
    private readonly key: KeyObject,
    private readonly request: Request = fetch,
    private readonly arch: string = process.arch,
    private readonly cdnDomain = "",
  ) {}

  async open(runtime: AgentRuntimeVersion): Promise<void> {
    const directory = path.join(this.root, agentPackageSubpath(runtime.version, this.arch))
    await ownedDirectory(path.join(this.root, ".agent-runtime"), 0o700)
    await ownedDirectory(path.dirname(directory), 0o700)
    await ownedDirectory(directory, 0o755)
    // A resumed Worker sees every directory in this mount, even before the first probe.
    await Promise.all(PACKAGED_AGENT_KINDS.map(kind => this.present(runtime, kind, true)))
  }

  private verifyManifest(runtime: AgentRuntimeVersion, text: string) {
    const signed = signedAgentRuntimeSchema.parse(JSON.parse(text))
    const bytes = Buffer.from(signed.manifest, "base64")
    if (!verify(null, bytes, this.key, Buffer.from(signed.signature, "base64"))) {
      throw new InvalidRuntimeSignature("Invalid Agent package signature")
    }
    const manifest = packageManifest.parse(JSON.parse(bytes.toString("utf8")))
    if (runtime.version !== manifest.version || !isDeepStrictEqual(runtime.components, manifest.components)) {
      throw new IncompatibleRuntime("Incompatible Agent package version")
    }
    return manifest.files[packageArchitecture(this.arch)]
  }

  private async present(runtime: AgentRuntimeVersion, kind: PackagedAiHarness, opening = false): Promise<boolean> {
    const root = path.join(this.root, agentPackageSubpath(runtime.version, this.arch))
    const directory = safeChildPath(root, kind)
    if (opening) this.rejected.delete(directory)
    if (this.rejected.has(directory)) throw new InvalidRuntimeSignature("Rejected Agent package")
    const entry = await lstat(directory).catch((error: unknown) => {
      if (isNodeError(error, "ENOENT")) return null
      throw error
    })
    if (!entry) return false
    try {
      if (!entry.isDirectory()) throw new InvalidRuntimeSignature("Invalid Agent package directory")
      const record = await readPrivateRegularFile(path.join(directory, ".verified.json"), 64_000)
      if (!record) throw new InvalidRuntimeSignature("Missing Agent package receipt")
      if (!this.verifyManifest(runtime, record)[kind]) throw new IncompatibleRuntime("Missing Agent package")
      await assertEntry(directory, kind)
      return true
    } catch (error) {
      if (!(error instanceof IncompatibleRuntime || error instanceof InvalidRuntimeSignature ||
          error instanceof SyntaxError || error instanceof z.ZodError || error instanceof IdentityOwnedFileBoundaryError ||
          isNodeError(error, "ENOENT") || isNodeError(error, "ELOOP") || isNodeError(error, "ENOTDIR") ||
          isNodeError(error, "EACCES"))) throw error
      // Keep rejected files outside the Worker mount. A failed move must block the probe.
      const rejected = [".rejected", path.basename(root), kind, randomUUID()].join("-")
      await rename(directory, path.join(path.dirname(root), rejected))
      if (opening) return false
      this.rejected.add(directory)
      if (error instanceof IncompatibleRuntime || error instanceof InvalidRuntimeSignature) throw error
      throw new InvalidRuntimeSignature("Invalid Agent package", { cause: error })
    }
  }

  async installed(runtime: AgentRuntimeVersion, options?: {
    only?: AiHarnessKind
    onInvalid: (kind: PackagedAiHarness) => void
  }): Promise<AiHarnessKind[]> {
    const results = await Promise.all(runtimeHarnesses(runtime).map(async kind => {
      if (options?.only && options.only !== kind) return
      try {
        return await this.present(runtime, kind) ? kind : undefined
      } catch (error) {
        // Discovery may omit a broken package. Cutover must account for every installed Agent.
        if (!options || !(error instanceof InvalidRuntimeSignature || error instanceof IncompatibleRuntime)) throw error
        options.onInvalid(kind)
        return
      }
    }))
    return results.filter(kind => kind !== undefined)
  }

  ensure(
    runtime: AgentRuntimeVersion,
    requested: AiHarnessKind,
    onProgress?: (progress: AgentPackageDownloadProgress) => void,
  ): Promise<void> {
    // Resolve to a known directory name even for callers outside the HTTP schema.
    const kind = runtimeHarnesses(runtime).find(name => name === requested)
    if (!kind) return Promise.reject(new Error("Unknown Agent package"))
    const id = runtime.version + "/" + kind
    const active = this.pending.get(id)
    if (active) return active
    const task = this.install(runtime, kind, onProgress).finally(() => { this.pending.delete(id) })
    this.pending.set(id, task)
    return task
  }

  async close(): Promise<void> {
    this.shutdown.abort()
    await Promise.allSettled(this.pending.values())
  }

  private async download(
    runtime: AgentRuntimeVersion, kind: PackagedAiHarness, archive: string, base: URL, signal: AbortSignal,
    idleTimer?: NodeJS.Timeout,
    onProgress?: (progress: AgentPackageDownloadProgress) => void,
  ): Promise<string> {
    const chunks: Buffer[] = []
    await readAsset(this.request, new URL("agent-packages.json", base), 64_000, signal, async chunk => {
      chunks.push(chunk)
    })
    const text = Buffer.concat(chunks).toString("utf8")
    const expected = this.verifyManifest(runtime, text)[kind]
    if (!expected) throw new IncompatibleRuntime("Missing Agent package")
    const digest = createHash("sha256")
    const output = await open(archive, "wx", 0o600).catch(cacheFailure)
    const startedAt = Date.now()
    const report = (downloadedBytes: number) => {
      const elapsed = Math.max((Date.now() - startedAt) / 1000, 0.001)
      onProgress?.({
        phase: "downloading",
        downloaded_bytes: downloadedBytes,
        total_bytes: expected.bytes,
        bytes_per_second: Math.round(downloadedBytes / elapsed),
      })
    }
    report(0)
    try {
      const url = new URL("linksense-agent-" + kind + "-linux-" + packageArchitecture(this.arch) + ".tar.gz", base)
      idleTimer?.refresh()
      await readAsset(this.request, url, expected.bytes, signal, async chunk => {
        idleTimer?.refresh()
        digest.update(chunk)
        await output.writeFile(chunk).catch(cacheFailure)
      }, report)
      if ((await output.stat().catch(cacheFailure)).size !== expected.bytes || digest.digest("hex") !== expected.sha256) {
        throw new InvalidRuntimeSignature("Agent package integrity check failed")
      }
      onProgress?.({
        phase: "verifying",
        downloaded_bytes: expected.bytes,
        total_bytes: expected.bytes,
        bytes_per_second: 0,
      })
      return text
    } finally {
      await output.close().catch(cacheFailure)
    }
  }

  private async downloadVerified(
    runtime: AgentRuntimeVersion, kind: PackagedAiHarness, archive: string, signal: AbortSignal,
    onProgress?: (progress: AgentPackageDownloadProgress) => void,
  ): Promise<string> {
    if (this.cdnDomain) {
      const base = new URL("https://" + this.cdnDomain + cdnPrefix + runtime.version + "/")
      // Reserve half the overall budget for GitHub even if a CDN connection trickles bytes.
      const idle = new AbortController()
      const timer = setTimeout(() => idle.abort(), 20_000).unref()
      const attempt = AbortSignal.any([signal, idle.signal, AbortSignal.timeout(5 * 60_000)])
      try {
        return await this.download(runtime, kind, archive, base, attempt, timer, onProgress)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof PackageCacheError) throw error
        // Restart with GitHub's own signed manifest and no partial archive.
        await rm(archive, { force: true })
      } finally {
        clearTimeout(timer)
      }
    }
    signal.throwIfAborted()
    return this.download(runtime, kind, archive, new URL(releaseRoot + runtime.version + "/"), signal, undefined, onProgress)
  }

  private async install(
    runtime: AgentRuntimeVersion,
    kind: PackagedAiHarness,
    onProgress?: (progress: AgentPackageDownloadProgress) => void,
  ): Promise<void> {
    this.shutdown.signal.throwIfAborted()
    const root = path.join(this.root, agentPackageSubpath(runtime.version, this.arch))
    if (await this.present(runtime, kind)) return
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(10 * 60_000)])
    const temp = await mkdtemp(path.join(path.dirname(root), ".download-"))
    try {
      const archive = path.join(temp, "archive.tar.gz")
      const text = await this.downloadVerified(runtime, kind, archive, signal, onProgress)
      // Only unpack bytes authenticated by the release key, never user-supplied URLs or tar options.
      const unpacked = path.join(temp, "package")
      await mkdir(unpacked, { mode: 0o755 })
      await extract("/usr/bin/tar", ["--no-same-owner", "--no-same-permissions", "-xzf", archive, "-C", unpacked],
        { signal, timeout: 120_000, maxBuffer: 16_384, env: { PATH: "/usr/bin:/bin" } })
      await assertEntry(unpacked, kind)
      await writeFile(path.join(unpacked, ".verified.json"), text, { flag: "wx", mode: 0o600 })
      await chmod(unpacked, 0o755)
      signal.throwIfAborted()
      await rename(unpacked, safeChildPath(root, kind))
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  }
}
