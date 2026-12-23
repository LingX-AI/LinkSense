import { execFileSync } from "node:child_process"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { AGENT_RUNTIME_VERSION as version } from "@linksense/ai-adapter/versions"
import { agentRuntimeVersionSchema } from "@linksense/shared"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  AgentPackages,
  agentPackageSubpath,
  type AgentPackageDownloadProgress,
} from "../src/controller/agent-packages.js"
import { parseRunnerConfig } from "../src/config.js"
import { buildWorkerContainerSpec } from "../src/controller/docker-worker-provider.js"

const keys = generateKeyPairSync("ed25519")
const cdn = "cdn.example.org"
const cdnBase = "https://" + cdn + "/linksense/agent-packages/v" + version.version + "/"
const githubBase = "https://github.com/LingX-AI/LinkSense/releases/download/agent-packages-v" + version.version + "/"
const archiveName = "linksense-agent-codex-linux-arm64.tar.gz"
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(domain: string = cdn) {
  const root = await mkdtemp(path.join(tmpdir(), "agent-package-test-"))
  roots.push(root)
  await mkdir(path.join(root, ".agent-runtime"), { mode: 0o700 })
  await mkdir(path.join(root, "source/bin"), { recursive: true })
  await writeFile(path.join(root, "source/bin/codex"), "fixture", { mode: 0o755 })
  await writeFile(path.join(root, "source/claude"), "fixture", { mode: 0o755 })
  const archive = execFileSync("tar", ["-czf", "-", "-C", path.join(root, "source"), "."])
  const info = { sha256: createHash("sha256").update(archive).digest("hex"), bytes: archive.length }
  const platform = { codex: info, pi: info, dsh: info, claude: info }
  const manifest = { ...version, format: 1, files: { amd64: platform, arm64: platform } }
  const envelope = () => {
    const bytes = Buffer.from(JSON.stringify(manifest))
    return { manifest: bytes.toString("base64"), signature: sign(null, bytes, keys.privateKey).toString("base64") }
  }
  const request = vi.fn<(url: URL, options: RequestInit) => Promise<Response>>(async url => url.pathname.endsWith(".json")
    ? Response.json(envelope()) : new Response(new Uint8Array(archive)))
  const store = new AgentPackages(root, keys.publicKey, request, "arm64", domain)
  await store.open(version)
  const directory = path.join(root, agentPackageSubpath(version.version, "arm64"))
  const stallNextRequest = () => new Promise<void>(started => {
    request.mockImplementationOnce(async (_url, { signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
      started()
    }))
  })
  return { root, store, request, manifest, directory, envelope, archive, stallNextRequest }
}

