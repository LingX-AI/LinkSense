import { createHash } from "node:crypto"
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import pino from "pino"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AI_HARNESS_VERSIONS } from "@linksense/ai-adapter"
import { agentRuntimeVersionSchema, runtimeAiHarnessHeader, runtimeBindingEpochHeader, runtimeBindingOwnerHeader } from "@linksense/shared"

import type { AgentPackageDownloadProgress } from "../src/controller/agent-packages.js"
import { InvalidRuntimeSignature } from "../src/controller/agent-runtime-images.js"
import { parseRunnerConfig } from "../src/config.js"
import {
  controllerInstanceKey,
  ownerStorageKey,
  ownerWorkerSecret,
  WORKER_RUNTIME_LAYOUT,
  workerContractKey,
} from "../src/controller/storage-key.js"
import type {
  WorkerHttpResponse,
  WorkerTransport,
} from "../src/controller/worker-http-client.js"
import {
  prepareTaskOwnedDirectory,
  removeUserDirectoryAfterContainerRelease,
  WorkerManager,
} from "../src/controller/worker-manager.js"
import {
  buildWorkerContainerSpec,
  DockerWorkerProvider,
} from "../src/controller/docker-worker-provider.js"
import {
  DockerEngineError,
  type DockerContainerCreate,
  type DockerContainerInspection,
  type DockerContainerResourceStats,
  type DockerContainerSummary,
  type DockerEngine,
} from "../src/docker/engine-client.js"
import { TURN_START_CONTRACT_VERSION } from "../src/turn-start-contract.js"
import { WorkspaceManager } from "../src/workspace/workspace-manager.js"

const ownerId = "01900000-0000-7000-8000-000000000002"
const secret = "runner-555555555555555555555555555555"

describe("cold conversation storage preparation", () => {
  it("keeps runtime preparation on the native worker when the environment is already running", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.request(ownerId, "/health/state", "GET")
    const route = "/conversations/01900000-0000-7000-8000-000000000021/runtime"
    expect(JSON.parse((await manager.request(ownerId, route, "PUT", Buffer.from("{}"))).body.toString())).toEqual({ success: true })
    expect(transport.calls.some(call => call.path === route)).toBe(true)
    expect(docker.createContainer).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, "01900000-0000-7000-8000-000000000011"])(
    "prepares durable task storage without acquiring a worker in scope %s",
    async (serviceSessionId) => {
      const root = await mkdtemp(path.join(tmpdir(), "linksense-cold-storage-"))
      const conversationId = "01900000-0000-7000-8000-000000000021"
      try {
        const config = createConfig({ LINKSENSE_USER_DATA_ROOT: root })
        const docker = new FakeDocker()
        const logger = pino({ level: "silent" })
        const provider = new DockerWorkerProvider(config, docker, logger)
        const identity = await lstat(root)
        provider.capabilities.workspaceIdentity = { apiUid: identity.uid, taskUid: identity.uid, sharedGid: identity.gid }
        const manager = new WorkerManager(config, provider, new FakeTransport(), logger)
        const prepare = () => manager.request(ownerId, `/conversations/${conversationId}/runtime`, "PUT", Buffer.from("{}"), undefined, "projects/01900000-0000-7000-8000-000000000031", serviceSessionId)
        const result = await prepare()
        expect(docker.createContainer).not.toHaveBeenCalled()
        expect(result.statusCode).toBe(200)
        const runtime = JSON.parse(result.body.toString())
        expect(runtime).toMatchObject({ agentsTemplateVersion: config.LINKSENSE_AGENTS_TEMPLATE_VERSION, runtimeGeneration: expect.any(String) })
        expect(JSON.parse((await prepare()).body.toString())).toEqual(runtime)
        const environment = serviceSessionId ? path.join(root, ownerId, "services", serviceSessionId) : path.join(root, ownerId)
        const workspace = new WorkspaceManager(root, undefined, { fixedOwnerId: ownerId, fixedHomeRoot: path.join(environment, "home"), fixedControlRoot: path.join(environment, "control") })
        for (const directory of ["attachments", "artifacts", "temp"]) {
          const info = await lstat(path.join(environment, "home", "projects/01900000-0000-7000-8000-000000000031", directory))
          expect(info.isDirectory()).toBe(true)
          expect(info.mode & 0o7777).toBe(0o2770)
        }
        workspace.bindOwner(conversationId, ownerId)
        workspace.bindWorkspace(conversationId, "projects/01900000-0000-7000-8000-000000000031")
        expect((await workspace.ensureConversation(conversationId)).runtimeGeneration).toBe(runtime.runtimeGeneration)
        expect(await readFile(path.join(environment, "control", "workspaces", conversationId, "workspace.json"), "utf8")).toBe('"projects/01900000-0000-7000-8000-000000000031"')
        expect(docker.createContainer).not.toHaveBeenCalled()
      } finally { await rm(root, { recursive: true, force: true }) }
    }
  )
})

describe("service worker storage and authentication", () => {
  it("prepares an empty protected public application environment and shares one worker across visitors", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-public-worker-"))
    try {
      const config = createConfig({ LINKSENSE_USER_DATA_ROOT: root })
      const docker = new FakeDocker(), transport = new FakeTransport(), logger = pino({ level: "silent" })
      const provider = new DockerWorkerProvider(config, docker, logger)
      const identity = await lstat(root)
      provider.capabilities.workspaceIdentity = { apiUid: identity.uid, taskUid: identity.uid, sharedGid: identity.gid }
      const manager = new WorkerManager(config, provider, transport, logger)
      await Promise.all(Array.from({ length: 20 }, (_, index) => manager.requestPublicKnowledge(ownerId, `/public-knowledge/conversations/${index}/operations/result`, "GET")))
      expect(docker.createContainer).toHaveBeenCalledTimes(1)
      expect((await lstat(path.join(root, ownerId, "services", ownerId, "managed/agents"))).mode & 0o777).toBe(0o750)
      expect(transport.calls.filter(call => call.path.startsWith("/public-knowledge/"))).toHaveLength(20)
      await expect(manager.requestPublicKnowledge(ownerId, "/conversations/private", "GET")).rejects.toThrow("invalid public runtime route")
      await expect(manager.request("01900000-0000-7000-8000-000000000099", "/health/state", "GET")).rejects.toThrow()
      expect(docker.createContainer).toHaveBeenCalledTimes(1)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it("mounts a service session outside personal HOME and derives a different worker identity", () => {
    const session = "01900000-0000-7000-8000-000000000011"
    const otherSession = "01900000-0000-7000-8000-000000000012"
    const config = createConfig({ LINKSENSE_USER_DATA_VOLUME: "linksense-user-data" })
    const service = buildWorkerContainerSpec(config, ownerId, ownerStorageKey(ownerId, secret, session), undefined, {}, false, session)
    expect(service.HostConfig.Mounts.map(mount => mount.Type === "volume" ? mount.VolumeOptions?.Subpath : undefined)).toEqual([
      `${ownerId}/services/${session}/home`, `${ownerId}/services/${session}/managed/agents`, `${ownerId}/services/${session}/control`,
    ])
    expect(service.Env).toContain(`LINKSENSE_SERVICE_SESSION_ID=${session}`)
    expect(service.Env).toContain(`LINKSENSE_WORKER_OWNER_ID=${ownerId}`)
    expect(service.Env).toContain(`LINKSENSE_RUNNER_SHARED_SECRET=${ownerWorkerSecret(ownerId, secret, session)}`)
    expect(new Set([ownerStorageKey(ownerId, secret), ownerStorageKey(ownerId, secret, session), ownerStorageKey(ownerId, secret, otherSession)]).size).toBe(3)
    expect(new Set([ownerWorkerSecret(ownerId, secret), ownerWorkerSecret(ownerId, secret, session), ownerWorkerSecret(ownerId, secret, otherSession)]).size).toBe(3)
    expect(() => buildWorkerContainerSpec(config, ownerId, "unused", undefined, {}, false, "../../home")).toThrow()
  })

  it("passes the edition to Docker workers and distinguishes different edition contracts", () => {
    const core = createConfig({ LINKSENSE_EDITION: "core" })
    const full = createConfig({ LINKSENSE_EDITION: "full" })
    for (const [config, edition] of [[core, "core"], [full, "full"]] as const) {
      expect(buildWorkerContainerSpec(config, ownerId, ownerStorageKey(ownerId, secret)).Env)
        .toContain(`LINKSENSE_EDITION=${edition}`)
    }
    expect(workerContractKey(core)).not.toBe(workerContractKey(full))
  })
})
describe("controller user-directory cleanup", () => {
  it("retries a transient bind-mount release failure with bounded delays", async () => {
    const transient = Object.assign(new Error("mount is releasing"), {
      code: "EACCES",
    })
    const removeDirectory = vi
      .fn()
      .mockRejectedValueOnce(transient)
      .mockRejectedValueOnce(transient)
      .mockResolvedValueOnce(undefined)
    const wait = vi.fn(async () => undefined)

    await expect(
      removeUserDirectoryAfterContainerRelease("/users/probe", {
        remove: removeDirectory,
        wait,
      }),
    ).resolves.toBeUndefined()
    expect(removeDirectory).toHaveBeenCalledTimes(3)
    expect(wait.mock.calls).toEqual([[50], [100]])
  })

  it("does not retry a non-transient directory removal error", async () => {
    const invalid = Object.assign(new Error("invalid path"), {
      code: "EINVAL",
    })
    const removeDirectory = vi.fn(async () => {
      throw invalid
    })
    const wait = vi.fn(async () => undefined)

    await expect(
      removeUserDirectoryAfterContainerRelease("/users/probe", {
        remove: removeDirectory,
        wait,
      }),
    ).rejects.toBe(invalid)
    expect(removeDirectory).toHaveBeenCalledOnce()
    expect(wait).not.toHaveBeenCalled()
  })

  it("stops retrying a persistent bind-mount release failure", async () => {
    const transient = Object.assign(new Error("mount remains busy"), {
      code: "EBUSY",
    })
    const removeDirectory = vi.fn(async () => {
      throw transient
    })
    const wait = vi.fn(async () => undefined)

    await expect(
      removeUserDirectoryAfterContainerRelease("/users/probe", {
        remove: removeDirectory,
        wait,
      }),
    ).rejects.toBe(transient)
    expect(removeDirectory).toHaveBeenCalledTimes(120)
    expect(wait).toHaveBeenCalledTimes(119)
  })
})

describe("controller task-owned directory preparation", () => {
  it.each(["workspace", ".codex"])("rejects a symlinked %s health root before changing its target or creating a worker", async (name) => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-health-boundary-"))
    try {
      const home = path.join(root, ownerId, "home")
      const outside = path.join(root, "outside")
      await mkdir(home, { recursive: true })
      await mkdir(outside)
      await chmod(outside, 0o700)
      await writeFile(path.join(outside, "retained.txt"), "untouched")
      await symlink(outside, path.join(home, name))
      const config = createConfig({ LINKSENSE_USER_DATA_ROOT: root })
      const docker = new FakeDocker()
      const logger = pino({ level: "silent" })
      const provider = new DockerWorkerProvider(config, docker, logger)
      const identity = await lstat(root)
      provider.capabilities.workspaceIdentity = { apiUid: identity.uid, taskUid: identity.uid, sharedGid: identity.gid }
      const manager = new WorkerManager(config, provider, new FakeTransport(), logger)
      await expect(manager.request(ownerId, "/conversations/test/runtime", "PUT")).rejects.toThrow()
      expect(docker.createContainer).not.toHaveBeenCalled()
      expect((await lstat(outside)).mode & 0o777).toBe(0o700)
      expect(await readFile(path.join(outside, "retained.txt"), "utf8")).toBe("untouched")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("makes converted application health roots writable before acquiring its worker without changing history", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-converted-health-"))
    const session = "01900000-0000-7000-8000-000000000011"
    const home = path.join(root, ownerId, "services", session, "home")
    const roots = [path.join(home, "workspace"), path.join(home, ".codex")]
    try {
      for (const directory of roots) {
        await mkdir(directory, { recursive: true })
        await chmod(directory, 0o750)
        await writeFile(path.join(directory, "retained.txt"), "existing data")
      }
      const config = createConfig({ LINKSENSE_USER_DATA_ROOT: root })
      const logger = pino({ level: "silent" })
      const docker = new FakeDocker()
      const provider = new DockerWorkerProvider(config, docker, logger)
      const identity = await lstat(root)
      provider.capabilities.workspaceIdentity = { apiUid: identity.uid, taskUid: identity.uid, sharedGid: identity.gid }
      provider.prepareOwnerFilesystem = async () => {
        for (const directory of roots) expect((await lstat(directory)).mode & 0o777).toBe(0o770)
      }
      const manager = new WorkerManager(config, provider, new FakeTransport(), logger, { assertManagedProjection: async () => undefined })
      await expect(manager.request(ownerId, "/conversations/test/runtime", "PUT", undefined, undefined, "workspace", session)).resolves.toMatchObject({ statusCode: 200 })
      for (const directory of roots) expect(await readFile(path.join(directory, "retained.txt"), "utf8")).toBe("existing data")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("repairs a legacy directory for the shared worker identity", async () => {
    const createDirectory = vi.fn(async () => {
      throw Object.assign(new Error("already exists"), { code: "EEXIST" })
    })
    const assertDirectory = vi.fn(async () => undefined)
    const changeOwner = vi.fn(async () => undefined)
    const changeMode = vi.fn(async () => undefined)

    await prepareTaskOwnedDirectory("/users", "/users/owner/home/workspaces", {
      mkdir: createDirectory,
      assertSafeDirectory: assertDirectory,
      chown: changeOwner,
      chmod: changeMode,
    })

    expect(createDirectory).toHaveBeenCalledWith(
      "/users/owner/home/workspaces",
      { mode: 0o770 },
    )
    expect(assertDirectory).toHaveBeenCalledWith(
      "/users",
      "/users/owner/home/workspaces",
    )
    expect(changeOwner).toHaveBeenCalledWith(
      "/users/owner/home/workspaces",
      1001,
      1000,
    )
    expect(changeMode).toHaveBeenCalledWith(
      "/users/owner/home/workspaces",
      0o770,
    )
  })
})

describe("Docker worker creation recovery", () => {
  const runtimePath = "/conversations/01900000-0000-7000-8000-000000000021/runtime"
  const serviceSessionId = "01900000-0000-7000-8000-000000000011"

  afterEach(() => vi.useRealTimers())

  it("forwards the original request after 110 seconds of creation plus startup and readiness", async () => {
    vi.useFakeTimers()
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    docker.createContainer.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 110_000))
      return { id: "slow-container", statusCode: 201 }
    })
    docker.startContainer.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 14_000))
      return 204
    })
    transport.nextStateRequestGate = new Promise<void>((resolve) => setTimeout(resolve, 150_000))
    const result = manager.request(ownerId, runtimePath, "GET")

    await vi.advanceTimersByTimeAsync(120_000)
    expect(transport.calls).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(result).resolves.toMatchObject({ statusCode: 200 })
    expect(docker.startContainer).toHaveBeenCalledWith("slow-container")
    expect(transport.calls.map(({ path }) => path)).toEqual(["/health/state", runtimePath])
  })

  it("starts the late Created container by ID once when requests retry concurrently", async () => {
    vi.useFakeTimers()
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    let lateContainer: DockerContainerInspection | null = null
    docker.createContainer.mockImplementationOnce(async (name, spec) => {
      setTimeout(() => {
        lateContainer = workerInspection(name, spec, "created")
      }, 131_000)
      await new Promise<void>((resolve) => setTimeout(resolve, 120_000))
      throw new DockerEngineError("Docker Engine request timed out", undefined, "timeout")
    }).mockRejectedValue(new DockerEngineError("name is in use", 409))
    docker.inspectContainerByName.mockImplementation(async () => lateContainer)

    const request = () => manager.request(ownerId, runtimePath, "GET", undefined, undefined, "workspace", serviceSessionId)
    const first = expect(request()).rejects.toBeInstanceOf(DockerEngineError)
    await vi.advanceTimersByTimeAsync(130_000)
    await first
    expect(docker.inspectContainerByName.mock.calls.length).toBeGreaterThan(1)
    expect(docker.startContainer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)

    const responses = await Promise.all(Array.from({ length: 8 }, request))
    expect(responses.every(({ statusCode }) => statusCode === 200)).toBe(true)
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
    expect(docker.startContainer).toHaveBeenCalledExactlyOnceWith("recovered-container")
    expect(transport.calls.filter(({ path }) => path === "/health/state")).toHaveLength(1)
    expect(docker.removeContainer).not.toHaveBeenCalled()
  })

  it("reuses a Running worker after a disconnected create and an initial 404", async () => {
    vi.useFakeTimers()
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    docker.createContainer.mockImplementationOnce(async (name, spec) => {
      docker.inspectContainerByName
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(workerInspection(name, spec, "running"))
      throw new DockerEngineError("Docker Engine connection failed", undefined, "connection")
    })

    const result = manager.request(ownerId, runtimePath, "GET")
    void result.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(result).resolves.toMatchObject({ statusCode: 200 })
    const name = docker.createContainer.mock.calls[0]?.[0]
    expect(docker.inspectContainerByName).toHaveBeenCalledTimes(2)
    expect(docker.inspectContainerByName).toHaveBeenCalledWith(name, expect.any(AbortSignal))
    expect(docker.startContainer).not.toHaveBeenCalled()
    expect(transport.calls.map(({ path }) => path)).toEqual(["/health/state", runtimePath])
  })

  it("correlates create, recovery, start and readiness logs for an adopted worker", async () => {
    const docker = new FakeDocker()
    const write = vi.fn<(line: string) => void>()
    const logger = pino({ level: "info" }, { write })
    const manager = createManager(docker, new FakeTransport(), {}, logger)
    docker.createContainer.mockImplementationOnce(async (name, spec) => {
      docker.inspectContainerByName.mockResolvedValueOnce(workerInspection(name, spec, "created"))
      throw new DockerEngineError("private Docker daemon error", 409)
    })
    const trace = { requestId: "req-runner-test", apiRequestId: "req-api-test" }

    await expect(manager.request(ownerId, runtimePath, "GET", undefined, undefined, "workspace", serviceSessionId, trace))
      .resolves.toMatchObject({ statusCode: 200 })
    const lines = write.mock.calls.map(([line]) => line)
    const stages = lines.map((line) => JSON.parse(line))
    expect(stages).toEqual([
      expect.objectContaining({ ...trace, stage: "create", durationMs: expect.any(Number), dockerStatusCode: 409, errorType: "DockerEngineError" }),
      expect.objectContaining({ ...trace, stage: "recover", durationMs: expect.any(Number), dockerStatusCode: 200, containerState: "created" }),
      expect.objectContaining({ ...trace, stage: "start", durationMs: expect.any(Number), dockerStatusCode: 204 }),
      expect.objectContaining({ ...trace, stage: "ready", durationMs: expect.any(Number), outcome: "ok" }),
    ])
    expect(lines.join("")).not.toContain("private Docker daemon error")
  })

  it.each(["instance", "owner-id", "service-session", "contract", "image", "mounts"])(
    "leaves a same-name container with a mismatched %s untouched",
    async (mismatch) => {
      const docker = new FakeDocker()
      const transport = new FakeTransport()
      const manager = createManager(docker, transport)
      docker.createContainer.mockImplementationOnce(async (name, spec) => {
        const inspected = workerInspection(name, spec, "created")
        if (mismatch === "image") inspected.Config.Image = "foreign-worker:latest"
        else if (mismatch === "mounts") inspected.HostConfig.Mounts = []
        else inspected.Config.Labels = { ...spec.Labels, [`com.linksense.runner.${mismatch}`]: "foreign" }
        docker.inspectContainerByName.mockResolvedValueOnce(inspected)
        throw new DockerEngineError("name is in use", 409)
      })

      await expect(manager.request(ownerId, runtimePath, "GET", undefined, undefined, "workspace", serviceSessionId))
        .rejects.toMatchObject({ kind: "name_conflict", statusCode: 409 })
      expect(docker.startContainer).not.toHaveBeenCalled()
      expect(docker.stopContainer).not.toHaveBeenCalled()
      expect(docker.removeContainer).not.toHaveBeenCalled()
      expect(transport.calls).toEqual([])
    },
  )

  function workerInspection(name: string, spec: DockerContainerCreate, state: string) {
    return {
      Id: "recovered-container",
      Name: `/${name}`,
      Config: { Image: spec.Image, User: spec.User, Env: spec.Env, Labels: spec.Labels },
      HostConfig: { ...spec.HostConfig, Privileged: false },
      State: { Status: state },
    }
  }
})

