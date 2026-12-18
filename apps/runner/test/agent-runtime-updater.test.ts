import { generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { AGENT_RUNTIME_VERSION } from "@linksense/ai-adapter/versions"
import {
  AGENT_RUNTIME_COMPATIBILITY,
  agentRuntimeStatusSchema,
  type AgentRuntimeCatalog,
  type AgentRuntimeManifest,
} from "@linksense/shared"
import { afterEach, describe, expect, it, vi } from "vitest"

import { RuntimeImages, runtimePublicKey } from "../src/controller/agent-runtime-images.js"
import { AgentRuntimeUpdater, createAgentRuntimeUpdater } from "../src/controller/agent-runtime-updater.js"
import { parseRunnerConfig } from "../src/config.js"
import { DockerEngineError } from "../src/docker/engine-client.js"

const keys = generateKeyPairSync("ed25519")
const bundled = { image: "bundled", revision: "sha256:" + "0".repeat(64) }
const first = "sha256:" + "1".repeat(64)
const second = "sha256:" + "2".repeat(64)
const release: AgentRuntimeManifest = {
  ...AGENT_RUNTIME_VERSION,
  format: 1,
  version: "1.1.0",
  compatibility: AGENT_RUNTIME_COMPATIBILITY,
  digest: first,
  platforms: ["linux/amd64", "linux/arm64"],
  notes: "Improved Agent tools",
  published_at: "2026-12-13T00:00:00Z",
}

function catalog(manifest: AgentRuntimeManifest = release) {
  const bytes = Buffer.from(JSON.stringify(manifest))
  return {
    version: manifest.version,
    signed: {
      manifest: bytes.toString("base64"),
      signature: sign(null, bytes, keys.privateKey).toString("base64"),
    },
  }
}

const instances: AgentRuntimeUpdater[] = []
const directories: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all(instances.splice(0).map((updater) => updater.close()))
  await Promise.all(directories.splice(0).map((root) => rm(root, { force: true, recursive: true })))
})

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-runtime-test-"))
  directories.push(root)
  const read = vi.fn<() => Promise<AgentRuntimeCatalog>>().mockResolvedValue(catalog())
  const local = new Set<string>()
  const docker = {
    inspectImage: vi.fn(async (image: string) => {
      if (!local.has(image)) throw new DockerEngineError("missing", 404)
    }),
    pullImage: vi.fn(async (repo: string, digest: string) => { local.add(repo + "@" + digest) }),
    removeUnusedImage: vi.fn(async (image: string) => { local.delete(image) }),
  }
  const workers = {
    configureRuntimeImages: vi.fn(),
    verifyRuntimeImage: vi.fn().mockResolvedValue(undefined),
    drainRuntimeWorkers: vi.fn().mockResolvedValue(0),
  }
  const publicKey = runtimePublicKey(keys.publicKey.export({ format: "der", type: "spki" }).toString("base64"))
  const open = async (base = bundled) => {
    const updater = new AgentRuntimeUpdater(root, new RuntimeImages(base, publicKey, docker), workers, read, { warn: vi.fn() })
    await updater.restore()
    instances.push(updater)
    return updater
  }
  const updater = await open()
  return { updater, open, root, workers, docker, read, local }
}

async function check(updater: AgentRuntimeUpdater) {
  expect(await updater.execute({ action: "check" })).toMatchObject({ phase: "checking" })
  await vi.waitFor(() => expect(updater.status().phase).not.toBe("checking"))
}

async function stop(updater: AgentRuntimeUpdater) {
  await updater.close()
  instances.splice(instances.indexOf(updater), 1)
}

