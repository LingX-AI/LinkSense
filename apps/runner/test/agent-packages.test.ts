import { execFileSync } from "node:child_process"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { AGENT_RUNTIME_VERSION as version } from "@linksense/ai-adapter/versions"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AgentPackages, agentPackageSubpath } from "../src/controller/agent-packages.js"
import { parseRunnerConfig } from "../src/config.js"
import { buildWorkerContainerSpec } from "../src/controller/docker-worker-provider.js"

const keys = generateKeyPairSync("ed25519")
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "agent-package-test-"))
  roots.push(root)
  await mkdir(path.join(root, ".agent-runtime"), { mode: 0o700 })
  await mkdir(path.join(root, "source/bin"), { recursive: true })
  await writeFile(path.join(root, "source/bin/codex"), "fixture", { mode: 0o755 })
  const archive = execFileSync("tar", ["-czf", "-", "-C", path.join(root, "source"), "."])
  const info = { sha256: createHash("sha256").update(archive).digest("hex"), bytes: archive.length }
  const platform = { codex: info, pi: info, dsh: info }
  const manifest = { ...version, format: 1, files: { amd64: platform, arm64: platform } }
  const envelope = () => {
    const bytes = Buffer.from(JSON.stringify(manifest))
    return { manifest: bytes.toString("base64"), signature: sign(null, bytes, keys.privateKey).toString("base64") }
  }
  const request = vi.fn(async (url: URL) => url.pathname.endsWith(".json")
    ? Response.json(envelope()) : new Response(new Uint8Array(archive)))
  const store = new AgentPackages(root, keys.publicKey, request, "arm64")
  await store.open(version)
  const directory = path.join(root, agentPackageSubpath(version.version, "arm64"))
  return { root, store, request, manifest, directory, envelope }
}

describe("separate signed Agent downloads", () => {
  it("downloads only the selected native package, coalesces requests and reuses the private cache offline", async () => {
    const { root, store, request, directory } = await fixture()
    expect(request).not.toHaveBeenCalled()
    await Promise.all([store.ensure(version, "codex"), store.ensure(version, "codex")])
    const base = "https://github.com/LingX-AI/LinkSense/releases/download/agent-packages-v" + version.version + "/"
    expect(request.mock.calls.map(([url]) => url.href)).toEqual([
      base + "agent-packages.json", base + "linksense-agent-codex-linux-arm64.tar.gz",
    ])
    expect(await readdir(directory)).toEqual(["codex"])
    expect(await readFile(path.join(directory, "codex/bin/codex"), "utf8")).toBe("fixture")
    const restarted = new AgentPackages(root, keys.publicKey, request, "arm64")
    await restarted.open(version)
    await restarted.ensure(version, "codex")
    expect(request).toHaveBeenCalledTimes(2)
    expect(await restarted.installed(version)).toEqual(["codex"])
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
    if (failure === "signature") request.mockResolvedValueOnce(Response.json({ ...envelope(), signature: Buffer.alloc(64).toString("base64") }))
    if (failure === "version") manifest.version = "9.9.9"
    if (failure === "digest") manifest.files.arm64.codex.sha256 = "0".repeat(64)
    if (failure === "truncated") manifest.files.arm64.codex.bytes++
    if (failure === "redirect") request.mockResolvedValueOnce(Response.redirect("https://elsewhere.invalid/untrusted"))
    await expect(store.ensure(version, failure === "entry" ? "dsh" : "codex")).rejects.toThrow()
    expect(await readdir(directory)).toEqual([])
    if (["signature", "version", "redirect"].includes(failure)) expect(request).toHaveBeenCalledTimes(1)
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