describe("controller worker lifecycle", () => {
  it("closes an absent runtime without preparing projections or starting a worker", async () => {
    const docker = new FakeDocker(), transport = new FakeTransport();
    const prepare = vi.fn(async () => undefined);
    const projection = vi.fn(async () => { throw new Error("Managed projection is absent"); });
    const manager = createManager(docker, transport, { prepareUserDirectories: prepare, assertManagedProjection: projection });
    await manager.initialize();
    const session = "01900000-0000-7000-8000-000000000011";
    const response = await manager.closeConversationRuntime(ownerId, session, session);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body.toString())).toEqual({ success: true });
    expect(prepare).not.toHaveBeenCalled(); expect(projection).not.toHaveBeenCalled();
    expect(docker.createContainer).not.toHaveBeenCalled(); expect(docker.stopContainer).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
  });

  it("closes only the existing service runtime and preserves the worker's active response", async () => {
    const docker = new FakeDocker(), transport = new FakeTransport(), manager = createManager(docker, transport);
    await manager.initialize();
    const session = "01900000-0000-7000-8000-000000000011";
    await manager.request(ownerId, "/health/state", "GET", undefined, undefined, "workspace", session);
    const request = vi.spyOn(transport, "request").mockResolvedValueOnce(jsonResponse({ error_code: "CLEANUP_RUNTIME_ACTIVE" }, 409));
    expect((await manager.closeConversationRuntime(ownerId, session, session)).statusCode).toBe(409);
    expect(request).toHaveBeenLastCalledWith(expect.any(String), `/conversations/${session}/runtime/close`, "POST", expect.objectContaining({ authorization: `Bearer ${ownerWorkerSecret(ownerId, secret, session)}` }));
    expect(docker.createContainer).toHaveBeenCalledOnce(); expect(docker.stopContainer).not.toHaveBeenCalled();
    expect((await manager.closeConversationRuntime(ownerId, session, session)).statusCode).toBe(200);
  });

  it("does not declare a runtime absent when another controller owns a worker or inspection fails", async () => {
    const docker = new FakeDocker([{ Id: "foreign-worker", Names: ["/foreign-worker"], State: "running", Labels: {
      "com.linksense.runner.managed": "true", "com.linksense.runner.owner-id": ownerId, "com.linksense.runner.instance": "other-controller",
    } }]);
    const manager = createManager(docker, new FakeTransport()); await manager.initialize();
    await expect(manager.closeConversationRuntime(ownerId, ownerId)).rejects.toMatchObject({ reasonCode: "CLEANUP_RUNTIME_STATE_UNCERTAIN" });
    docker.listManagedContainers.mockRejectedValueOnce(new Error("Docker unavailable"));
    await expect(manager.closeConversationRuntime(ownerId, ownerId)).rejects.toMatchObject({ reasonCode: "CLEANUP_RUNTIME_STATE_UNCERTAIN" });
    expect(docker.createContainer).not.toHaveBeenCalled(); expect(docker.stopContainer).not.toHaveBeenCalled();
  });
  async function serviceCleanupFixture() {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-service-cleanup-"))
    const userDataRoot = path.join(root, "users")
    const sessionId = "01900000-0000-7000-8000-000000000001"
    const environment = path.join(userDataRoot, ownerId, "services", sessionId)
    const personal = path.join(userDataRoot, ownerId, "home")
    const sibling = path.join(userDataRoot, ownerId, "services", "01900000-0000-7000-8000-000000000002", "home")
    for (const directory of [personal, sibling, path.join(environment, "home/.codex"), path.join(environment, "control/workspaces", sessionId)]) {
      await mkdir(directory, { recursive: true })
    }
    await writeFile(path.join(personal, "keep"), "personal-project")
    await writeFile(path.join(sibling, "keep"), "other-application")
    await writeFile(path.join(environment, "home/.codex/history"), "deleted-application-history")
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createDockerWorkerManager(createConfig({ LINKSENSE_USER_DATA_ROOT: userDataRoot }), docker, transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined,
      prepareUserDirectories: async () => undefined,
      repairExistingUserDirectories: async () => undefined,
      probeWorkerRuntime: async () => undefined,
    })
    await manager.initialize()
    return { root, environment, personal, sibling, sessionId, docker, transport, manager }
  }

  it("retains historical files when closing an absent application runtime", async () => {
    const f = await serviceCleanupFixture();
    try {
      expect((await f.manager.closeConversationRuntime(ownerId, f.sessionId, f.sessionId)).statusCode).toBe(200);
      expect(await readFile(path.join(f.environment, "home/.codex/history"), "utf8")).toBe("deleted-application-history");
      await expect(lstat(path.join(f.environment, "control/workspaces", f.sessionId))).resolves.toMatchObject({});
      expect(f.docker.createContainer).not.toHaveBeenCalled();
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });

  it("reclaims an authorized absent service environment without touching personal or sibling data", async () => {
    const f = await serviceCleanupFixture()
    try {
      const response = await f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)
      expect(JSON.parse(response.body.toString())).toMatchObject({ success: true, environment: "deleted" })
      await expect(lstat(f.environment)).rejects.toMatchObject({ code: "ENOENT" })
      expect(await readFile(path.join(f.personal, "keep"), "utf8")).toBe("personal-project")
      expect(await readFile(path.join(f.sibling, "keep"), "utf8")).toBe("other-application")
      expect(f.docker.createContainer).not.toHaveBeenCalled()
      const repeated = await f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)
      expect(JSON.parse(repeated.body.toString())).toMatchObject({ environment: "absent" })
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("stops the dedicated service worker before removing its persistent environment", async () => {
    const f = await serviceCleanupFixture()
    try {
      await f.manager.request(ownerId, "/health/state", "GET", undefined, undefined, "workspace", f.sessionId)
      f.docker.stopContainer.mockImplementation(async () => {
        expect(await readFile(path.join(f.environment, "home/.codex/history"), "utf8")).toBe("deleted-application-history")
      })
      await f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)
      expect(f.docker.stopContainer).toHaveBeenCalledOnce()
      expect(f.docker.removeContainer).toHaveBeenCalledOnce()
      await expect(lstat(f.environment)).rejects.toMatchObject({ code: "ENOENT" })
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("preserves service files for an existing task-only cleanup intent", async () => {
    const f = await serviceCleanupFixture()
    try {
      await f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId)
      expect(await readFile(path.join(f.environment, "home/.codex/history"), "utf8")).toBe("deleted-application-history")
      await expect(lstat(path.join(f.environment, "control/workspaces", f.sessionId))).rejects.toMatchObject({ code: "ENOENT" })
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("rejects whole-environment cleanup when the target is a personal HOME", async () => {
    const f = await serviceCleanupFixture()
    try {
      await expect(f.manager.cleanupConversation(ownerId, f.sessionId, undefined, true)).rejects.toMatchObject({ reasonCode: "CLEANUP_PATH_BOUNDARY_INVALID" })
      expect(await readFile(path.join(f.personal, "keep"), "utf8")).toBe("personal-project")
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("keeps the environment when the service container cannot be removed", async () => {
    const f = await serviceCleanupFixture()
    try {
      await f.manager.request(ownerId, "/health/state", "GET", undefined, undefined, "workspace", f.sessionId)
      f.docker.removeContainer.mockRejectedValueOnce(new Error("container removal unavailable"))
      await expect(f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)).rejects.toThrow()
      expect(await readFile(path.join(f.environment, "home/.codex/history"), "utf8")).toBe("deleted-application-history")
      await f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)
      await expect(lstat(f.environment)).rejects.toMatchObject({ code: "ENOENT" })
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("preserves the service environment while a worker request is in flight", async () => {
    const f = await serviceCleanupFixture()
    const started = deferred<void>(), finish = deferred<void>()
    let request: Promise<WorkerHttpResponse> | undefined
    try {
      await f.manager.request(ownerId, "/health/state", "GET", undefined, undefined, "workspace", f.sessionId)
      f.transport.nextApplicationRequestStarted = () => started.resolve()
      f.transport.nextApplicationRequestGate = finish.promise
      request = f.manager.request(ownerId, `/conversations/${f.sessionId}/runtime`, "PUT", undefined, undefined, "workspace", f.sessionId)
      await started.promise
      await expect(f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)).rejects.toMatchObject({ reasonCode: "CLEANUP_RUNTIME_ACTIVE" })
      expect(f.docker.removeContainer).not.toHaveBeenCalled()
      expect(await readFile(path.join(f.environment, "home/.codex/history"), "utf8")).toBe("deleted-application-history")
    } finally { finish.resolve(); await request; await rm(f.root, { recursive: true, force: true }) }
  })

  it("refuses a symlinked service environment without following it", async () => {
    const f = await serviceCleanupFixture()
    try {
      await rm(f.environment, { recursive: true })
      await symlink(f.personal, f.environment)
      await expect(f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)).rejects.toMatchObject({ reasonCode: "CLEANUP_PATH_BOUNDARY_INVALID" })
      expect(await readFile(path.join(f.personal, "keep"), "utf8")).toBe("personal-project")
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("keeps service files when container absence cannot be confirmed", async () => {
    const f = await serviceCleanupFixture()
    try {
      f.docker.listManagedContainers.mockRejectedValueOnce(new Error("Docker is unavailable"))
      await expect(f.manager.cleanupConversation(ownerId, f.sessionId, f.sessionId, true)).rejects.toMatchObject({ reasonCode: "CLEANUP_RUNTIME_STATE_UNCERTAIN" })
      expect(await readFile(path.join(f.environment, "home/.codex/history"), "utf8")).toBe("deleted-application-history")
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it("cleans an absent worker task directly without starting a worker", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-cleanup-controller-"))
    const userDataRoot = path.join(root, "users")
    const conversationId = "01900000-0000-7000-8000-000000000001"
    const workspace = path.join(
      userDataRoot,
      ownerId,
      "home",
      "workspaces",
      conversationId,
    )
    const taskControl = path.join(
      userDataRoot,
      ownerId,
      "control",
      "workspaces",
      conversationId,
    )
    await Promise.all([
      mkdir(workspace, { recursive: true }),
      mkdir(taskControl, { recursive: true }),
    ])
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_USER_DATA_ROOT: userDataRoot }),
      docker,
      transport,
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        removeUserDirectories: async () => undefined,
        probeWorkerRuntime: async () => undefined,
      },
    )
    await manager.initialize()

    await expect(
      manager.cleanupConversation(ownerId, conversationId),
    ).resolves.toMatchObject({ statusCode: 200 })
    expect(docker.createContainer).not.toHaveBeenCalled()
    expect(transport.calls).toEqual([])
    await expect(lstat(workspace)).resolves.toMatchObject({})
    await expect(lstat(taskControl)).rejects.toMatchObject({ code: "ENOENT" })
    await rm(root, { recursive: true })
  })

  it("uses an existing owner worker for only the target task cleanup", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/other/runtime", "PUT")

    await manager.cleanupConversation(
      ownerId,
      "01900000-0000-7000-8000-000000000001",
    )

    expect(docker.createContainer).toHaveBeenCalledOnce()
    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(transport.calls.map((call) => call.path)).toContain(
      "/conversations/01900000-0000-7000-8000-000000000001/runtime",
    )
  })

  it("does not delete task paths when another controller may own the worker", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-cleanup-foreign-"))
    const userDataRoot = path.join(root, "users")
    const conversationId = "01900000-0000-7000-8000-000000000001"
    const workspace = path.join(
      userDataRoot,
      ownerId,
      "home",
      "workspaces",
      conversationId,
    )
    await mkdir(workspace, { recursive: true })
    const docker = new FakeDocker([
      {
        Id: "foreign-worker",
        Names: ["/foreign-worker"],
        State: "running",
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.instance": "another-controller",
        },
      },
    ])
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_USER_DATA_ROOT: userDataRoot }),
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        removeUserDirectories: async () => undefined,
        probeWorkerRuntime: async () => undefined,
      },
    )
    await manager.initialize()

    await expect(
      manager.cleanupConversation(ownerId, conversationId),
    ).rejects.toMatchObject({
      stage: "reconcile",
      reasonCode: "CLEANUP_RUNTIME_STATE_UNCERTAIN",
    })
    await expect(lstat(workspace)).resolves.toMatchObject({})
    expect(docker.stopContainer).not.toHaveBeenCalled()
    await rm(root, { recursive: true })
  })

  it("rejects a symlinked control parent without touching its destination", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-cleanup-boundary-"))
    const userDataRoot = path.join(root, "users")
    const ownerHome = path.join(userDataRoot, ownerId, "home")
    const outside = path.join(root, "outside")
    const conversationId = "01900000-0000-7000-8000-000000000001"
    await Promise.all([
      mkdir(ownerHome, { recursive: true }),
      mkdir(path.join(userDataRoot, ownerId, "control"), { recursive: true }),
      mkdir(path.join(outside, conversationId), { recursive: true }),
    ])
    await symlink(outside, path.join(userDataRoot, ownerId, "control", "workspaces"))
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_USER_DATA_ROOT: userDataRoot }),
      new FakeDocker(),
      new FakeTransport(),
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        removeUserDirectories: async () => undefined,
        probeWorkerRuntime: async () => undefined,
      },
    )
    await manager.initialize()

    await expect(
      manager.cleanupConversation(ownerId, conversationId),
    ).rejects.toMatchObject({
      stage: "reconcile",
      reasonCode: "CLEANUP_PATH_BOUNDARY_INVALID",
    })
    await expect(lstat(path.join(outside, conversationId))).resolves.toMatchObject(
      {},
    )
    await rm(root, { recursive: true })
  })

  it("repairs existing user permissions before probing the worker runtime", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const repairExistingUserDirectories = vi.fn(async () => undefined)
    const probeWorkerRuntime = vi.fn(async () => undefined)
    const manager = createManager(docker, transport, {
      repairExistingUserDirectories,
      probeWorkerRuntime,
    })

    await manager.initialize()

    expect(repairExistingUserDirectories).toHaveBeenCalledOnce()
    expect(probeWorkerRuntime).toHaveBeenCalledOnce()
    expect(
      repairExistingUserDirectories.mock.invocationCallOrder[0],
    ).toBeLessThan(probeWorkerRuntime.mock.invocationCallOrder[0]!)
  })

  it("creates only one worker for concurrent requests and uses a scoped secret", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()

    await Promise.all([
      manager.request(ownerId, "/conversations/one/runtime", "PUT"),
      manager.request(ownerId, "/conversations/two/runtime", "PUT"),
    ])

    expect(docker.createContainer).toHaveBeenCalledTimes(1)
    const workerRequests = transport.calls.filter(
      (call) => call.path.startsWith("/conversations/"),
    )
    expect(workerRequests).toHaveLength(2)
    expect(workerRequests[0]?.headers.authorization).toBe(
      `Bearer ${ownerWorkerSecret(ownerId, secret)}`,
    )
    expect(workerRequests[0]?.headers.authorization).not.toContain(secret)
    expect(transport.calls.map((call) => call.path)).not.toContain(
      "/health/ready",
    )
  })

  it("prewarms only the owner worker and releases its lifecycle request", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()

    await manager.prewarm(ownerId)

    expect(docker.createContainer).toHaveBeenCalledOnce()
    expect(transport.calls.map((call) => call.path)).toEqual([
      "/health/state",
    ])
    await manager.sweepIdleWorkers(Date.now() + 1_100)
    expect(docker.stopContainer).toHaveBeenCalledOnce()
    expect(docker.removeContainer).toHaveBeenCalledOnce()
  })

  it.each([
    "shared-user-home-v21", "user-project-runtime-v25", "user-project-runtime-v32",
  ])("fails fast and removes a new worker with incompatible contract %s", async (version) => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    transport.state = {
      ...stateHealth({}),
      turn_start_contract_version: version,
    }
    const manager = createManager(docker, transport)
    await manager.initialize()

    await expect(
      manager.request(ownerId, "/conversations/one/runtime", "PUT"),
    ).rejects.toThrow("worker turn-start contract version mismatch")

    expect(
      transport.calls.filter((call) => call.path === "/health/state"),
    ).toHaveLength(1)
    expect(docker.removeContainer).toHaveBeenCalledWith("container-1")
  })

  it("routes the first request after shallow state readiness without waiting for a per-worker Codex probe", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    transport.state = stateHealth({})
    transport.ready = {
      ...stateHealth({}),
      status: "unavailable",
    }
    const manager = createManager(docker, transport)
    await manager.initialize()

    await expect(
      manager.request(ownerId, "/conversations/one/runtime", "PUT"),
    ).resolves.toMatchObject({ statusCode: 200 })

    expect(transport.calls.map((call) => call.path)).toEqual([
      "/health/state",
      "/conversations/one/runtime",
    ])
  })

  it("marks worker state unavailable when its turn-start contract version differs", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")
    transport.state = {
      ...stateHealth({}),
      turn_start_contract_version: "legacy",
    }

    const health = await manager.health()

    expect(health.statusCode).toBe(503)
    expect(health.body).toMatchObject({
      status: "unavailable",
      turn_start_contract_version: TURN_START_CONTRACT_VERSION,
    })
  })

  it("keeps active workers and removes a fully idle container", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")

    const firstExpiredAt = Date.now() + 60_000_000
    transport.state = stateHealth({ runningTurns: 1 })
    await manager.sweepIdleWorkers(firstExpiredAt)
    expect(docker.stopContainer).not.toHaveBeenCalled()

    transport.state = stateHealth({})
    await manager.sweepIdleWorkers(firstExpiredAt + 500)
    expect(docker.stopContainer).not.toHaveBeenCalled()
    await manager.sweepIdleWorkers(firstExpiredAt + 1_100)
    expect(docker.stopContainer).toHaveBeenCalledTimes(1)
    expect(docker.removeContainer).toHaveBeenCalledTimes(1)
  })

  it("keeps a detached user process alive after native turns and app-server processes finish", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.prewarm(ownerId)
    const idleAt = Date.now() + 60_000
    transport.state = { ...stateHealth({}), user_processes: 1 }
    await manager.sweepIdleWorkers(idleAt)
    expect(docker.stopContainer).not.toHaveBeenCalled()
    transport.state = stateHealth({})
    await manager.sweepIdleWorkers(idleAt + 500)
    expect(docker.stopContainer).not.toHaveBeenCalled()
    await manager.sweepIdleWorkers(idleAt + 1_100)
    expect(docker.stopContainer).toHaveBeenCalledOnce()
  })

  it.each(['{"keep_running":true}', "invalid"])(
    "reclaims idle workers without reading obsolete environment settings (%s) and preserves user files",
    async (settings) => {
      const root = await mkdtemp(path.join(tmpdir(), "linksense-idle-worker-"))
      try {
        const control = path.join(root, ownerId, "control")
        const workspace = path.join(root, ownerId, "home", "workspace")
        await mkdir(control, { recursive: true })
        await mkdir(workspace, { recursive: true })
        await writeFile(path.join(control, "environment.json"), settings)
        await writeFile(path.join(workspace, "notes.txt"), "saved work")
        const docker = new FakeDocker()
        const manager = createDockerWorkerManager(
          createConfig({ LINKSENSE_USER_DATA_ROOT: root }),
          docker,
          new FakeTransport(),
          pino({ level: "silent" }),
          {
            assertUserDataRoot: async () => undefined,
            prepareUserDirectories: async () => undefined,
            probeWorkerRuntime: async () => undefined,
          },
        )
        await manager.initialize()
        await manager.prewarm(ownerId)
        await manager.sweepIdleWorkers(Date.now() + 60_000)
        expect(docker.stopContainer).toHaveBeenCalledOnce()
        expect(docker.removeContainer).toHaveBeenCalledOnce()
        expect(await readFile(path.join(workspace, "notes.txt"), "utf8")).toBe("saved work")
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )

  it("retries idle cleanup before replacing a worker whose Docker release failed", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")
    docker.stopContainer.mockRejectedValueOnce(
      new Error("Docker stop unavailable"),
    )
    docker.removeContainer.mockRejectedValueOnce(
      new Error("Docker remove unavailable"),
    )

    await expect(
      manager.sweepIdleWorkers(Date.now() + 60_000_000),
    ).rejects.toThrow("Docker container release failed")

    await manager.request(ownerId, "/conversations/two/runtime", "PUT")
    expect(docker.stopContainer).toHaveBeenCalledTimes(2)
    expect(docker.removeContainer).toHaveBeenCalledTimes(2)
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
  })

  it("continues sweeping other owners when one worker cleanup fails", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.prewarm(ownerId)
    await manager.prewarm("01900000-0000-7000-8000-000000000003")
    docker.stopContainer.mockRejectedValueOnce(new Error("stop unavailable"))
    docker.removeContainer.mockRejectedValueOnce(new Error("remove unavailable"))

    await expect(manager.sweepIdleWorkers(Date.now() + 60_000_000))
      .rejects.toThrow("Docker container release failed")

    expect(docker.removeContainer).toHaveBeenCalledWith("container-2")
    await manager.sweepIdleWorkers()
    expect(docker.removeContainer.mock.calls).toEqual([
      ["container-1"], ["container-2"], ["container-1"],
    ])
  })

  it("forgets an idle worker only when Docker confirms its container is absent", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")
    docker.stopContainer.mockRejectedValueOnce(
      new DockerEngineError("Docker Engine returned 404", 404),
    )

    await expect(
      manager.sweepIdleWorkers(Date.now() + 60_000_000),
    ).resolves.toBeUndefined()

    expect(docker.removeContainer).not.toHaveBeenCalled()
    await manager.request(ownerId, "/conversations/two/runtime", "PUT")
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
  })

  it("removes all managed workers during an explicit development shutdown", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")

    await manager.stopAllWorkers()

    expect(docker.stopContainer).toHaveBeenCalledTimes(1)
    expect(docker.removeContainer).toHaveBeenCalledTimes(1)
    await manager.request(ownerId, "/conversations/two/runtime", "PUT")
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
  })

  it("starts the worker idle TTL only after its last app-server process exits", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")

    const processActiveAt = Date.now() + 60_000_000
    transport.state = stateHealth({ appServerProcesses: 1 })
    await manager.sweepIdleWorkers(processActiveAt)
    transport.state = stateHealth({})
    await manager.sweepIdleWorkers(processActiveAt + 999)

    expect(docker.stopContainer).not.toHaveBeenCalled()
    await manager.sweepIdleWorkers(processActiveAt + 1_001)
    expect(docker.stopContainer).toHaveBeenCalledTimes(1)
  })

  it("does not remove a worker when readiness state probing fails transiently", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")
    transport.failNextStateRequest = true

    const health = await manager.health()

    expect(health.statusCode).toBe(503)
    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()
    await manager.request(ownerId, "/conversations/two/runtime", "PUT")
    expect(docker.createContainer).toHaveBeenCalledTimes(1)
  })

  it("keeps an expired worker when the idle reaper cannot verify its state", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")
    transport.failNextStateRequest = true

    await manager.sweepIdleWorkers(Date.now() + 60_000_000)

    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()
  })

  it("does not reap a worker when a request starts while the idle state probe is pending", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")

    const stateStarted = deferred<void>()
    const stateGate = deferred<void>()
    transport.nextStateRequestStarted = stateStarted.resolve
    transport.nextStateRequestGate = stateGate.promise
    const sweep = manager.sweepIdleWorkers(Date.now() + 60_000_000)
    await stateStarted.promise

    const applicationStarted = deferred<void>()
    const applicationGate = deferred<void>()
    transport.nextApplicationRequestStarted = applicationStarted.resolve
    transport.nextApplicationRequestGate = applicationGate.promise
    const request = manager.request(
      ownerId,
      "/conversations/two/runtime",
      "PUT",
    )
    await applicationStarted.promise

    stateGate.resolve()
    await sweep
    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()

    applicationGate.resolve()
    await request
  })

  it("adopts a stopped worker after restart and uses shallow health", async () => {
    const storageKey = ownerStorageKey(ownerId, secret)
    const docker = new FakeDocker([
      {
        Id: "adopted-container",
        Names: [`/linksense-worker-${storageKey}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.contract": workerContractKey(createConfig()),
          "com.linksense.runner.instance": controllerInstanceKey(createConfig()),
        },
        State: "exited",
      },
    ])
    const transport = new FakeTransport()
    transport.state = stateHealth({})
    const prepareUserDirectories = vi.fn(async () => undefined)
    const assertManagedProjection = vi.fn(async () => undefined)
    const manager = createManager(docker, transport, {
      prepareUserDirectories,
      assertManagedProjection,
    })

    await manager.initialize()
    const health = await manager.health()

    expect(prepareUserDirectories).toHaveBeenCalledExactlyOnceWith(ownerId)
    expect(
      prepareUserDirectories.mock.invocationCallOrder[0],
    ).toBeLessThan(assertManagedProjection.mock.invocationCallOrder[0]!)
    expect(
      assertManagedProjection.mock.invocationCallOrder[0],
    ).toBeLessThan(docker.startContainer.mock.invocationCallOrder[0]!)
    expect(assertManagedProjection).toHaveBeenCalledExactlyOnceWith(ownerId)
    expect(docker.startContainer).toHaveBeenCalledWith("adopted-container")
    expect(docker.createContainer).not.toHaveBeenCalled()
    expect(health.statusCode).toBe(200)
    expect(transport.calls.map((call) => call.path)).not.toContain(
      "/health/ready",
    )
    expect(transport.calls.map((call) => call.path)).toContain("/health/state")
  })

  it("ignores workers managed by another controller instance", async () => {
    const docker = new FakeDocker([
      {
        Id: "foreign-container",
        Names: ["/foreign-worker"],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.instance": "another-instance",
        },
        State: "running",
      },
    ])
    const manager = createManager(docker, new FakeTransport())

    await manager.initialize()

    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()
  })

  it("creates an instance-scoped worker without removing a foreign active worker", async () => {
    const storageKey = ownerStorageKey(ownerId, secret)
    const docker = new FakeDocker([
      {
        Id: "worker-before-storage-domain-change",
        Names: [`/linksense-worker-${storageKey}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.contract": workerContractKey(createConfig()),
          "com.linksense.runner.instance": "previous-storage-domain",
        },
        State: "running",
      },
    ])
    const manager = createManager(docker, new FakeTransport())

    await manager.initialize()
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")

    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()
    expect(docker.createContainer).toHaveBeenCalledOnce()
    const [containerName] = docker.createContainer.mock.calls[0]!
    expect(containerName).toMatch(/^linksense-worker-[0-9a-f]{32}$/u)
    expect(containerName).not.toBe(`linksense-worker-${storageKey}`)
    expect(containerName.length).toBeLessThanOrEqual(63)
  })

  it("uses distinct DNS-safe worker names for different storage domains", async () => {
    const configs = [
      createConfig(),
      createConfig({ LINKSENSE_USER_DATA_VOLUME: "linksense-user-data" }),
    ]
    const names: string[] = []

    for (const config of configs) {
      const docker = new FakeDocker()
      const manager = createDockerWorkerManager(
        config,
        docker,
        new FakeTransport(),
        pino({ level: "silent" }),
        {
          assertUserDataRoot: async () => undefined,
          prepareUserDirectories: async () => undefined,
          removeUserDirectories: async () => undefined,
          probeWorkerRuntime: async () => undefined,
        },
      )
      await manager.initialize()
      await manager.request(ownerId, "/conversations/one/runtime", "PUT")
      names.push(docker.createContainer.mock.calls[0]![0])
    }

    expect(new Set(names)).toHaveProperty("size", 2)
    expect(
      names.every(
        (name) =>
          /^linksense-worker-[0-9a-f]{32}$/u.test(name) && name.length <= 63,
      ),
    ).toBe(true)
  })

  it("does not discard a differently named worker from another controller instance", async () => {
    const storageKey = ownerStorageKey(ownerId, secret)
    const docker = new FakeDocker([
      {
        Id: "foreign-namespaced-worker",
        Names: [`/another-controller-${storageKey}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.contract": workerContractKey(createConfig()),
          "com.linksense.runner.instance": "another-instance",
        },
        State: "running",
      },
    ])
    const manager = createManager(docker, new FakeTransport())

    await manager.initialize()

    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()
  })

  it("discards a same-storage worker whose owner key was derived from a rotated secret", async () => {
    const config = createConfig()
    const oldStorageKey = ownerStorageKey(
      ownerId,
      "runner-old-old-old-old-old-old-old-old",
    )
    const docker = new FakeDocker([
      {
        Id: "worker-before-secret-rotation",
        Names: [`/linksense-worker-${oldStorageKey}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": oldStorageKey,
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.contract": workerContractKey(config),
          "com.linksense.runner.instance": controllerInstanceKey(config),
        },
        State: "running",
      },
    ])
    const manager = createManager(docker, new FakeTransport())

    await manager.initialize()

    expect(docker.stopContainer).toHaveBeenCalledWith(
      "worker-before-secret-rotation",
    )
    expect(docker.removeContainer).toHaveBeenCalledWith(
      "worker-before-secret-rotation",
    )
    expect(docker.createContainer).not.toHaveBeenCalled()
  })

  it("removes a confirmed stopped worker without replaying and rebuilds on the next request", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    transport.failNextApplicationRequest = true
    docker.containerRunning = false

    await expect(
      manager.request(ownerId, "/conversations/one/runtime", "PUT"),
    ).rejects.toThrow("worker unavailable")
    expect(docker.createContainer).toHaveBeenCalledTimes(1)

    await manager.request(ownerId, "/conversations/one/runtime", "PUT")
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
  })

  it("discards a worker after package sources change without deleting its user runtime", async () => {
    const oldConfig = createConfig({
      LINKSENSE_PYTHON_PACKAGE_INDEX_URL:
        "https://old-packages.example/pypi/simple/",
    })
    const config = createConfig({
      LINKSENSE_PYTHON_PACKAGE_INDEX_URL:
        "https://new-packages.example/pypi/simple/",
    })
    const storageKey = ownerStorageKey(ownerId, secret)
    const docker = new FakeDocker([
      {
        Id: "worker-before-package-source-change",
        Names: [`/linksense-worker-${storageKey}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.contract": workerContractKey(oldConfig),
          "com.linksense.runner.instance": controllerInstanceKey(config),
        },
        State: "running",
      },
    ])
    const removeUserDirectories = vi.fn(async () => undefined)
    const manager = createDockerWorkerManager(
      config,
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        removeUserDirectories,
        probeWorkerRuntime: async () => undefined,
      },
    )

    await manager.initialize()

    expect(workerContractKey(config)).not.toBe(workerContractKey(oldConfig))
    expect(docker.stopContainer).toHaveBeenCalledWith(
      "worker-before-package-source-change",
    )
    expect(docker.removeContainer).toHaveBeenCalledWith(
      "worker-before-package-source-change",
    )
    expect(removeUserDirectories).not.toHaveBeenCalled()
  })

  it("discards workers created before the fixed nested runtime mounts", async () => {
    const config = createConfig()
    const storageKey = ownerStorageKey(ownerId, secret)
    const docker = new FakeDocker([
      {
        Id: "worker-before-nested-runtime-mounts",
        Names: [`/linksense-worker-${storageKey}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": ownerId,
          "com.linksense.runner.contract": contractWithoutRuntimeLayout(config),
          "com.linksense.runner.instance": controllerInstanceKey(config),
        },
        State: "running",
      },
    ])
    const manager = createManager(docker, new FakeTransport())

    await manager.initialize()

    expect(WORKER_RUNTIME_LAYOUT).toBe(
      "shared-user-home-projects-service-sessions-agent-packages",
    )
    expect(workerContractKey(config)).not.toBe(
      contractWithoutRuntimeLayout(config),
    )
    expect(docker.stopContainer).toHaveBeenCalledWith(
      "worker-before-nested-runtime-mounts",
    )
    expect(docker.removeContainer).toHaveBeenCalledWith(
      "worker-before-nested-runtime-mounts",
    )
  })

  it("does not remove a running worker after a transient application transport failure", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const manager = createManager(docker, transport)
    await manager.initialize()
    transport.failNextApplicationRequest = true

    await expect(
      manager.request(ownerId, "/conversations/one/runtime", "PUT"),
    ).rejects.toThrow("worker unavailable")
    await manager.request(ownerId, "/conversations/one/runtime", "PUT")

    expect(docker.inspectContainerRunning).toHaveBeenCalledTimes(1)
    expect(docker.stopContainer).not.toHaveBeenCalled()
    expect(docker.removeContainer).not.toHaveBeenCalled()
    expect(docker.createContainer).toHaveBeenCalledTimes(1)
  })

  it("reports unavailable with no workers when Docker or the worker image is unavailable", async () => {
    const docker = new FakeDocker()
    docker.assertCompatible.mockRejectedValueOnce(new Error("socket unavailable"))
    const manager = createManager(docker, new FakeTransport())

    const health = await manager.health()

    expect(health.statusCode).toBe(503)
    expect(health.body).toMatchObject({ status: "unavailable" })
  })

  it("reports Docker Compose service and worker-pool resource usage without container identities", async () => {
    const config = createConfig()
    const workerLabels = {
      "com.linksense.runner.managed": "true",
      "com.linksense.runner.instance": controllerInstanceKey(config),
    }
    const docker = new FakeDocker(
      [
        {
          Id: "worker-container-secret-id",
          Names: ["/linksense-worker-secret-name"],
          Labels: workerLabels,
          State: "running",
        },
        {
          Id: "second-worker-id",
          Names: ["/second-worker"],
          Labels: workerLabels,
          State: "running",
        },
        {
          Id: "exited-worker-id",
          Names: ["/exited-worker"],
          Labels: workerLabels,
          State: "exited",
        },
      ],
      [
        {
          Id: "api-container-secret-id",
          Names: ["/linksense-api-secret-name"],
          Labels: {
            "com.docker.compose.project": "linksense",
            "com.docker.compose.service": "api",
          },
          State: "running",
        },
        {
          Id: "other-container-id",
          Names: ["/other-service"],
          Labels: {
            "com.docker.compose.project": "linksense",
            "com.docker.compose.service": "unrelated",
          },
          State: "running",
        },
      ],
    )
    docker.resourceStats.set("api-container-secret-id", {
      readAt: "2026-08-05T08:00:00.000Z",
      cpuUsedCores: 0.55,
      memoryUsageBytes: 128 * 1024 * 1024,
      memoryLimitBytes: 1024 * 1024 * 1024,
      pidsCurrent: 18,
    })
    docker.resourceStats.set("worker-container-secret-id", {
      readAt: "2026-08-05T08:00:01.000Z",
      cpuUsedCores: 0.5,
      memoryUsageBytes: 512 * 1024 * 1024,
      memoryLimitBytes: 2 * 1024 * 1024 * 1024,
      pidsCurrent: 64,
    })
    docker.resourceStats.set("second-worker-id", {
      readAt: "2026-08-05T08:00:01.000Z",
      cpuUsedCores: 1.5,
      memoryUsageBytes: 256 * 1024 * 1024,
      memoryLimitBytes: 1024 * 1024 * 1024,
      pidsCurrent: 32,
    })
    docker.cpuLimits.set("api-container-secret-id", 4)
    docker.cpuLimits.set("worker-container-secret-id", 1)
    docker.cpuLimits.set("second-worker-id", 4)
    const manager = createDockerWorkerManager(
      config,
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      { assertUserDataRoot: async () => undefined },
    )

    const readiness = await manager.health({ includeResourceUsage: false })
    expect(readiness.body).not.toHaveProperty("docker_resource_usage")
    expect(docker.inspectContainerResourceStats).not.toHaveBeenCalled()
    expect(docker.inspectContainerCpuLimit).not.toHaveBeenCalled()
    const health = await manager.health()
    const cachedHealth = await manager.health()

    expect(docker.listContainersByLabels).toHaveBeenCalledWith([
      "com.docker.compose.project=linksense",
    ])
    expect(docker.listContainersByLabels).toHaveBeenCalledTimes(1)
    expect(docker.inspectContainerResourceStats).toHaveBeenCalledTimes(3)
    expect(docker.inspectContainerCpuLimit).toHaveBeenCalledTimes(3)
    expect(docker.inspectContainerCpuLimit).not.toHaveBeenCalledWith("exited-worker-id")
    expect(health.body.docker_resource_usage).toMatchObject({
      status: "available",
      reason_code: null,
      services: [
        {
          key: "api",
          service_type: "compose",
          status: "available",
          container_count: 1,
          running_container_count: 1,
          cpu_used_cores: 0.55,
          cpu_limit_cores: 4,
          cpu_limit_status: "limited",
          cpu_limit_usage_percent: expect.closeTo(13.75),
          cpu_sampled_container_count: 1,
          memory_used_bytes: 128 * 1024 * 1024,
          memory_limit_bytes: 1024 * 1024 * 1024,
          memory_percent: 12.5,
          pids: 18,
          state: "running",
        },
        {
          key: "worker_pool",
          service_type: "worker_pool",
          status: "available",
          container_count: 3,
          running_container_count: 2,
          cpu_used_cores: 2,
          cpu_limit_cores: 5,
          cpu_limit_status: "limited",
          cpu_limit_usage_percent: 40,
          cpu_sampled_container_count: 2,
          memory_used_bytes: 768 * 1024 * 1024,
          memory_limit_bytes: 3 * 1024 * 1024 * 1024,
          memory_percent: 25,
          pids: 96,
          state: "exited,running",
        },
      ],
    })
    expect(cachedHealth.body.docker_resource_usage).toEqual(
      health.body.docker_resource_usage,
    )
    const serialized = JSON.stringify(health.body.docker_resource_usage)
    expect(serialized).not.toContain("api-container-secret-id")
    expect(serialized).not.toContain("linksense-worker-secret-name")
    expect(serialized).not.toContain(ownerId)
    expect(serialized).not.toContain("other-container-id")
  })

  it.each([
    { condition: "a CPU sample is missing", secondLimit: 4, secondUsage: null, limit: 5, status: "limited", cores: 0.5, sampled: 1 },
    { condition: "a worker has no CPU limit", secondLimit: null, secondUsage: 1.5, limit: null, status: "unlimited", cores: 2, sampled: 2 },
    { condition: "a worker CPU limit is unavailable", secondLimit: undefined, secondUsage: 1.5, limit: null, status: "unavailable", cores: 2, sampled: 2 },
  ])("reports measured cores without a pool percentage when $condition", async ({ secondLimit, secondUsage, limit, status, cores, sampled }) => {
    const config = createConfig()
    const docker = new FakeDocker(["first-worker", "second-worker"].map((id) => ({
      Id: id,
      Names: [`/${id}`],
      Labels: { "com.linksense.runner.instance": controllerInstanceKey(config) },
      State: "running",
    })))
    const stats = {
      readAt: "2026-08-05T08:00:00.000Z",
      cpuUsedCores: 0.5,
      memoryUsageBytes: 128 * 1024 * 1024,
      memoryLimitBytes: 1024 * 1024 * 1024,
      pidsCurrent: 18,
    }
    docker.resourceStats.set("first-worker", stats)
    docker.resourceStats.set("second-worker", { ...stats, cpuUsedCores: secondUsage })
    docker.cpuLimits.set("first-worker", 1)
    if (secondLimit !== undefined) docker.cpuLimits.set("second-worker", secondLimit)

    const provider = new DockerWorkerProvider(config, docker, pino({ level: "silent" }))

    await expect(provider.healthDetails(stats.readAt)).resolves.toMatchObject({
      docker_resource_usage: {
        services: [{
          key: "worker_pool",
          running_container_count: 2,
          cpu_used_cores: cores,
          cpu_limit_cores: limit,
          cpu_limit_status: status,
          cpu_limit_usage_percent: null,
          cpu_sampled_container_count: sampled,
          memory_percent: 12.5,
        }],
      },
    })
  })

  it("reads an updated CPU limit for the same container when the snapshot expires", async () => {
    const checkedAt = "2026-08-05T08:00:00.000Z"
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(checkedAt))
    try {
      const config = createConfig()
      const docker = new FakeDocker([{
        Id: "worker",
        Names: ["/worker"],
        Labels: { "com.linksense.runner.instance": controllerInstanceKey(config) },
        State: "running",
      }])
      docker.resourceStats.set("worker", {
        readAt: checkedAt,
        cpuUsedCores: 0.5,
        memoryUsageBytes: null,
        memoryLimitBytes: null,
        pidsCurrent: null,
      })
      docker.cpuLimits.set("worker", 1)
      const provider = new DockerWorkerProvider(config, docker, pino({ level: "silent" }))

      const first = await provider.healthDetails(checkedAt)
      expect(first).toMatchObject({
        docker_resource_usage: { services: [{ cpu_limit_cores: 1, cpu_limit_usage_percent: 50 }] },
      })
      docker.cpuLimits.set("worker", 0.5)
      const cached = await provider.healthDetails(checkedAt)
      expect(cached.docker_resource_usage).toEqual(first.docker_resource_usage)

      const refreshedAt = "2026-08-05T08:01:01.000Z"
      now.mockReturnValue(Date.parse(refreshedAt))
      await expect(provider.healthDetails(refreshedAt)).resolves.toMatchObject({
        docker_resource_usage: {
          checked_at: refreshedAt,
          services: [{ cpu_limit_cores: 0.5, cpu_limit_usage_percent: 100 }],
        },
      })
      expect(docker.inspectContainerCpuLimit).toHaveBeenCalledTimes(2)
    } finally {
      now.mockRestore()
    }
  })

  it("reports unavailable before the first task when the user data root is unsafe", async () => {
    const docker = new FakeDocker()
    const temporaryRoot = await mkdtemp(
      path.join(tmpdir(), "linksense-controller-root-"),
    )
    const actualRoot = path.join(temporaryRoot, "actual")
    const linkedRoot = path.join(temporaryRoot, "linked")
    await symlink(actualRoot, linkedRoot, "dir")
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_USER_DATA_ROOT: linkedRoot }),
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      { probeWorkerRuntime: async () => undefined },
    )

    try {
      const health = await manager.health()

      expect(health.statusCode).toBe(503)
      expect(docker.inspectNetwork).not.toHaveBeenCalled()
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true })
    }
  })

  it("refuses an owner directory symlink before creating a worker", async () => {
    const temporaryRoot = await mkdtemp(
      path.join(tmpdir(), "linksense-controller-owner-"),
    )
    const userDataRoot = path.join(temporaryRoot, "users")
    const outsideRoot = path.join(temporaryRoot, "outside")
    await Promise.all([mkdir(userDataRoot), mkdir(outsideRoot)])
    await symlink(outsideRoot, path.join(userDataRoot, ownerId), "dir")
    const docker = new FakeDocker()
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_USER_DATA_ROOT: userDataRoot }),
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        removeUserDirectories: async () => undefined,
        probeWorkerRuntime: async () => undefined,
      },
    )

    try {
      await manager.initialize()
      await expect(manager.prewarm(ownerId)).rejects.toThrow(
        "user data paths must be real directories",
      )
      expect(docker.createContainer).not.toHaveBeenCalled()
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true })
    }
  })

  it.each(["strict", "compatible"])("probes Codex in %s CPU mode without weakening other worker limits", async mode => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const modelCatalog: NonNullable<
      Parameters<typeof stateHealth>[0]["modelCatalog"]
    > = {
      models: [
        {
          id: "gpt-test",
          supported_reasoning_efforts: ["low", "medium"],
          default_reasoning_effort: "medium",
        },
      ],
    }
    transport.ready = {
      ...stateHealth({ modelCatalog }),
      available_ai_harnesses: ["codex", "pi", "dsh"],
    }
    const prepareUserDirectories = vi.fn(async (owner: string) => {
      void owner
    })
    const removeUserDirectories = vi.fn(async (owner: string) => {
      void owner
    })
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_CPU_QUOTA_MODE: mode }),
      docker,
      transport,
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories,
        removeUserDirectories,
      },
    )

    await manager.initialize()

    expect(docker.createContainer).toHaveBeenCalledTimes(1)
    const [containerName, spec] = docker.createContainer.mock.calls[0]!
    const probeOwnerId = prepareUserDirectories.mock.calls[0]?.[0]
    expect(probeOwnerId).toMatch(/^[0-9a-f-]{36}$/u)
    expect(containerName).toMatch(/^linksense-worker-probe-[0-9a-f]{32}$/u)
    expect(containerName).not.toBe(`linksense-worker-probe-${probeOwnerId}`)
    expect(spec.Labels["com.linksense.runner.probe"]).toBe("true")
    expect(spec.HostConfig).toMatchObject({
      ReadonlyRootfs: true,
      Init: true,
      CapDrop: ["ALL"],
      CapAdd: ["SETUID", "KILL", "DAC_OVERRIDE", "FOWNER", "CHOWN", "SETPCAP"],
      SecurityOpt: ["no-new-privileges:true"],
      Binds: [],
    })
    expect(spec.HostConfig.Memory).toBe(4_096 * 1024 * 1024)
    expect(spec.HostConfig.NanoCpus).toBe(mode === "compatible" ? 0 : 2_000_000_000)
    expect(spec.HostConfig).not.toHaveProperty("Privileged", true)
    expect(spec.HostConfig.MemorySwap).toBe(spec.HostConfig.Memory)
    expect(spec.HostConfig.PidsLimit).toBe(4_096)
    expect(spec.HostConfig.Tmpfs["/tmp"]).toContain("size=4096m")
    expect(spec.HostConfig.Tmpfs["/dev/shm"]).toContain("size=2048m")
    expect(spec.HostConfig.Mounts).toEqual([
      {
        Type: "bind",
        Source: `/srv/linksense/users/${probeOwnerId}/home`,
        Target: "/home/linksense",
        ReadOnly: false,
      },
      {
        Type: "bind",
        Source: `/srv/linksense/users/${probeOwnerId}/managed/agents`,
        Target: "/home/linksense/.agents",
        ReadOnly: true,
      },
      {
        Type: "bind",
        Source: `/srv/linksense/users/${probeOwnerId}/control`,
        Target: "/run/linksense-control",
        ReadOnly: false,
      },
    ])
    expect(transport.calls.map((call) => call.path)).toEqual(["/health/ready"])
    expect(docker.stopContainer).toHaveBeenCalledWith("container-1")
    expect(docker.removeContainer).toHaveBeenCalledWith("container-1")
    expect(removeUserDirectories).toHaveBeenCalledWith(probeOwnerId)
    expect(manager.getModelCatalog()).toEqual(modelCatalog)

    const health = await manager.health()
    expect(health.statusCode).toBe(200)
    expect(health.body).toMatchObject({
      status: "available",
      available_ai_harnesses: ["codex", "pi", "dsh"],
      codex_app_server: {
        status: "available",
        reason_code: null,
        cached: true,
      },
    })
  })

  it("fails immediately when the startup probe container exits before readiness", async () => {
    const docker = new FakeDocker()
    docker.containerRunning = false
    const transport = new FakeTransport()
    transport.readyStatusCode = 503
    const removeUserDirectories = vi.fn(async (owner: string) => {
      void owner
    })
    const manager = createDockerWorkerManager(
      createConfig(),
      docker,
      transport,
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        removeUserDirectories,
      },
    )

    await expect(manager.initialize()).rejects.toThrow(
      "worker exited before readiness",
    )

    expect(docker.inspectContainerRunning).toHaveBeenCalledTimes(2)
    expect(docker.removeContainer).toHaveBeenCalledWith("container-1")
    expect(removeUserDirectories).toHaveBeenCalledWith(
      "00000000-0000-7000-8000-000000000000",
    )
  })

  it("requires verified packages on startup, preparation and promotion while preserving the built-in AI SDK", async () => {
    const current = { version: "1.2.3", components: AI_HARNESS_VERSIONS }
    const transport = new FakeTransport()
    transport.ready = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: ["pi"] }
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: ["pi", "ai-sdk"] }
    const packages = { open: vi.fn(), ensure: vi.fn(), installed: vi.fn().mockResolvedValue([]), close: vi.fn() }
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_AGENT_PACKAGES: "true" }), new FakeDocker(), transport, pino({ level: "silent" }),
      { assertUserDataRoot: async () => undefined, prepareUserDirectories: async () => undefined,
        removeUserDirectories: async () => undefined, packages },
    )
    manager.configureRuntimeImages({ image: "test", revision: "1" }, undefined, current)
    await manager.initialize()
    try {
      expect(packages.open).toHaveBeenCalledExactlyOnceWith(current)
      expect(transport.calls.map(call => call.path)).toEqual(["/health/ready"])
      expect((await manager.health()).body.available_ai_harnesses).toEqual([])
      expect((await manager.health({ includeAiHarnesses: true })).body.available_ai_harnesses).toEqual(["ai-sdk"])
      expect(packages.installed).toHaveBeenCalledWith(current, { onInvalid: expect.any(Function) })
      expect(transport.calls.at(-1)?.path).toBe("/health/ready?ai_harness=ai-sdk")
      expect(manager.prepareAgentPackage("ai-sdk", true)).toEqual({ status: "ready" })
      expect(manager.prepareAgentPackage("pi", true)).toMatchObject({ status: "preparing" })
      await vi.waitFor(() => expect(manager.prepareAgentPackage("pi", false)).toEqual({
        status: "failed", error: "verification_failed",
      }))
      expect(transport.calls.map(call => call.path)).not.toContain("/health/ready?ai_harness=pi")
      const next = { ...current, version: "1.2.4" }
      transport.harnessAvailability = { ...stateHealth({}), runtime_version: next, available_ai_harnesses: ["pi", "ai-sdk"] }
      await manager.verifyRuntimeImage({ image: "candidate", revision: "2" }, next)
      manager.configureRuntimeImages({ image: "candidate", revision: "2" }, undefined, next)
      expect(packages.installed).toHaveBeenCalledWith(next)
      expect((await manager.health({ includeAiHarnesses: true })).body.available_ai_harnesses).toEqual(["ai-sdk"])
      const previous = agentRuntimeVersionSchema.parse(JSON.parse(JSON.stringify(
        { ...current, version: "1.2.2" }, (key, value) => key === "ai-sdk" ? undefined : value,
      )))
      transport.harnessAvailability = { ...stateHealth({}), runtime_version: previous, available_ai_harnesses: ["ai-sdk"] }
      const rollback = { image: "rollback", revision: "3" }
      await manager.verifyRuntimeImage(rollback, previous)
      manager.configureRuntimeImages(rollback, undefined, previous)
      expect((await manager.health({ includeAiHarnesses: true })).body.available_ai_harnesses).toEqual([])
      const route = "/conversations/01900000-0000-7000-8000-000000000021/turns/durable/recover"
      await expect(manager.request(ownerId, route, "POST", undefined, undefined, undefined, undefined, undefined, "ai-sdk"))
        .rejects.toThrow("Agent is unavailable in this runtime")
      expect(transport.calls.map(call => call.path)).not.toContain(route)
    } finally {
      await manager.shutdown(false)
    }
  })

  it("starts without any Agent and checks only the requested runtime without losing available peers", async () => {
    const transport = new FakeTransport()
    const manager = createDockerWorkerManager(createConfig(), new FakeDocker(), transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined, prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined,
    })
    await manager.initialize()
    expect((await manager.health()).body).toMatchObject({
      status: "available", available_ai_harnesses: [],
      codex_app_server: { status: "unavailable", reason_code: "CODEX_APP_SERVER_NOT_PROBED", cached: false },
    })
    transport.harnessAvailability = { ...stateHealth({}), available_ai_harnesses: ["pi"] }
    expect((await manager.health({ aiHarness: "pi" })).body.available_ai_harnesses).toEqual(["pi"])
    transport.harnessAvailability = { ...stateHealth({}), available_ai_harnesses: [] }
    expect((await manager.health({ aiHarness: "codex" })).body).toMatchObject({
      status: "available", available_ai_harnesses: ["pi"],
      codex_app_server: { status: "unavailable", reason_code: "CODEX_APP_SERVER_HANDSHAKE_FAILED", cached: true },
    })
    expect(transport.calls.map(call => call.path)).toEqual([
      "/health/ready", "/health/ready?ai_harness=pi", "/health/ready?ai_harness=codex",
    ])
    expect((await manager.health({ aiHarness: "pi" })).body.available_ai_harnesses).toEqual([])
  })

  it("does not fetch Agents on discovery and advertises Pi only after the installed package passes a worker probe", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const current = { version: "1.2.3", components: AI_HARNESS_VERSIONS }
    transport.ready = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: [] }
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: [] }
    const packages = { open: vi.fn(), ensure: vi.fn(), installed: vi.fn().mockResolvedValue([]), close: vi.fn() }
    const manager = createDockerWorkerManager(createConfig({ LINKSENSE_AGENT_PACKAGES: "true" }), docker, transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined, prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined, packages,
    })
    manager.configureRuntimeImages({ image: "test", revision: "1" }, undefined, current)
    await manager.initialize()
    expect(transport.calls.map(call => call.path)).toEqual(["/health/ready"])
    expect(packages.installed).not.toHaveBeenCalled()
    const status = () => manager.health({ includeAiHarnesses: true })
    expect((await status()).body).toMatchObject({ available_ai_harnesses: [], downloadable_ai_harnesses: ["codex", "pi", "dsh", "claude"] })
    expect(transport.calls.at(-1)?.path).toBe("/health/ready?ai_harness=ai-sdk")
    expect(manager.prepareAgentPackage("ai-sdk", true)).toEqual({ status: "failed", error: "download_failed" })
    expect(packages.ensure).not.toHaveBeenCalled()
    expect(manager.prepareAgentPackage("pi", true)).toMatchObject({ status: "preparing" })
    await vi.waitFor(() => expect(manager.prepareAgentPackage("pi", false)).toEqual({ status: "failed", error: "verification_failed" }))
    expect((await status()).body.available_ai_harnesses).toEqual([])
    packages.ensure.mockRejectedValueOnce(new InvalidRuntimeSignature())
    expect(manager.prepareAgentPackage("dsh", true)).toMatchObject({ status: "preparing" })
    await vi.waitFor(() => expect(manager.prepareAgentPackage("dsh", false)).toEqual({ status: "failed", error: "invalid_signature" }))
    packages.installed.mockResolvedValue(["pi"])
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: ["pi"] }
    expect(manager.prepareAgentPackage("pi", true)).toMatchObject({ status: "preparing" })
    expect(manager.prepareAgentPackage("pi", true)).toMatchObject({ status: "preparing" })
    await vi.waitFor(() => expect(manager.prepareAgentPackage("pi", false)).toEqual({ status: "ready" }))
    expect(transport.calls.at(-1)?.path).toBe("/health/ready?ai_harness=pi")
    expect(packages.ensure).toHaveBeenCalledTimes(3)
    expect(packages.ensure).toHaveBeenCalledWith(current, "pi", expect.any(Function))
    expect((await status()).body).toMatchObject({ available_ai_harnesses: ["pi"], downloadable_ai_harnesses: ["codex", "dsh", "claude"] })
    const next = { ...current, version: "1.2.4" }
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: next, available_ai_harnesses: ["pi"] }
    await manager.verifyRuntimeImage({ image: "candidate", revision: "2" }, next)
    expect(packages.ensure).toHaveBeenCalledTimes(4)
    expect(packages.ensure).toHaveBeenLastCalledWith(next, "pi")
    expect(docker.createContainer.mock.calls.at(-1)?.[1].HostConfig.Mounts).toContainEqual(expect.objectContaining({
      Source: "/srv/linksense/users/.agent-runtime/packages/1.2.4-" + (process.arch === "arm64" ? "arm64" : "amd64"), ReadOnly: true,
    }))
  })

  it("reports byte progress while an Agent package is being prepared", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    const current = { version: "1.2.3", components: AI_HARNESS_VERSIONS }
    transport.ready = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: [] }
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: [] }
    let report: ((progress: AgentPackageDownloadProgress) => void) | undefined
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const packages = {
      open: vi.fn(),
      ensure: vi.fn((_runtime: unknown, _kind: string, onProgress?: (progress: AgentPackageDownloadProgress) => void) => {
        report = onProgress
        return pending
      }),
      installed: vi.fn().mockResolvedValue([]),
      close: vi.fn(),
    }
    const manager = createDockerWorkerManager(createConfig({ LINKSENSE_AGENT_PACKAGES: "true" }), docker, transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined, prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined, packages,
    })
    manager.configureRuntimeImages({ image: "test", revision: "1" }, undefined, current)
    await manager.initialize()

    expect(manager.prepareAgentPackage("pi", true)).toMatchObject({ status: "preparing", phase: "resolving" })
    await vi.waitFor(() => expect(report).toBeTypeOf("function"))
    report?.({
      phase: "downloading",
      downloaded_bytes: 1024,
      total_bytes: 4096,
      bytes_per_second: 512,
    })
    expect(manager.prepareAgentPackage("pi", false)).toEqual({
      status: "preparing",
      phase: "downloading",
      downloaded_bytes: 1024,
      total_bytes: 4096,
      bytes_per_second: 512,
    })

    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: ["pi"] }
    packages.installed.mockResolvedValue(["pi"])
    finish()
    await vi.waitFor(() => expect(manager.prepareAgentPackage("pi", false)).toEqual({ status: "ready" }))
  })

  it("dispatches built-in tasks without a package and prepares only the Agent of a restored task", async () => {
    const transport = new FakeTransport()
    const current = { version: "1.2.3", components: AI_HARNESS_VERSIONS }
    transport.ready = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: [] }
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: ["pi"] }
    const packages = { open: vi.fn(), ensure: vi.fn(), installed: vi.fn().mockResolvedValue([]), close: vi.fn() }
    const manager = createDockerWorkerManager(createConfig({ LINKSENSE_AGENT_PACKAGES: "true" }), new FakeDocker(), transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined, prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined, packages,
    })
    manager.configureRuntimeImages({ image: "test", revision: "1" }, undefined, current)
    await manager.initialize()
    const route = "/conversations/01900000-0000-7000-8000-000000000021/turns/start"
    const start = (kind: "ai-sdk" | "pi") =>
      manager.request(ownerId, route, "POST", Buffer.from("{}"), undefined, undefined, undefined, undefined, kind)
    expect((await start("ai-sdk")).statusCode).toBe(200)
    expect(packages.ensure).not.toHaveBeenCalled()
    const download = deferred<void>()
    packages.ensure.mockReturnValueOnce(download.promise)
    const starting = start("pi")
    await vi.waitFor(() => expect(packages.ensure).toHaveBeenCalledOnce())
    // The API lost the POST response while the restored Agent was being prepared.
    const receipt = route + "/01900000-0000-7000-8000-000000000022"
    const inspect = manager.request(ownerId, receipt, "GET")
    const seal = manager.request(ownerId, receipt + "/seal", "POST")
    const interrupt = receipt + "/interrupt"
    await manager.request(ownerId, interrupt, "POST")
    const peer = "/conversations/01900000-0000-7000-8000-000000000023/turns/start"
    await manager.request(ownerId, peer, "POST", Buffer.from("{}"), undefined, undefined, undefined, undefined, "ai-sdk")
    packages.installed.mockResolvedValue(["pi"])
    download.resolve()
    const [started] = await Promise.all([starting, inspect, seal])
    expect(started.statusCode).toBe(200)
    expect(transport.calls.filter(call => call.path.includes("/turns/start")).map(call => call.path))
      .toEqual([route, interrupt, peer, route, receipt, receipt + "/seal"])
    expect(packages.ensure).toHaveBeenCalledExactlyOnceWith(current, "pi", expect.any(Function))
    expect(transport.calls.filter(call => call.path.includes("ai_harness")).map(call => call.path))
      .toEqual(["/health/ready?ai_harness=pi"])
  })

  it.each(["prepare", "recover"])("prepares only the selected Agent on the first durable %s and forwards its lease", async action => {
    const transport = new FakeTransport()
    const current = { version: "1.2.3", components: AI_HARNESS_VERSIONS }
    transport.ready = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: [] }
    transport.harnessAvailability = { ...stateHealth({}), runtime_version: current, available_ai_harnesses: ["pi"] }
    const packages = { open: vi.fn(), ensure: vi.fn(), installed: vi.fn().mockResolvedValue(["pi"]), close: vi.fn() }
    const manager = createDockerWorkerManager(createConfig({ LINKSENSE_AGENT_PACKAGES: "true" }), new FakeDocker(), transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined, prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined, packages,
    })
    manager.configureRuntimeImages({ image: "test", revision: "1" }, undefined, current)
    await manager.initialize()
    const route = "/conversations/01900000-0000-7000-8000-000000000021/turns/durable/"
    const fence = { ownerInstanceId: "01900000-0000-7000-8000-000000000022", ownerLeaseEpoch: 7 }
    const request = (path: string, method: string) =>
      manager.request(ownerId, path, method, undefined, undefined, undefined, undefined, undefined, "pi", fence)
    await request(route + "release", "POST")
    await request("/files", "GET")
    await request("/health/state", "GET")
    expect(packages.ensure).not.toHaveBeenCalled()
    expect((await request(route + action, "POST")).statusCode).toBe(200)
    expect(packages.ensure).toHaveBeenCalledExactlyOnceWith(current, "pi", expect.any(Function))
    expect(transport.calls.filter(call => call.path.includes("ai_harness")).map(call => call.path))
      .toEqual(["/health/ready?ai_harness=pi"])
    expect(transport.calls.at(-1)).toMatchObject({
      path: route + action,
      headers: {
        [runtimeAiHarnessHeader]: "pi",
        [runtimeBindingOwnerHeader]: fence.ownerInstanceId,
        [runtimeBindingEpochHeader]: "7",
      },
    })
    // A cached successful probe does not authorize a subsequently damaged package.
    packages.installed.mockResolvedValue([])
    packages.ensure.mockRejectedValueOnce(new InvalidRuntimeSignature())
    await expect(request(route + action, "POST")).rejects.toBeInstanceOf(InvalidRuntimeSignature)
    expect(transport.calls.filter(call => call.path === route + action)).toHaveLength(1)
    expect((await manager.health()).body.available_ai_harnesses).toEqual([])
  })

  it("shares discovery, then refreshes newly installed Agents after the cache expires", async () => {
    const docker = new FakeDocker()
    const transport = new FakeTransport()
    transport.ready = { ...stateHealth({}), available_ai_harnesses: ["codex"] }
    transport.harnessAvailability = { ...stateHealth({}), available_ai_harnesses: ["codex", "pi", "dsh"] }
    const removeUserDirectories = vi.fn(async () => undefined)
    const manager = createDockerWorkerManager(createConfig(), docker, transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined,
      prepareUserDirectories: async () => undefined,
      removeUserDirectories,
    })

    await manager.initialize()
    const baseline = await manager.health()
    expect(baseline.body).toMatchObject({ status: "available", available_ai_harnesses: ["codex"] })
    expect(docker.createContainer).toHaveBeenCalledTimes(1)

    const choices = () => manager.health({ includeAiHarnesses: true })
    for (const result of await Promise.all([choices(), choices()])) {
      expect(result.body).toMatchObject({ status: "available", available_ai_harnesses: ["codex", "pi", "dsh"] })
    }
    await expect(choices()).resolves.toMatchObject({ statusCode: 200 })
    expect(transport.calls.map(({ path }) => path)).toEqual(["/health/ready", "/health/ready?include_ai_harnesses=true"])
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
    expect(docker.removeContainer).toHaveBeenCalledTimes(2)
    expect(removeUserDirectories).toHaveBeenCalledTimes(2)

    transport.harnessAvailability = { ...stateHealth({}), available_ai_harnesses: ["pi", "claude"] }
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000)
    try {
      await manager.health()
      expect(docker.createContainer).toHaveBeenCalledTimes(2)
      await expect(choices()).resolves.toMatchObject({ body: { available_ai_harnesses: ["pi", "claude"] } })
      expect(docker.createContainer).toHaveBeenCalledTimes(3)
    } finally {
      clock.mockRestore()
    }
  })

  it("does not adopt a stale probe label or delete its non-reserved owner data", async () => {
    const probeOwnerId = "01900000-0000-7000-8000-000000000099"
    const config = createConfig()
    const storageKey = ownerStorageKey(probeOwnerId, secret)
    const docker = new FakeDocker([
      {
        Id: "stale-probe",
        Names: [`/linksense-worker-probe-${probeOwnerId}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": probeOwnerId,
          "com.linksense.runner.contract": workerContractKey(config),
          "com.linksense.runner.instance": controllerInstanceKey(config),
          "com.linksense.runner.probe": "true",
        },
        State: "running",
      },
    ])
    const removeUserDirectories = vi.fn(async (owner: string) => {
      void owner
    })
    const manager = createManager(docker, new FakeTransport(), {
      removeUserDirectories,
    })

    await manager.initialize()

    expect(docker.stopContainer).toHaveBeenCalledWith("stale-probe")
    expect(docker.removeContainer).toHaveBeenCalledWith("stale-probe")
    expect(removeUserDirectories).not.toHaveBeenCalled()
    expect(docker.createContainer).not.toHaveBeenCalled()
  })

  it("keeps a foreign startup probe while creating the current instance probe", async () => {
    const config = createConfig()
    const probeOwnerId = "00000000-0000-7000-8000-000000000000"
    const storageKey = ownerStorageKey(probeOwnerId, secret)
    const docker = new FakeDocker([
      {
        Id: "foreign-startup-probe",
        Names: [`/linksense-worker-probe-${probeOwnerId}`],
        Labels: {
          "com.linksense.runner.managed": "true",
          "com.linksense.runner.storage-key": storageKey,
          "com.linksense.runner.owner-id": probeOwnerId,
          "com.linksense.runner.contract": workerContractKey(config),
          "com.linksense.runner.instance": "previous-storage-domain",
          "com.linksense.runner.probe": "true",
        },
        State: "running",
      },
    ])
    const manager = createDockerWorkerManager(
      config,
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        removeUserDirectories: async () => undefined,
      },
    )

    await manager.initialize()

    expect(docker.stopContainer).not.toHaveBeenCalledWith(
      "foreign-startup-probe",
    )
    expect(docker.removeContainer).not.toHaveBeenCalledWith(
      "foreign-startup-probe",
    )
    const [containerName] = docker.createContainer.mock.calls[0]!
    expect(containerName).toMatch(/^linksense-worker-probe-[0-9a-f]{32}$/u)
    expect(containerName).not.toBe(`linksense-worker-probe-${probeOwnerId}`)
    expect(containerName.length).toBeLessThanOrEqual(63)
  })

  it("keeps readiness unavailable when the startup Worker probe fails", async () => {
    const docker = new FakeDocker()
    const probeWorkerRuntime = vi.fn(async () => {
      throw new Error("Worker initialize failed")
    })
    const manager = createManager(docker, new FakeTransport(), {
      probeWorkerRuntime,
    })

    await expect(manager.initialize()).rejects.toThrow("Worker initialize failed")
    const health = await manager.health()

    expect(probeWorkerRuntime).toHaveBeenCalledTimes(1)
    expect(health.statusCode).toBe(503)
    expect(health.body).toMatchObject({
      status: "unavailable",
      codex_app_server: {
        status: "unavailable",
        reason_code: "CODEX_APP_SERVER_HANDSHAKE_FAILED",
        cached: false,
      },
    })
  })

  it("does not report the cached startup probe as available when infrastructure is lost", async () => {
    const docker = new FakeDocker()
    const manager = createManager(docker, new FakeTransport())
    await manager.initialize()
    docker.inspectImage.mockRejectedValueOnce(new Error("image unavailable"))

    const health = await manager.health()

    expect(health.statusCode).toBe(503)
    expect(health.body).toMatchObject({
      codex_app_server: {
        status: "unavailable",
        reason_code: "CODEX_APP_SERVER_HANDSHAKE_FAILED",
        cached: false,
      },
    })
  })

  it("fails before the startup probe when the configured managed volume is unavailable", async () => {
    const docker = new FakeDocker()
    docker.inspectVolume.mockRejectedValueOnce(new Error("volume unavailable"))
    const manager = createDockerWorkerManager(
      createConfig({ LINKSENSE_USER_DATA_VOLUME: "linksense-user-data" }),
      docker,
      new FakeTransport(),
      pino({ level: "silent" }),
      {
        assertUserDataRoot: async () => undefined,
        repairExistingUserDirectories: async () => undefined,
        probeWorkerRuntime: async () => undefined,
      },
    )

    await expect(manager.initialize()).rejects.toThrow("volume unavailable")

    expect(docker.inspectVolume).toHaveBeenCalledWith("linksense-user-data")
    expect(docker.createContainer).not.toHaveBeenCalled()
  })
})

describe("Agent Runtime worker cutover", () => {
  const original = { image: "registry.example/worker@sha256:" + "1".repeat(64), revision: "sha256:" + "1".repeat(64) }
  const candidate = { image: "registry.example/worker@sha256:" + "2".repeat(64), revision: "sha256:" + "2".repeat(64) }
  const expected = { version: "1.2.3", components: AI_HARNESS_VERSIONS }
  const anotherOwner = "01900000-0000-7000-8000-000000000003"
  const candidateCatalog = {
    models: [{ id: "new", supported_reasoning_efforts: ["low" as const], default_reasoning_effort: "low" as const }],
  }
  const ready = {
    ...stateHealth({ modelCatalog: candidateCatalog }),
    available_ai_harnesses: ["codex", "pi", "dsh", "claude", "ai-sdk"],
    runtime_version: expected,
  }

  function fixture(containers: DockerContainerSummary[] = []) {
    const docker = new FakeDocker(containers)
    const transport = new FakeTransport()
    const manager = createDockerWorkerManager(createConfig(), docker, transport, pino({ level: "silent" }), {
      assertUserDataRoot: async () => undefined,
      prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined,
    })
    manager.configureRuntimeImages(original)
    return { manager, docker, transport }
  }

  it("checks all harnesses in an isolated candidate before switching the catalog or serving users", async () => {
    const { manager, docker, transport } = fixture()
    transport.harnessAvailability = ready
    await manager.initialize()
    await manager.verifyRuntimeImage(candidate, expected)
    expect(manager.getModelCatalog()).toBeUndefined()
    expect(docker.createContainer.mock.calls[1]?.[1]).toMatchObject({
      Image: candidate.image,
      Labels: { "com.linksense.runner.probe": "true" },
    })
    expect(transport.calls.at(-1)?.path).toBe("/health/ready?include_ai_harnesses=true")
    expect(docker.removeContainer).toHaveBeenCalledWith("container-2")
    await manager.prewarm(ownerId)
    expect(docker.createContainer.mock.calls[2]?.[1].Image).toBe(original.image)
    manager.configureRuntimeImages(candidate, original)
    expect(manager.getModelCatalog()).toEqual(candidateCatalog)
    const { body } = await manager.health({ includeAiHarnesses: true })
    expect(body.available_ai_harnesses).toEqual(ready.available_ai_harnesses)
    expect(docker.inspectImage).toHaveBeenLastCalledWith(candidate.image)
    await manager.prewarm(anotherOwner)
    expect(docker.createContainer.mock.calls.map(([, body]) => body.Image)).toEqual([
      original.image, candidate.image, original.image, candidate.image,
    ])
  })

  it("serializes the settings probe with verification and keeps readiness available during candidate removal", async () => {
    const { manager, docker, transport } = fixture()
    transport.harnessAvailability = ready
    await manager.initialize()
    const removing = deferred<void>()
    const finish = deferred<undefined>()
    docker.removeContainer.mockImplementationOnce(async () => {
      removing.resolve()
      return finish.promise
    })
    const verify = manager.verifyRuntimeImage(candidate, expected)
    await removing.promise
    const settings = manager.health({ includeAiHarnesses: true })
    const health = await manager.health()
    expect(docker.createContainer).toHaveBeenCalledTimes(2)
    finish.resolve(undefined)
    await verify
    await settings
    expect(health.statusCode).toBe(200)
    expect(docker.createContainer.mock.calls.map(([, body]) => body.Image)).toEqual([
      original.image, candidate.image, original.image,
    ])
  })

  it("rechecks the installed version on restart before accepting a runtime", async () => {
    const { manager, docker, transport } = fixture()
    transport.ready = { ...ready, runtime_version: { ...expected, version: "0.0.1" } }
    manager.configureRuntimeImages(candidate, original, expected)
    await expect(manager.initialize()).rejects.toThrow("does not match")
    expect(docker.removeContainer).toHaveBeenCalledWith("container-1")
  })

  it("checks the signed version of a previously promoted Worker that reports it only on full discovery", async () => {
    const { manager, transport } = fixture()
    transport.ready = stateHealth({})
    transport.harnessAvailability = ready
    manager.configureRuntimeImages(candidate, original, expected)
    await manager.initialize()
    expect(transport.calls.map(call => call.path)).toEqual(["/health/ready", "/health/ready?include_ai_harnesses=true"])
    await expect(manager.health({ aiHarness: "pi" })).resolves.toMatchObject({
      body: { status: "available", available_ai_harnesses: expect.arrayContaining(["pi"]) },
    })
    transport.harnessAvailability = { ...ready, runtime_version: { ...expected, version: "0.0.1" } }
    await expect(manager.initialize()).rejects.toThrow("does not match")
  })

  it.each([
    { runtime_version: undefined },
    { runtime_version: { ...expected, version: "1.2.2" } },
    { runtime_version: { ...expected, components: { ...expected.components, specification: "1.3.0" } } },
    { available_ai_harnesses: ["codex", "pi"] },
    { turn_start_contract_version: "unexpected" },
    { status: "unavailable" },
  ])("rejects an incompatible runtime and keeps using the original image (%j)", async (override) => {
    const { manager, docker, transport } = fixture()
    transport.harnessAvailability = { ...ready, ...override }
    await manager.initialize()
    await expect(manager.verifyRuntimeImage(candidate, expected)).rejects.toThrow()
    expect(docker.removeContainer).toHaveBeenCalledWith("container-2")
    expect(manager.getModelCatalog()).toBeUndefined()
    await manager.prewarm(ownerId)
    expect(docker.createContainer.mock.calls[2]?.[1].Image).toBe(original.image)
  })

  it("keeps an occupied worker, drains at idle, and adopts the new image once for concurrent requests", async () => {
    const { manager, docker, transport } = fixture()
    await manager.prewarm(ownerId)
    manager.configureRuntimeImages(candidate, original)
    for (const busy of [
      { running_turns: 1 }, { app_server_processes: 1 }, { user_processes: 1 }, { status: "unavailable" },
    ]) {
      transport.state = { ...stateHealth({}), ...busy }
      expect(await manager.drainRuntimeWorkers()).toBe(1)
    }
    transport.failNextStateRequest = true
    expect(await manager.drainRuntimeWorkers()).toBe(1)
    await manager.request(ownerId, "/conversations/one/runtime", "GET")
    expect(docker.createContainer).toHaveBeenCalledOnce()
    expect(docker.stopContainer).not.toHaveBeenCalled()
    transport.state = stateHealth({})
    expect(await manager.drainRuntimeWorkers()).toBe(0)
    expect(docker.removeContainer).toHaveBeenCalledWith("container-1")
    await Promise.all([manager.prewarm(ownerId), manager.prewarm(ownerId)])
    expect(docker.createContainer.mock.calls.map(([, body]) => body.Image)).toEqual([original.image, candidate.image])
    expect(await manager.drainRuntimeWorkers()).toBe(0)
    expect(docker.removeContainer).toHaveBeenCalledOnce()
  })

  it("counts in-flight old acquisitions and preserves the owner when a turn begins during a drain", async () => {
    const { manager, docker, transport } = fixture()
    const started = deferred<void>()
    const wait = deferred<void>()
    transport.nextStateRequestStarted = started.resolve
    transport.nextStateRequestGate = wait.promise
    const acquiring = manager.prewarm(ownerId)
    await started.promise
    manager.configureRuntimeImages(candidate, original)
    expect(await manager.drainRuntimeWorkers()).toBe(1)
    wait.resolve()
    await acquiring
    const turnStarted = deferred<void>()
    const finishTurn = deferred<void>()
    transport.nextApplicationRequestStarted = turnStarted.resolve
    transport.nextApplicationRequestGate = finishTurn.promise
    const turn = manager.request(ownerId, "/conversations/one/turn", "POST")
    await turnStarted.promise
    expect(await manager.drainRuntimeWorkers()).toBe(1)
    expect(docker.stopContainer).not.toHaveBeenCalled()
    finishTurn.resolve()
    await turn
    expect(await manager.drainRuntimeWorkers()).toBe(0)
  })

  it("keeps the controller ready while an idle old worker is being retired", async () => {
    const { manager, docker } = fixture()
    await manager.initialize()
    await manager.prewarm(ownerId)
    manager.configureRuntimeImages(candidate, original)
    const removing = deferred<void>()
    const finish = deferred<undefined>()
    docker.removeContainer.mockImplementationOnce(async () => {
      removing.resolve()
      return finish.promise
    })
    const drain = manager.drainRuntimeWorkers()
    await removing.promise
    const health = await manager.health()
    finish.resolve(undefined)
    expect(await drain).toBe(0)
    expect(health.statusCode).toBe(200)
  })

  it("rejects an idle snapshot if a request came and went while it was in flight", async () => {
    const { manager, docker, transport } = fixture()
    await manager.prewarm(ownerId)
    manager.configureRuntimeImages(candidate, original)
    const started = deferred<void>()
    const wait = deferred<void>()
    transport.nextStateRequestStarted = started.resolve
    transport.nextStateRequestGate = wait.promise
    const drain = manager.drainRuntimeWorkers()
    await started.promise
    await manager.request(ownerId, "/conversations/one/turn", "POST")
    wait.resolve()
    expect(await drain).toBe(1)
    expect(docker.stopContainer).not.toHaveBeenCalled()
  })

  it("re-adopts only the signed previous revision during a restart and switches at idle", async () => {
    const first = fixture()
    await first.manager.prewarm(ownerId)
    const [name, spec] = first.docker.createContainer.mock.calls[0]!
    const containers = [{ Id: "persisted", Names: ["/" + name], Labels: spec.Labels, State: "running" }]
    const { manager, docker, transport } = fixture(containers)
    manager.configureRuntimeImages(candidate, { ...original, image: "mirror.example/worker@" + original.revision })
    transport.state = stateHealth({ runningTurns: 1 })
    await manager.initialize()
    await manager.prewarm(ownerId)
    expect(docker.createContainer).toHaveBeenCalledOnce()
    expect(await manager.drainRuntimeWorkers()).toBe(1)
    expect(docker.stopContainer).not.toHaveBeenCalledWith("persisted")
    transport.state = stateHealth({})
    expect(await manager.drainRuntimeWorkers()).toBe(0)
    expect(docker.removeContainer).toHaveBeenCalledWith("persisted")
    await manager.prewarm(ownerId)
    expect(docker.createContainer.mock.calls.at(-1)?.[1].Image).toBe(candidate.image)
    const unrelated = fixture(containers)
    unrelated.manager.configureRuntimeImages(candidate)
    await unrelated.manager.initialize()
    expect(unrelated.docker.removeContainer).toHaveBeenCalledWith("persisted")
  })

  it("leaves compatible workers in place if discovery is ambiguous or the state contract cannot be verified", async () => {
    const first = fixture()
    await first.manager.prewarm(ownerId)
    const [name, spec] = first.docker.createContainer.mock.calls[0]!
    const running = { Id: "persisted", Names: ["/" + name], Labels: spec.Labels, State: "running" }
    const duplicated = fixture([running, { ...running, Id: "duplicate" }])
    duplicated.manager.configureRuntimeImages(candidate, original)
    await expect(duplicated.manager.initialize()).rejects.toThrow("Multiple workers")
    expect(duplicated.docker.stopContainer).not.toHaveBeenCalled()
    expect(duplicated.docker.removeContainer).not.toHaveBeenCalled()
    const unconfirmed = fixture([running])
    unconfirmed.manager.configureRuntimeImages(candidate, original)
    unconfirmed.transport.state = { ...stateHealth({}), turn_start_contract_version: "bad" }
    await expect(unconfirmed.manager.initialize()).rejects.toThrow("contract version mismatch")
    expect(unconfirmed.docker.stopContainer).not.toHaveBeenCalled()
    expect(unconfirmed.docker.removeContainer).not.toHaveBeenCalled()
  })
})

describe("dynamic worker container contract", () => {
  it("rejects a non-UUID owner before resolving any storage path", () => {
    const config = createConfig()

    expect(() =>
      buildWorkerContainerSpec(config, "../other-user", "storage-key"),
    ).toThrow()
  })

  it("keeps owner-scoped bind mounts when no managed volume is configured", () => {
    const config = createConfig()
    const storageKey = ownerStorageKey(ownerId, secret)
    const spec = buildWorkerContainerSpec(
      config,
      ownerId,
      storageKey,
      undefined,
      {
        LINK_SENSE_API_KEY: "provider-key",
        HTTPS_PROXY: "http://proxy.internal",
        DATABASE_URL: "postgresql://forbidden",
        MINIO_SECRET_KEY: "forbidden",
      },
    )

    expect(spec.User).toBe("0:1000")
    expect(spec.HostConfig).toMatchObject({
      ReadonlyRootfs: true,
      Init: true,
      CapDrop: ["ALL"],
      CapAdd: ["SETUID", "KILL", "DAC_OVERRIDE", "FOWNER", "CHOWN", "SETPCAP"],
      SecurityOpt: ["no-new-privileges:true"],
      Binds: [],
    })
    expect(spec.HostConfig).not.toHaveProperty("Privileged", true)
    expect(spec.HostConfig.Mounts).toEqual([
      {
        Type: "bind",
        Source: `/srv/linksense/users/${ownerId}/home`,
        Target: "/home/linksense",
        ReadOnly: false,
      },
      {
        Type: "bind",
        Source: `/srv/linksense/users/${ownerId}/managed/agents`,
        Target: "/home/linksense/.agents",
        ReadOnly: true,
      },
      {
        Type: "bind",
        Source: `/srv/linksense/users/${ownerId}/control`,
        Target: "/run/linksense-control",
        ReadOnly: false,
      },
    ])
    expect(spec.Env).toContain("CODEX_BIN=/opt/linksense/agents/codex/bin/codex")
    expect(spec.Env).toContain("HOME=/home/linksense")
    expect(spec.Env).toContain("UV_THREADPOOL_SIZE=32")
    expect(spec.Env).toContain("CODEX_HOME=/run/linksense-control/supervisor-codex")
    expect(spec.Env).toContain("LINKSENSE_USER_DATA_ROOT=/home/linksense")
    expect(spec.Env).not.toContain("LINK_SENSE_API_KEY=provider-key")
    expect(spec.Env).toContain("HTTPS_PROXY=http://proxy.internal")
    expect(spec.Env.join("\n")).not.toContain("DATABASE_URL")
    expect(spec.Env.join("\n")).not.toContain("MINIO_SECRET_KEY")
    expect(spec.Env.join("\n")).not.toContain(secret)
    expect(spec.Env).toContain(
      `LINKSENSE_RUNNER_SHARED_SECRET=${ownerWorkerSecret(ownerId, secret)}`,
    )
    expect(spec.Env).toContain(
      "LINKSENSE_CODEX_HOME_TEMPLATE=/opt/linksense/codex-home-template",
    )
    expect(spec.Env).toContain("LINKSENSE_PNPM_VERSION=12.25.1")
    expect(spec.Env).toContain("LINKSENSE_BROWSER_SESSION_LIMIT=2")
    expect(spec.Env).toContain("LINKSENSE_MANAGED_BROWSER_ENABLED=true")
    expect(spec.Env.some(value => /^LINKSENSE_(?:INSTALLED_)?AI_HARNESS=/u.test(value))).toBe(false)
    expect(spec.Env).toContain("LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS=200000")
    expect(spec.HostConfig.Tmpfs["/tmp"]).toBe(
      "rw,nosuid,nodev,noexec,size=4096m,uid=1000,gid=1000,mode=1777",
    )
    expect(spec.HostConfig.Tmpfs["/dev/shm"]).toBe(
      "rw,nosuid,nodev,noexec,size=2048m,uid=0,gid=0,mode=1777",
    )
    expect(spec.HostConfig.PidsLimit).toBe(4_096)
    expect(spec.Env).toContain(
      "LINKSENSE_PYTHON_PACKAGE_INDEX_URL=https://pypi.org/simple/",
    )
    expect(spec.Env).toContain(
      "LINKSENSE_NODE_PACKAGE_REGISTRY_URL=https://registry.npmjs.org/",
    )
    expect(spec.Labels["com.linksense.runner.contract"]).toBe(
      workerContractKey(config),
    )
    const rotatedSecretConfig = {
      ...config,
      LINKSENSE_RUNNER_SHARED_SECRET:
        "runner-rotated-555555555555555555555555",
    }
    expect(controllerInstanceKey(config)).toBe(
      controllerInstanceKey(rotatedSecretConfig),
    )
    expect(controllerInstanceKey(config)).not.toBe(
      controllerInstanceKey({
        ...config,
        LINKSENSE_USER_DATA_ROOT: "/srv/linksense/other-users",
      }),
    )
    expect(controllerInstanceKey(config)).not.toBe(
      controllerInstanceKey({
        ...config,
        LINKSENSE_USER_DATA_VOLUME: "linksense-user-data-next",
      }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_NODE_PACKAGE_REGISTRY_URL:
          "https://packages.example/npm/",
      }),
    )
    expect(workerContractKey(config)).toBe(
      workerContractKey({ ...config, LINKSENSE_CPU_QUOTA_MODE: undefined }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({ ...config, LINKSENSE_CPU_QUOTA_MODE: "compatible" }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_WORKER_IMAGE_REVISION: "sha256:new-worker-image",
      }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_WORKER_PIDS_LIMIT: 2_048,
      }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_WORKER_SHM_MB: 1_024,
      }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_BROWSER_SESSION_LIMIT: 4,
      }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_MANAGED_BROWSER_ENABLED: false,
      }),
    )
    expect(workerContractKey(config)).not.toBe(
      workerContractKey({
        ...config,
        LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS: 210_000,
      }),
    )
  })

  it("mounts only owner-scoped subpaths from the configured managed volume", () => {
    const config = createConfig({
      LINKSENSE_USER_DATA_VOLUME: "linksense-user-data",
    })
    const spec = buildWorkerContainerSpec(
      config,
      ownerId,
      ownerStorageKey(ownerId, secret),
    )

    expect(spec.HostConfig.Mounts).toEqual([
      {
        Type: "volume",
        Source: "linksense-user-data",
        Target: "/home/linksense",
        ReadOnly: false,
        VolumeOptions: { NoCopy: true, Subpath: `${ownerId}/home` },
      },
      {
        Type: "volume",
        Source: "linksense-user-data",
        Target: "/home/linksense/.agents",
        ReadOnly: true,
        VolumeOptions: {
          NoCopy: true,
          Subpath: `${ownerId}/managed/agents`,
        },
      },
      {
        Type: "volume",
        Source: "linksense-user-data",
        Target: "/run/linksense-control",
        ReadOnly: false,
        VolumeOptions: { NoCopy: true, Subpath: `${ownerId}/control` },
      },
    ])
    expect(
      spec.HostConfig.Mounts.every(
        (mount) =>
          mount.Type === "volume" &&
          mount.VolumeOptions?.NoCopy === true &&
          mount.VolumeOptions?.Subpath?.startsWith(`${ownerId}/`),
      ),
    ).toBe(true)
    expect(controllerInstanceKey(config)).not.toBe(
      controllerInstanceKey(createConfig()),
    )
    expect(controllerInstanceKey(config)).not.toBe(
      controllerInstanceKey({
        ...config,
        LINKSENSE_USER_DATA_VOLUME: "linksense-user-data-next",
      }),
    )
    expect(controllerInstanceKey(config)).toBe(
      controllerInstanceKey({
        ...config,
        LINKSENSE_USER_DATA_ROOT: "/srv/linksense/relocated-mountpoint",
      }),
    )
  })
})

class FakeDocker implements DockerEngine {
  readonly collectDiskUsage = vi.fn(async () => ({ status: "unavailable" as const, checked_at: null, total_bytes: null, refreshing: false, categories: [] }))
  readonly assertCompatible = vi.fn(async () => undefined)
  readonly inspectImage = vi.fn(async () => undefined)
  readonly inspectNetwork = vi.fn(async () => undefined)
  readonly inspectVolume = vi.fn(async () => undefined)
  readonly listManagedContainers = vi.fn(async () => this.containers)
  readonly listContainersByLabels = vi.fn(async (labels: string[]) =>
    labels.includes("com.docker.compose.project=linksense")
      ? this.composeContainers
      : [],
  )
  readonly inspectContainerRunning = vi.fn(async () => this.containerRunning)
  readonly inspectContainerByName = vi.fn<DockerEngine["inspectContainerByName"]>().mockResolvedValue(null)
  readonly inspectContainerResourceStats = vi.fn(async (id: string) => {
    const stats = this.resourceStats.get(id)
    if (!stats) throw new Error("missing resource stats")
    return stats
  })
  readonly inspectContainerCpuLimit = vi.fn(async (id: string) => {
    const limit = this.cpuLimits.get(id)
    if (limit === undefined) throw new Error("missing CPU limit")
    return limit
  })
  readonly createContainer = vi.fn(
    async (name: string, body: DockerContainerCreate) => {
      void name
      void body
      return { id: `container-${this.createContainer.mock.calls.length}`, statusCode: 201 }
    },
  )
  readonly startContainer = vi.fn(async () => 204)
  readonly stopContainer = vi.fn(async () => undefined)
  readonly removeContainer = vi.fn(async () => undefined)
  containerRunning = true
  readonly resourceStats = new Map<string, DockerContainerResourceStats>()
  readonly cpuLimits = new Map<string, number | null>()

  constructor(
    private readonly containers: DockerContainerSummary[] = [],
    private readonly composeContainers: DockerContainerSummary[] = [],
  ) {}
}

class FakeTransport implements WorkerTransport {
  readonly calls: Array<{
    path: string
    headers: Record<string, string>
  }> = []
  state: unknown = stateHealth({})
  ready: unknown = stateHealth({})
  harnessAvailability: unknown = undefined
  readyStatusCode = 200
  failNextApplicationRequest = false
  failNextStateRequest = false
  nextStateRequestStarted: (() => void) | undefined
  nextStateRequestGate: Promise<void> | undefined
  nextApplicationRequestStarted: (() => void) | undefined
  nextApplicationRequestGate: Promise<void> | undefined

  async request(
    _baseUrl: string,
    path: string,
    _method: string,
    headers: Record<string, string>,
  ): Promise<WorkerHttpResponse> {
    this.calls.push({ path, headers })
    if (path === "/health/state") {
      if (this.failNextStateRequest) {
        this.failNextStateRequest = false
        throw new Error("state unavailable")
      }
      this.nextStateRequestStarted?.()
      this.nextStateRequestStarted = undefined
      const stateGate = this.nextStateRequestGate
      this.nextStateRequestGate = undefined
      await stateGate
      return jsonResponse(this.state)
    }
    if (path === "/health/ready") {
      return jsonResponse(this.ready, this.readyStatusCode)
    }
    if (path === "/health/ready?include_ai_harnesses=true" || path.startsWith("/health/ready?ai_harness=")) {
      return jsonResponse(this.harnessAvailability)
    }
    if (this.failNextApplicationRequest) {
      this.failNextApplicationRequest = false
      throw new Error("worker unavailable")
    }
    this.nextApplicationRequestStarted?.()
    this.nextApplicationRequestStarted = undefined
    const applicationGate = this.nextApplicationRequestGate
    this.nextApplicationRequestGate = undefined
    await applicationGate
    return jsonResponse({ success: true })
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function createManager(
  docker: FakeDocker,
  transport: FakeTransport,
  options: {
    assertUserDataRoot?: () => Promise<void>
    prepareUserDirectories?: (ownerId: string) => Promise<void>
    assertManagedProjection?: (ownerId: string) => Promise<void>
    repairExistingUserDirectories?: () => Promise<void>
    removeUserDirectories?: (ownerId: string) => Promise<void>
    probeWorkerRuntime?: () => Promise<void>
  } = {},
  logger = pino({ level: "silent" }),
) {
  return createDockerWorkerManager(
    createConfig(),
    docker,
    transport,
    logger,
    {
      assertUserDataRoot: async () => undefined,
      prepareUserDirectories: async () => undefined,
      removeUserDirectories: async () => undefined,
      probeWorkerRuntime: async () => undefined,
      ...options,
    },
  )
}

function createDockerWorkerManager(
  config: ReturnType<typeof createConfig>,
  docker: DockerEngine,
  transport: WorkerTransport,
  logger: pino.Logger,
  options: ConstructorParameters<typeof WorkerManager>[4] = {},
): WorkerManager {
  const provider = new DockerWorkerProvider(config, docker, logger)
  provider.prepareOwnerFilesystem = async () => undefined
  return new WorkerManager(
    config,
    provider,
    transport,
    logger,
    options,
  )
}

function createConfig(overrides: NodeJS.ProcessEnv = {}) {
  return parseRunnerConfig({
    LINKSENSE_RUNNER_MODE: "controller",
    LINKSENSE_USER_DATA_ROOT: "/srv/linksense/users",
    LINKSENSE_RUNNER_SHARED_SECRET: secret,
    LINKSENSE_API_INTERNAL_URL: "http://api:4000",
    LINKSENSE_WORKER_IDLE_TTL_SECONDS: "1",
    ...overrides,
  })
}

function contractWithoutRuntimeLayout(
  config: ReturnType<typeof createConfig>,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "linksense-runner-worker-contract",
        config.LINKSENSE_PYTHON_PACKAGE_INDEX_URL,
        config.LINKSENSE_NODE_PACKAGE_REGISTRY_URL,
        config.LINKSENSE_WORKER_IMAGE_REVISION,
        config.LINKSENSE_WORKER_PIDS_LIMIT,
        config.LINKSENSE_WORKER_SHM_MB,
        config.LINKSENSE_BROWSER_SESSION_LIMIT,
        config.LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS,
      ]),
    )
    .digest("hex")
    .slice(0, 32)
}

function stateHealth(
  options: {
    runningTurns?: number
    appServerProcesses?: number
    modelCatalog?: {
      models: Array<{
        id: string
        supported_reasoning_efforts: Array<"low" | "medium">
        default_reasoning_effort: "low" | "medium"
      }>
    }
  },
) {
  const checkedAt = new Date().toISOString()
  return {
    turn_start_contract_version: TURN_START_CONTRACT_VERSION,
    status: "available",
    checked_at: checkedAt,
    workspace: {
      status: "available",
      reason_code: null,
      checked_at: checkedAt,
    },
    codex_home: {
      status: "available",
      reason_code: null,
      checked_at: checkedAt,
    },
    running_turns: options.runningTurns ?? 0,
    user_processes: 0,
    app_server_processes:
      options.appServerProcesses ?? options.runningTurns ?? 0,
    ...(options.modelCatalog ? { model_catalog: options.modelCatalog } : {}),
  }
}

function jsonResponse(body: unknown, statusCode = 200): WorkerHttpResponse {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify(body)),
  }
}