describe("separate signed Agent downloads", () => {
  it("downloads only the selected native package, coalesces requests and reuses the private cache offline", async () => {
    const { root, store, request, directory } = await fixture()
    expect(request).not.toHaveBeenCalled()
    await Promise.all([store.ensure(version, "codex"), store.ensure(version, "codex")])
    expect(request.mock.calls.map(([url]) => url.href)).toEqual([
      cdnBase + "agent-packages.json", cdnBase + archiveName,
    ])
    expect(await readdir(directory)).toEqual(["codex"])
    expect(await readFile(path.join(directory, "codex/bin/codex"), "utf8")).toBe("fixture")
    const restarted = new AgentPackages(root, keys.publicKey, request, "arm64")
    await restarted.open(version)
    await restarted.ensure(version, "codex")
    expect(request).toHaveBeenCalledTimes(2)
    expect(await restarted.installed(version)).toEqual(["codex"])
    await expect(restarted.ensure(version, "ai-sdk")).rejects.toThrow("Unknown Agent package")
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(["invalid", "missing"])("isolates a %s receipt during discovery but rejects it on use and upgrade", async damage => {
    const { store, directory } = await fixture()
    await store.ensure(version, "codex")
    await store.ensure(version, "claude")
    const record = path.join(directory, "codex/.verified.json")
    if (damage === "missing") await rm(record)
    else await writeFile(record, "{}")
    const invalid = vi.fn()
    expect(await store.installed(version, { onInvalid: invalid })).toEqual(["claude"])
    expect(invalid).toHaveBeenCalledWith("codex")
    expect(await readdir(directory)).toEqual(["claude"])
    await expect(store.installed(version)).rejects.toThrow()
    await expect(store.ensure(version, "codex")).rejects.toThrow()
    await store.open(version)
    expect(await store.installed(version)).toEqual(["claude"])
    await store.ensure(version, "codex")
    expect(await store.installed(version)).toEqual(["codex", "claude"])
  })

  it("reports actual bytes, total size, speed and verification progress", async () => {
    const { store, archive } = await fixture()
    const progress: AgentPackageDownloadProgress[] = []
    await store.ensure(version, "codex", (value) => progress.push(value))
    expect(progress[0]).toMatchObject({
      phase: "downloading",
      downloaded_bytes: 0,
      total_bytes: archive.length,
      bytes_per_second: 0,
    })
    expect(
      progress.some(
        (value) =>
          value.phase === "downloading" &&
          value.downloaded_bytes === archive.length &&
          Number.isInteger(value.bytes_per_second) &&
          value.bytes_per_second >= 0
      )
    ).toBe(true)
    expect(progress.at(-1)).toEqual({
      phase: "verifying",
      downloaded_bytes: archive.length,
      total_bytes: archive.length,
      bytes_per_second: 0,
    })
  })

  it("ignores and replaces stale incompatible verified cache entries", async () => {
    const { root, store, request, directory, manifest } = await fixture()
    await store.ensure(version, "codex")
    const stale = {
      ...manifest,
      components: {
        ...manifest.components,
        adapters: { ...manifest.components.adapters, codex: "2.0.8" },
      },
    }
    const bytes = Buffer.from(JSON.stringify(stale))
    await writeFile(
      path.join(directory, "codex/.verified.json"),
      JSON.stringify({
        manifest: bytes.toString("base64"),
        signature: sign(null, bytes, keys.privateKey).toString("base64"),
      }),
      { mode: 0o600 },
    )
    const restarted = new AgentPackages(root, keys.publicKey, request, "arm64", cdn)
    await restarted.open(version)
    expect(await readdir(directory)).toEqual([])
    const parent = path.dirname(directory)
    const rejected = (await readdir(parent)).find(name => name.startsWith(".rejected-"))
    if (!rejected) throw new Error("Missing rejected cache")
    expect(await readFile(path.join(parent, rejected, "bin/codex"), "utf8")).toBe("fixture")
    expect(await restarted.installed(version)).toEqual([])
    await restarted.ensure(version, "codex")
    expect(request).toHaveBeenCalledTimes(4)
    expect(await restarted.installed(version)).toEqual(["codex"])
    await writeFile(path.join(directory, "codex/.verified.json"), "{", { mode: 0o600 })
    await expect(restarted.installed(version)).rejects.toThrow()
    expect(await readdir(directory)).toEqual([])
    await restarted.open(version)
    expect(await restarted.installed(version)).toEqual([])
  })

  it.each(["missing receipt", "invalid signature", "linked receipt", "missing entry"])(
    "isolates a cached Agent with %s before mounting without affecting offline Agents", async failure => {
      const { root, store, request, directory, envelope } = await fixture()
      await store.ensure(version, "codex")
      await store.ensure(version, "claude")
      const receipt = path.join(directory, "codex/.verified.json")
      if (failure === "missing receipt") await rm(receipt)
      if (failure === "invalid signature") {
        await writeFile(receipt, JSON.stringify({ ...envelope(), signature: Buffer.alloc(64).toString("base64") }))
      }
      if (failure === "linked receipt") {
        await rm(receipt)
        await symlink(path.join(directory, "claude/.verified.json"), receipt)
      }
      if (failure === "missing entry") await rm(path.join(directory, "codex/bin/codex"))
      request.mockClear().mockRejectedValue(new Error("offline"))
      const restarted = new AgentPackages(root, keys.publicKey, request, "arm64")
      await restarted.open(version)
      expect(await readdir(directory)).toEqual(["claude"])
      expect(await restarted.installed(version)).toEqual(["claude"])
      await restarted.ensure(version, "claude")
      expect(request).not.toHaveBeenCalled()
      await expect(restarted.ensure(version, "codex")).rejects.toThrow("offline")
      expect(await readdir(directory)).toEqual(["claude"])
    },
  )

  it("installs the signed Claude executable independently of Codex and Pi", async () => {
    const { store, request, directory } = await fixture()
    await store.ensure(version, "claude")
    expect(request.mock.calls.map(([url]) => url.href)).toEqual([
      cdnBase + "agent-packages.json", cdnBase + "linksense-agent-claude-linux-arm64.tar.gz",
    ])
    expect(await store.installed(version)).toEqual(["claude"])
    expect(await readFile(path.join(directory, "claude/claude"), "utf8")).toBe("fixture")
  })

  it("loads a three-Agent signed release and rejects Claude before any download", async () => {
    const { store, request, manifest } = await fixture()
    const previous = agentRuntimeVersionSchema.parse(JSON.parse(JSON.stringify(
      { ...version, version: "0.3.0" }, (key, value) => key === "claude" ? undefined : value,
    )))
    const { codex, pi, dsh } = manifest.files.arm64
    const platform = { codex, pi, dsh }
    const bytes = Buffer.from(JSON.stringify({ ...previous, format: 1, files: { amd64: platform, arm64: platform } }))
    request.mockResolvedValueOnce(Response.json({
      manifest: bytes.toString("base64"), signature: sign(null, bytes, keys.privateKey).toString("base64"),
    }))
    await store.open(previous)
    await expect(store.ensure(previous, "claude")).rejects.toThrow("Unknown Agent package")
    expect(request).not.toHaveBeenCalled()
    await store.ensure(previous, "codex")
    expect(await store.installed(previous)).toEqual(["codex"])
  })

  it("rejects a signed release missing the declared Claude binary", async () => {
    const { store, manifest } = await fixture()
    Reflect.deleteProperty(manifest.files.arm64, "claude")
    await expect(store.ensure(version, "codex")).rejects.toThrow()
    expect(await store.installed(version)).toEqual([])
  })

  it("uses GitHub directly when the Controller was built without a CDN domain", async () => {
    const { store, request } = await fixture("")
    await store.ensure(version, "codex")
    expect(request.mock.calls.map(([url]) => url.href)).toEqual([
      githubBase + "agent-packages.json", githubBase + archiveName,
    ])
  })

  it.each(["offline", "missing", "redirect", "bad signature", "bad JSON", "oversized"])(
    "falls back to a verified GitHub release when the CDN manifest is %s", async failure => {
      const { store, request, envelope } = await fixture()
      const target = "https://release-assets.githubusercontent.com/path/package"
      if (failure === "offline") request.mockRejectedValueOnce(new TypeError("unreachable"))
      if (failure === "missing") request.mockResolvedValueOnce(new Response(null, { status: 404 }))
      if (failure === "redirect") request.mockResolvedValueOnce(Response.redirect(target))
      if (failure === "bad signature") request.mockResolvedValueOnce(Response.json({
        ...envelope(), signature: Buffer.alloc(64).toString("base64"),
      }))
      if (failure === "bad JSON") request.mockResolvedValueOnce(new Response("not JSON"))
      if (failure === "oversized") request.mockResolvedValueOnce(new Response("x".repeat(64_001)))
      request.mockResolvedValueOnce(Response.redirect(target))
      request.mockResolvedValueOnce(Response.json(envelope()))
      await store.ensure(version, "codex")
      expect(request.mock.calls.map(([url]) => url.href)).toEqual([
        cdnBase + "agent-packages.json", githubBase + "agent-packages.json", target, githubBase + archiveName,
      ])
      expect(request.mock.calls[2]?.[1].redirect).toBe("error")
      expect(await store.installed(version)).toEqual(["codex"])
    },
  )

  it.each(["wrong digest", "truncated", "oversized", "unavailable"])(
    "discards the %s CDN archive and starts a fresh signed GitHub download", async failure => {
      const { store, request, archive, envelope, directory } = await fixture()
      request.mockResolvedValueOnce(Response.json(envelope()))
      if (failure === "wrong digest") request.mockResolvedValueOnce(new Response(new Uint8Array(archive.length)))
      if (failure === "truncated") request.mockResolvedValueOnce(new Response("short"))
      if (failure === "oversized") request.mockResolvedValueOnce(new Response(new Uint8Array(archive.length + 1)))
      if (failure === "unavailable") request.mockResolvedValueOnce(new Response(null, { status: 503 }))
      await Promise.all([store.ensure(version, "codex"), store.ensure(version, "codex")])
      expect(request.mock.calls.map(([url]) => url.href)).toEqual([
        cdnBase + "agent-packages.json", cdnBase + archiveName,
        githubBase + "agent-packages.json", githubBase + archiveName,
      ])
      expect(await readFile(path.join(directory, "codex/bin/codex"), "utf8")).toBe("fixture")
      expect(await readdir(path.dirname(directory))).toEqual([path.basename(directory)])
    },
  )

  it("aborts a stalled CDN request while GitHub still has time to finish", async () => {
    const { store, request, stallNextRequest } = await fixture()
    const started = stallNextRequest()
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const task = store.ensure(version, "codex")
      await started
      await vi.advanceTimersByTimeAsync(20_000)
      await task
      expect(request.mock.calls.map(([url]) => url.hostname)).toEqual([cdn, "github.com", "github.com"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not retry during shutdown", async () => {
    const { store, request, directory, stallNextRequest } = await fixture()
    const started = stallNextRequest()
    const task = store.ensure(version, "codex")
    await started
    await Promise.all([store.close(), expect(task).rejects.toThrow()])
    expect(request).toHaveBeenCalledTimes(1)
    expect(await readdir(directory)).toEqual([])
  })

  it("does not start another download if local cache creation fails", async () => {
    const { store, request, directory, envelope } = await fixture()
    const parent = path.dirname(directory)
    request.mockImplementationOnce(async () => {
      const temp = (await readdir(parent)).find(name => name.startsWith(".download-"))
      if (!temp) throw new Error("Missing staging directory")
      await mkdir(path.join(parent, temp, "archive.tar.gz"))
      return Response.json(envelope())
    })
    await expect(store.ensure(version, "codex")).rejects.toThrow("Cannot write Agent package to cache")
    expect(request).toHaveBeenCalledTimes(1)
    expect(await readdir(parent)).toEqual([path.basename(directory)])
  })

  it("accepts only a DNS hostname for the optional CDN setting at startup", () => {
    const config = (domain: string) => parseRunnerConfig({
      LINKSENSE_USER_DATA_ROOT: "/srv/users",
      LINKSENSE_RUNNER_SHARED_SECRET: "a".repeat(48),
      LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:1",
      LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN: domain,
    })
    expect(config(cdn).LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN).toBe(cdn)
    expect(config("").LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN).toBe("")
    for (const value of ["https://cdn.example.org", "localhost", "127.0.0.1", "cdn.example.org:443", "a@cdn.example.org", "cdn.example.org/path"]) {
      expect(() => config(value)).toThrow()
    }
  })

  it.each(["unknown", "../other", "codex/..", "constructor"])("rejects an unrecognized package name %s before cache or network access", async name => {
    const { store, request, directory } = await fixture()
    // The release verifier also calls the compiled store directly from JavaScript.
    await expect(Reflect.apply(store.ensure, store, [version, name])).rejects.toThrow("Unknown Agent package")
    expect(request).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
  })

  it.each(["signature", "version", "digest", "truncated", "redirect", "entry"])("fails closed on invalid %s with no partial activation", async failure => {
    const { store, request, directory, manifest, envelope } = await fixture()
    if (failure === "signature") request.mockImplementation(async () =>
      Response.json({ ...envelope(), signature: Buffer.alloc(64).toString("base64") }))
    if (failure === "version") manifest.version = "9.9.9"
    if (failure === "digest") manifest.files.arm64.codex.sha256 = "0".repeat(64)
    if (failure === "truncated") manifest.files.arm64.codex.bytes++
    if (failure === "redirect") request.mockImplementation(async () => Response.redirect("https://elsewhere.invalid/untrusted"))
    await expect(store.ensure(version, failure === "entry" ? "dsh" : "codex")).rejects.toThrow()
    expect(await readdir(directory)).toEqual([])
    expect(request).toHaveBeenCalledTimes(["digest", "truncated"].includes(failure) ? 4 : 2)
    expect(await readdir(path.dirname(directory))).toEqual([path.basename(directory)])
  })

  it("mounts only the selected runtime version, read-only and separate from user data", () => {
    const config = parseRunnerConfig({
      LINKSENSE_USER_DATA_ROOT: "/srv/users",
      LINKSENSE_USER_DATA_VOLUME: "test-users",
      LINKSENSE_RUNNER_SHARED_SECRET: "a".repeat(48),
      LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:1",
      LINKSENSE_AGENT_PACKAGES: "true",
    })
    const worker = buildWorkerContainerSpec(config, "01900000-0000-4000-8000-000000000201", "test")
    expect(worker.HostConfig.Mounts).toContainEqual({
      Type: "volume", Source: "test-users", Target: "/opt/linksense/agents",
      ReadOnly: true, VolumeOptions: { NoCopy: true, Subpath: agentPackageSubpath(version.version) },
    })
    expect(worker.Env).toContain("CODEX_BIN=/opt/linksense/agents/codex/bin/codex")
    expect(() => agentPackageSubpath("../other")).toThrow()
    expect(agentPackageSubpath(version.version, "x64")).not.toBe(agentPackageSubpath(version.version, "arm64"))
  })
})