describe("independent Agent Runtime updates", () => {
  it("discovers signed releases only through the authenticated API for a digest-pinned Docker installation", async () => {
    const { root, workers, updater } = await fixture()
    await stop(updater)
    const config = parseRunnerConfig({
      LINKSENSE_RUNNER_MODE: "controller",
      LINKSENSE_USER_DATA_ROOT: root,
      LINKSENSE_WORKER_IMAGE: "ghcr.io/lingx-ai/linksense-worker@" + bundled.revision,
      LINKSENSE_WORKER_IMAGE_REVISION: bundled.revision,
      LINKSENSE_API_INTERNAL_URL: "http://api.test:4000",
      LINKSENSE_RUNNER_SHARED_SECRET: "a".repeat(40),
      LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: keys.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    })
    const logger = { warn: vi.fn() }
    expect(createAgentRuntimeUpdater({ ...config, LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY: "" }, workers, logger)).toBeUndefined()
    expect(createAgentRuntimeUpdater({ ...config, LINKSENSE_WORKER_PROVIDER: "local-process" }, workers, logger)).toBeUndefined()
    expect(createAgentRuntimeUpdater({ ...config, LINKSENSE_WORKER_IMAGE: "worker:mutable" }, workers, logger)).toBeUndefined()
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ success: true, data: catalog() }))
    vi.stubGlobal("fetch", request)
    const controller = createAgentRuntimeUpdater(config, workers, logger)
    if (!controller) throw new Error("Missing Agent Runtime controller")
    await controller.restore()
    instances.push(controller)
    expect(controller.status().current).toEqual(AGENT_RUNTIME_VERSION)
    expect(request).not.toHaveBeenCalled()
    await check(controller)
    expect(controller.status().latest?.version).toBe(release.version)
    expect(String(request.mock.calls[0]?.[0])).toBe("http://api.test:4000/internal/runner/agent-runtime?refresh=true")
    expect(request.mock.calls[0]?.[1]?.redirect).toBe("error")
    expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer " + config.LINKSENSE_RUNNER_SHARED_SECRET)
    await stop(controller)
  })

  it("keeps existing Docker images and drops only superseded downloads outside the rollback pair", async () => {
    const { updater, docker, read, local } = await fixture()
    const cached = "ghcr.io/lingx-ai/linksense-worker@" + first
    local.add(cached)
    for (const minor of [1, 2, 3, 4]) {
      const version = `1.${minor}.0`
      const digest = "sha256:" + String(minor).repeat(64)
      read.mockResolvedValue(catalog({ ...release, version, digest }))
      await check(updater)
      await updater.execute({ action: "install", version })
      await vi.waitFor(() => expect(updater.status()).toMatchObject({ phase: "idle", current: { version } }))
    }
    expect(docker.pullImage).toHaveBeenCalledTimes(3)
    expect(docker.removeUnusedImage).toHaveBeenCalledTimes(1)
    expect(docker.removeUnusedImage).toHaveBeenCalledWith(expect.stringContaining(second))
    expect(local.has(cached)).toBe(true)
    expect(updater.status().previous?.version).toBe("1.3.0")
  })

  it("keeps the old release installed until a successful probe and retries uncertain drain state", async () => {
    const { updater, workers, docker } = await fixture()
    docker.pullImage.mockRejectedValueOnce(new Error("mirror unavailable"))
    workers.drainRuntimeWorkers.mockRejectedValueOnce(new Error("unknown"))
    await check(updater)
    await updater.execute({ action: "install", version: release.version })
    await vi.waitFor(() => expect(updater.status()).toMatchObject({ phase: "draining", error: "drain_failed" }))
    expect(workers.verifyRuntimeImage).toHaveBeenCalledWith({
      image: "ghcr.io/lingx-ai/linksense-worker@" + first, revision: first,
    }, expect.objectContaining({ version: release.version }))
    expect(updater.status().history).toHaveLength(0)
    updater.start()
    await vi.waitFor(() => expect(updater.status()).toMatchObject({ phase: "idle", error: null }))
    expect(workers.verifyRuntimeImage).toHaveBeenCalledTimes(1)
  })

  it("reverts to a replacement product's own bundle while keeping administrator preferences", async () => {
    const { updater, workers, open } = await fixture()
    await updater.execute({ action: "preferences", auto_check: false, auto_install: false })
    await check(updater)
    await updater.execute({ action: "install", version: release.version })
    await vi.waitFor(() => expect(updater.status().phase).toBe("idle"))
    await stop(updater)
    workers.configureRuntimeImages.mockClear()
    const migrated = await open({ image: "new-bundle", revision: second })
    expect(migrated.status()).toMatchObject({
      current: AGENT_RUNTIME_VERSION, previous: null, latest: null, auto_check: false,
    })
    expect(workers.configureRuntimeImages).not.toHaveBeenCalled()
  })

  it("persists a verified cutover across controller replacement, drains and permits rollback", async () => {
    const { updater, workers, open, docker } = await fixture()
    expect(updater.status()).toMatchObject({ auto_check: true, auto_install: false, current: AGENT_RUNTIME_VERSION })
    await check(updater)
    const status = agentRuntimeStatusSchema.parse(updater.status())
    expect(status.latest).toMatchObject({ version: release.version, notes: release.notes })
    expect(JSON.stringify(status)).not.toContain(first)
    expect(docker.pullImage).not.toHaveBeenCalled()
    expect(await updater.execute({ action: "install", version: "9.0.0" })).toBeNull()
    workers.drainRuntimeWorkers.mockResolvedValue(2)
    const installing = updater.execute({ action: "install", version: release.version })
    expect(await updater.execute({ action: "install", version: release.version })).toBeNull()
    await installing
    await vi.waitFor(() => expect(updater.status()).toMatchObject({
      current: { version: release.version }, previous: AGENT_RUNTIME_VERSION, phase: "draining", remaining_workers: 2,
    }))
    expect(workers.verifyRuntimeImage).toHaveBeenCalledBefore(workers.configureRuntimeImages)
    expect(await updater.execute({ action: "rollback", version: AGENT_RUNTIME_VERSION.version })).toBeNull()
    await stop(updater)
    workers.drainRuntimeWorkers.mockResolvedValue(0)
    const restored = await open()
    expect(workers.configureRuntimeImages).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: first }), bundled, expect.objectContaining({ version: release.version }),
    )
    restored.start()
    await vi.waitFor(() => expect(restored.status().phase).toBe("idle"))
    expect(docker.pullImage).toHaveBeenCalledTimes(1)
    expect(restored.status().history).toMatchObject([{ version: release.version, action: "install" }])
    await restored.execute({ action: "preferences", auto_check: true, auto_install: true })
    await restored.execute({ action: "rollback", version: AGENT_RUNTIME_VERSION.version })
    await vi.waitFor(() => expect(restored.status()).toMatchObject({
      phase: "idle", auto_install: false, current: AGENT_RUNTIME_VERSION, latest: { version: release.version },
    }))
    expect(restored.status().history[0]?.action).toBe("rollback")
    await restored.execute({ action: "install", version: release.version })
    await vi.waitFor(() => expect(restored.status().phase).toBe("idle"))
    expect(docker.removeUnusedImage).not.toHaveBeenCalled()
  })

  it.each([
    { field: "tool_protocol", value: 2 },
    { field: "history_format", value: 1 },
    { field: "turn_start_contract_version", value: "user-project-runtime-v27" },
    { field: "runtime_layout", value: "legacy" },
  ])("blocks a signed incompatible $field before touching Docker", async ({ field, value }) => {
    const { updater, docker, read } = await fixture()
    read.mockResolvedValue(catalog({ ...release, compatibility: { ...release.compatibility, [field]: value } }))
    await check(updater)
    expect(updater.status()).toMatchObject({ phase: "failed", error: "incompatible", latest: null })
    expect(docker.inspectImage).not.toHaveBeenCalled()
  })

  it("rejects an altered signed digest, a wrong tag and a substituted previous release", async () => {
    const { updater, read, docker } = await fixture()
    const altered = catalog()
    altered.signed.manifest = catalog({ ...release, digest: second }).signed.manifest
    for (const candidate of [altered, { ...catalog(), version: "2.0.0" }]) {
      read.mockResolvedValue(candidate)
      await check(updater)
      expect(updater.status()).toMatchObject({ error: "invalid_signature", latest: null })
    }
    read.mockResolvedValue(catalog())
    await check(updater)
    read.mockResolvedValue(catalog({ ...release, digest: second }))
    await check(updater)
    expect(updater.status().error).toBe("invalid_signature")
    expect(docker.pullImage).not.toHaveBeenCalled()
  })

  it("retains the active version across failed mirror pulls and probes and removes only its own unused downloads", async () => {
    const { updater, read, docker, workers } = await fixture()
    await check(updater)
    docker.pullImage.mockRejectedValueOnce(new Error("mirror")).mockRejectedValueOnce(new Error("origin"))
    await updater.execute({ action: "install", version: release.version })
    await vi.waitFor(() => expect(updater.status().error).toBe("download_failed"))
    expect(docker.pullImage).toHaveBeenCalledTimes(2)
    expect(workers.verifyRuntimeImage).not.toHaveBeenCalled()
    workers.verifyRuntimeImage.mockRejectedValueOnce(new Error("wrong version"))
    await updater.execute({ action: "install", version: release.version })
    await vi.waitFor(() => expect(updater.status().error).toBe("verification_failed"))
    expect(docker.removeUnusedImage).toHaveBeenCalledTimes(1)
    expect(workers.configureRuntimeImages).not.toHaveBeenCalled()
    expect(updater.status().current).toEqual(AGENT_RUNTIME_VERSION)
    read.mockRejectedValueOnce(new Error("unreachable"))
    await check(updater)
    expect(updater.status().error).toBe("check_failed")
  })

  it("persists administrator choices, checks automatically, and stops automatic reinstalls after rollback", async () => {
    const { updater, open, read } = await fixture()
    await updater.execute({ action: "preferences", auto_check: false, auto_install: false })
    await stop(updater)
    const restored = await open()
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
    restored.start()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(read).not.toHaveBeenCalled()
    await restored.execute({ action: "preferences", auto_check: true, auto_install: true })
    await vi.waitFor(() => expect(restored.status().current.version).toBe(release.version))
    await vi.waitFor(() => expect(restored.status().phase).toBe("idle"))
    expect(read).toHaveBeenCalledTimes(1)
    await restored.execute({ action: "rollback", version: AGENT_RUNTIME_VERSION.version })
    await vi.waitFor(() => expect(restored.status().phase).toBe("idle"))
    expect(restored.status().auto_install).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it("recovers an interrupted download and rejects tampering on disk before Worker discovery", async () => {
    const { updater, root, open, docker, workers } = await fixture()
    await check(updater)
    let completePull = () => {}
    const pending = new Promise<void>((resolve) => { completePull = resolve })
    docker.pullImage.mockImplementationOnce(() => pending)
    await updater.execute({ action: "install", version: release.version })
    await vi.waitFor(() => expect(docker.pullImage).toHaveBeenCalledOnce())
    const closed = stop(updater)
    completePull()
    await closed
    const replacement = await open()
    replacement.start()
    await vi.waitFor(() => expect(replacement.status().current.version).toBe(release.version))
    await stop(replacement)
    const file = path.join(root, ".agent-runtime", "state.json")
    const json = await readFile(file, "utf8")
    const replacementBytes = catalog({ ...release, digest: second }).signed.manifest
    await writeFile(file, json.replace(catalog().signed.manifest, replacementBytes))
    workers.configureRuntimeImages.mockClear()
    await expect(open()).rejects.toThrow()
    expect(workers.configureRuntimeImages).not.toHaveBeenCalled()
  })
})
