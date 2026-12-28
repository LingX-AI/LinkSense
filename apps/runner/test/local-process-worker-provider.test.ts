import { EventEmitter } from "node:events"
import { AGENT_RUNTIME_VERSION } from "@linksense/ai-adapter/versions"
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import pino from "pino"
import { afterEach, describe, expect, it, vi } from "vitest"

import { parseRunnerConfig } from "../src/config.js"
import {
  LocalProcessWorkerProvider,
  type LocalWorkerProcess,
  type LocalProcessWorkerProviderOptions,
} from "../src/controller/local-process-worker-provider.js"
import type { WorkerOwnerPaths } from "../src/controller/worker-provider.js"
import { WorkerManager } from "../src/controller/worker-manager.js"
import { TURN_START_CONTRACT_VERSION } from "../src/turn-start-contract.js"
import type { WorkerTransport } from "../src/controller/worker-http-client.js"
import { WorkspaceManager } from "../src/workspace/workspace-manager.js"
import { managedProjectionProbeFileName, managedProjectionProbeContents } from "@linksense/shared"

const ownerId = "01900000-0000-7000-8000-000000000002"
const temporaryRoots: string[] = []
const temporaryProcessIds = new Set<number>()

afterEach(async () => {
  for (const pid of temporaryProcessIds) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // The provider already cleaned up the process.
    }
  }
  temporaryProcessIds.clear()
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { recursive: true, force: true }),
    ),
  )
})

describe("LocalProcessWorkerProvider", () => {
  it("prepares only DSH on demand and verifies it independently of Codex", async () => {
    const paths = await createOwnerPaths()
    const config = createConfig(paths.root)
    const logger = pino({ level: "silent" })
    const provider = new LocalProcessWorkerProvider(config, logger)
    provider.prepareHostDsh = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined)
    provider.prepareOwnerFilesystem = vi.fn()
    provider.acquire = vi.fn(async (input) => ({
      ...input, id: "test", endpoint: "localhost", state: "running" as const,
    }))
    provider.release = vi.fn()
    const directory = { status: "available", reason_code: null, checked_at: new Date().toISOString() }
    const request = vi.fn<WorkerTransport["request"]>(async (_, url) => ({
      statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({
        ...directory, workspace: directory, codex_home: directory,
        turn_start_contract_version: TURN_START_CONTRACT_VERSION,
        running_turns: 0, user_processes: 0, app_server_processes: 0,
        runtime_version: AGENT_RUNTIME_VERSION,
        available_ai_harnesses: url.endsWith("=dsh") ? ["dsh"] : url.includes("?") ? ["pi"] : [],
      })),
    }))
    const manager = new WorkerManager(config, provider, { request }, logger, {
      prepareUserDirectories: async () => undefined, removeUserDirectories: async () => undefined,
    })
    await manager.initialize()
    const settings = () => manager.health({ includeAiHarnesses: true })
    expect((await settings()).body).toMatchObject({ available_ai_harnesses: ["pi"], downloadable_ai_harnesses: ["dsh"] })
    expect(provider.prepareHostDsh).not.toHaveBeenCalled()
    expect(manager.prepareAgentPackage("codex", true).status).toBe("failed")
    expect(manager.prepareAgentPackage("dsh", true).status).toBe("preparing")
    await vi.waitFor(() => expect(manager.prepareAgentPackage("dsh", false).status).toBe("failed"))
    expect((await settings()).body.available_ai_harnesses).toEqual(["pi"])
    expect(manager.prepareAgentPackage("dsh", true).status).toBe("preparing")
    await vi.waitFor(() => expect(manager.prepareAgentPackage("dsh", false).status).toBe("ready"))
    expect(provider.prepareHostDsh).toHaveBeenCalledTimes(2)
    expect((await settings()).body.available_ai_harnesses).toEqual(["pi", "dsh"])
    expect(request.mock.calls.at(-1)?.[1]).toBe("/health/ready?ai_harness=dsh")
    await manager.shutdown(true)
  })

  it("starts a Windows host probe without POSIX ownership and reopens an existing task safely", async () => {
    const paths = await createOwnerPaths()
    const config = { ...createConfig(paths.root), LINKSENSE_EDITION: "core" as const }
    const logger = pino({ level: "silent" })
    const disconnect = vi.fn()
    const spawnWorker = vi.fn<NonNullable<LocalProcessWorkerProviderOptions["spawnWorker"]>>(() => {
      const child = fakeChild(41007)
      return Object.assign(child, { connected: true, disconnect() {
        disconnect()
        child.exitCode = 0
        child.emit("exit", 0, null)
      } })
    })
    const directory = { status: "available", reason_code: null, checked_at: new Date().toISOString() }
    const request = vi.fn(async () => ({
      statusCode: 200, headers: {}, body: Buffer.from(JSON.stringify({
        ...directory, workspace: directory, codex_home: directory,
        turn_start_contract_version: TURN_START_CONTRACT_VERSION,
        running_turns: 0, user_processes: 0, app_server_processes: 0,
      })),
    }))
    vi.stubGlobal("process", Object.create(process, {
      platform: { value: "win32" }, getuid: { value: undefined }, getgid: { value: undefined },
      geteuid: { value: undefined }, getegid: { value: undefined },
      env: { value: { ...process.env, NODE_ENV: "development", LINKSENSE_WORKER_PROVIDER: "local-process" } },
    }))
    try {
      const provider = new LocalProcessWorkerProvider(config, logger, {
        allocatePort: async () => 45130, spawnWorker,
        processEnvironment: { TEMP: paths.root, SystemRoot: "C:\\Windows", DATABASE_URL: "private" },
      })
      const manager = new WorkerManager(config, provider, { request }, logger)
      await manager.initialize()
      expect(provider.capabilities.workspaceIdentity).toBeNull()
      expect(request).toHaveBeenCalledWith(expect.any(String), "/health/ready", "GET", expect.anything(), undefined, expect.any(Number))
      expect(disconnect).toHaveBeenCalledOnce()
      const options = spawnWorker.mock.calls[0]?.[2]
      expect(options).toMatchObject({ detached: false, env: { TEMP: paths.root, SystemRoot: "C:\\Windows", USERPROFILE: options?.env.HOME } })
      expect(options?.env.LINKSENSE_EDITION).toBe("core")
      expect(options?.env).not.toHaveProperty("DATABASE_URL")
      const id = "01900000-0000-7000-8000-000000000011"
      const prepare = () => manager.request(ownerId, `/conversations/${id}/runtime`, "PUT")
      const result = await prepare()
      const generation = path.join(paths.control, "workspaces", id, "runtime-generation")
      await chmod(generation, 0o666)
      expect((await prepare()).body).toEqual(result.body)
      const workspace = new WorkspaceManager(paths.root)
      workspace.bindOwner(id, ownerId)
      expect((await workspace.ensureConversation(id)).runtimeGeneration).toBe((await readFile(generation, "utf8")).trim())
      const marker = path.join(paths.managedAgents, managedProjectionProbeFileName)
      await writeFile(marker, "corrupt")
      await expect(manager.prewarm(ownerId)).rejects.toThrow("marker contents")
      expect(spawnWorker).toHaveBeenCalledOnce()
      await writeFile(marker, managedProjectionProbeContents)
      const other = path.join(paths.root, "other-managed")
      await rename(paths.managed, other)
      await symlink(other, paths.managed, "junction")
      await expect(manager.prewarm(ownerId)).rejects.toThrow("real directories")
      await rm(paths.managed, { recursive: true })
      await rename(other, paths.managed)
      await manager.prewarm(ownerId)
      expect(await realpath(paths.homeAgentsMountpoint)).toBe(await realpath(paths.managedAgents))
      await manager.shutdown(true)
      expect(disconnect).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([
    ["request", "request"],
    ["readiness", "request"],
    ["request", "sweep"],
    ["shutdown", "shutdown"],
    ["request", "conversation-cleanup"],
  ])(
    "recovers through the controller after %s cleanup failure using %s",
    async (failurePath, recoveryPath) => {
      const paths = await createOwnerPaths()
      const child = fakeChild(41005)
      const replacement = fakeChild(41006)
      const spawnWorker = vi.fn().mockReturnValueOnce(child).mockReturnValueOnce(replacement)
      const terminateWorker = vi.fn()
        .mockRejectedValueOnce(new Error("cleanup unavailable"))
        .mockRejectedValueOnce(new Error("cleanup unavailable"))
        .mockResolvedValue(undefined)
      const config = createConfig(paths.root)
      const provider = new LocalProcessWorkerProvider(config, pino({ level: "silent" }), {
        allocatePort: async () => 45129,
        runnerEntry: "/repo/apps/runner/src/index.ts",
        spawnWorker,
        terminateWorker,
      })
      let failReadiness = failurePath === "readiness"
      let failRequest = failurePath === "request"
      const request = vi.fn<WorkerTransport["request"]>(async (_endpoint, requestPath) => {
        if ((failReadiness && requestPath === "/health/state") || (failRequest && !requestPath.startsWith("/health/"))) {
          failReadiness = false
          failRequest = false
          child.exitCode = 1
          child.emit("exit", 1, null)
          throw new Error("worker unavailable")
        }
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(JSON.stringify(requestPath.startsWith("/health/") ? {
            turn_start_contract_version: TURN_START_CONTRACT_VERSION,
            status: "available",
            checked_at: "2026-09-14T00:00:00.000Z",
            workspace: { status: "available", reason_code: null, checked_at: "2026-09-14T00:00:00.000Z" },
            codex_home: { status: "available", reason_code: null, checked_at: "2026-09-14T00:00:00.000Z" },
            running_turns: 0,
            user_processes: 0,
            app_server_processes: 0,
          } : { success: true })),
        }
      })
      const manager = new WorkerManager(config, provider, { request }, pino({ level: "silent" }), {
        assertUserDataRoot: async () => undefined,
        prepareUserDirectories: async () => undefined,
        probeWorkerRuntime: async () => undefined,
      })
      await manager.initialize()

      if (failurePath === "shutdown") {
        await manager.prewarm(ownerId)
        await expect(manager.stopAllWorkers()).rejects.toThrow("worker cleanup failed")
      } else {
        await expect(manager.request(ownerId, "/task", "POST")).rejects.toThrow()
      }
      const callsAfterFailure = request.mock.calls.length
      await expect(provider.hasWorkerForEnvironment(ownerId)).resolves.toBe(true)
      const retry = recoveryPath === "conversation-cleanup"
        ? manager.cleanupConversation(ownerId, "01900000-0000-7000-8000-000000000011")
        : manager.request(ownerId, "/task", "POST")
      await expect(retry).rejects.toThrow("cleanup unavailable")
      expect(request).toHaveBeenCalledTimes(callsAfterFailure)
      expect(spawnWorker).toHaveBeenCalledOnce()

      if (recoveryPath === "sweep") await manager.sweepIdleWorkers()
      if (recoveryPath === "shutdown") await manager.stopAllWorkers()
      await expect(manager.request(ownerId, "/task", "POST")).resolves.toMatchObject({ statusCode: 200 })
      expect(spawnWorker).toHaveBeenCalledTimes(2)
      expect(terminateWorker).toHaveBeenCalledTimes(3)
      expect(request.mock.calls.filter(([, requestPath]) => requestPath === "/task"))
        .toHaveLength(failurePath === "request" ? 2 : 1)
      await manager.shutdown(true)
      await expect(provider.hasWorkerForEnvironment(ownerId)).resolves.toBe(false)
    },
  )

  it("launches a complete worker child on loopback with a sanitized environment", async () => {
    const paths = await createOwnerPaths()
    const child = fakeChild(41001)
    const spawnWorker = vi.fn(
      (
        _command: string,
        _args: readonly string[],
        _options: {
          cwd: string
          detached: boolean
          env: NodeJS.ProcessEnv
          shell: false
          stdio: ["ignore", "inherit", "inherit", "ipc"]
        },
      ) => {
        void _command
        void _args
        void _options
        return child
      },
    )
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
      {
        allocatePort: async () => 45123,
        processEnvironment: {
          PATH: "/usr/bin",
          DATABASE_URL: "postgresql://must-not-leak",
        },
        runnerEntry: "/repo/apps/runner/src/index.ts",
        spawnWorker,
        terminateWorker: async () => undefined,
      },
    )

    await provider.initialize()
    const runtimeToolBin = path.join(
      paths.root,
      ".local-process-runtime-tools",
      "bin",
    )
    await provider.prepareOwnerFilesystem(paths)
    const worker = await provider.acquire({
      ownerId,
      storageKey: "owner-storage-key",
      name: "linksense-worker-local",
      probe: false,
    })

    expect(worker).toMatchObject({
      endpoint: "http://127.0.0.1:45123",
      ownerId,
      state: "running",
    })
    expect(spawnWorker).toHaveBeenCalledWith(
      process.execPath,
      [...process.execArgv, "/repo/apps/runner/src/index.ts"],
      expect.objectContaining({
        detached: true,
        shell: false,
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        env: expect.objectContaining({
          HOME: paths.home,
          LINKSENSE_RUNNER_HOST: "127.0.0.1",
          LINKSENSE_RUNNER_MODE: "worker",
          LINKSENSE_WORKER_PROVIDER: "local-process",
          LINKSENSE_WORKER_CONTROL_ROOT: paths.control,
          LINKSENSE_RUNTIME_TOOL_BIN: runtimeToolBin,
          LINKSENSE_MANAGED_BROWSER_ENABLED: "false",
          CODEX_HOME: path.join(paths.control, "supervisor-codex"),
        }),
      }),
    )
    expect(spawnWorker.mock.calls[0]?.[2].env).not.toHaveProperty(
      "LINKSENSE_AI_HARNESS",
    )
    expect(spawnWorker.mock.calls[0]?.[2].env).not.toHaveProperty(
      "DATABASE_URL",
    )
    expect(await readlink(paths.homeAgentsMountpoint)).toBe(
      path.relative(path.dirname(paths.homeAgentsMountpoint), paths.managedAgents),
    )
    expect(
      (await lstat(path.join(runtimeToolBin, "linksense-plugin-stdio"))).mode &
        0o777,
    ).toBe(0o700)
  })

  it("releases a child process exactly once", async () => {
    const paths = await createOwnerPaths()
    const child = fakeChild(41002)
    const terminateWorker = vi.fn(async () => undefined)
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
      {
        allocatePort: async () => 45124,
        runnerEntry: "/repo/apps/runner/src/index.ts",
        spawnWorker: () => child,
        terminateWorker,
      },
    )
    await provider.initialize()
    await provider.prepareOwnerFilesystem(paths)
    const worker = await provider.acquire({
      ownerId,
      storageKey: "owner-storage-key",
      name: "linksense-worker-local",
      probe: false,
    })

    await Promise.all([provider.release(worker), provider.release(worker)])

    expect(terminateWorker).toHaveBeenCalledOnce()
    await expect(provider.inspect(worker)).resolves.toBe("stopped")
  })

  it("releases a surviving descendant after the local worker leader exits", async () => {
    const paths = await createOwnerPaths()
    const descendantPidFile = path.join(paths.root, "descendant.pid")
    const runnerEntry = path.join(paths.root, "crashed-worker.cjs")
    await writeFile(
      runnerEntry,
      [
        'const { spawn } = require("node:child_process")',
        'const { writeFileSync } = require("node:fs")',
        'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" })',
        `writeFileSync(${JSON.stringify(descendantPidFile)}, String(child.pid))`,
        "process.exit(1)",
      ].join("\n"),
    )
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
      {
        allocatePort: async () => 45126,
        runnerEntry,
      },
    )
    await provider.initialize()
    await provider.prepareOwnerFilesystem(paths)
    const worker = await provider.acquire({
      ownerId,
      storageKey: "owner-storage-key",
      name: "linksense-worker-local",
      probe: false,
    })
    await waitUntil(async () => (await provider.inspect(worker)) === "stopped")
    const descendantPid = Number(await readFile(descendantPidFile, "utf8"))
    temporaryProcessIds.add(descendantPid)
    expect(isProcessAlive(descendantPid)).toBe(true)

    await provider.release(worker)

    await waitUntil(() => !isProcessAlive(descendantPid))
    temporaryProcessIds.delete(descendantPid)
    await expect(provider.hasWorkerForEnvironment(ownerId)).resolves.toBe(false)
  })

  it("retains a local worker for retry when process-group cleanup fails", async () => {
    const paths = await createOwnerPaths()
    const child = fakeChild(41003)
    const terminateWorker = vi
      .fn<NonNullable<LocalProcessWorkerProviderOptions["terminateWorker"]>>()
      .mockRejectedValueOnce(new Error("process group is still alive"))
      .mockResolvedValueOnce(undefined)
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
      {
        allocatePort: async () => 45127,
        runnerEntry: "/repo/apps/runner/src/index.ts",
        spawnWorker: () => child,
        terminateWorker,
      },
    )
    await provider.initialize()
    await provider.prepareOwnerFilesystem(paths)
    const worker = await provider.acquire({
      ownerId,
      storageKey: "owner-storage-key",
      name: "linksense-worker-local",
      probe: false,
    })

    await expect(provider.release(worker)).rejects.toThrow(
      "process group is still alive",
    )
    await expect(provider.hasWorkerForEnvironment(ownerId)).resolves.toBe(true)
    await expect(
      provider.acquire({
        ownerId,
        storageKey: "replacement-storage-key",
        name: "linksense-worker-local-replacement",
        probe: false,
      }),
    ).rejects.toThrow("cleanup must complete before replacement")

    await provider.release(worker)

    expect(terminateWorker).toHaveBeenCalledTimes(2)
    await expect(provider.hasWorkerForEnvironment(ownerId)).resolves.toBe(false)
  })

  it("does not signal a missing-PID spawn and handles its asynchronous error before retry", async () => {
    const paths = await createOwnerPaths()
    const child = fakeChild(undefined)
    const spawnWorker = vi.fn().mockReturnValueOnce(child).mockReturnValueOnce(fakeChild(41004))
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
      {
        allocatePort: async () => 45128,
        runnerEntry: "/repo/apps/runner/src/index.ts",
        spawnWorker,
        terminateWorker: async () => undefined,
      },
    )
    await provider.initialize()
    await provider.prepareOwnerFilesystem(paths)
    const input = { ownerId, storageKey: "owner-storage-key", name: "local-worker", probe: false }

    await expect(provider.acquire(input)).rejects.toThrow("process group ID")

    expect(child.kill).not.toHaveBeenCalled()
    await expect(new Promise<void>((resolveError, rejectError) => {
      setImmediate(() => {
        try {
          child.emit("error", Object.assign(new Error("spawn failed"), { code: "ENOENT" }))
          resolveError()
        } catch (error) {
          rejectError(error)
        }
      })
    })).resolves.toBeUndefined()
    await expect(provider.hasWorkerForEnvironment(ownerId)).resolves.toBe(false)
    const worker = await provider.acquire(input)
    await expect(provider.inspect(worker)).resolves.toBe("running")
    await provider.release(worker)
  })

  it("fails closed when the child cannot be spawned", async () => {
    const paths = await createOwnerPaths()
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
      {
        allocatePort: async () => 45125,
        runnerEntry: "/repo/apps/runner/src/index.ts",
        spawnWorker: () => {
          throw new Error("spawn failed")
        },
      },
    )
    await provider.initialize()
    await provider.prepareOwnerFilesystem(paths)

    await expect(
      provider.acquire({
        ownerId,
        storageKey: "owner-storage-key",
        name: "linksense-worker-local",
        probe: false,
      }),
    ).rejects.toThrow("spawn failed")
    await expect(provider.discover()).resolves.toEqual([])
  })

  it("refuses to replace a non-empty managed-agent mountpoint", async () => {
    const paths = await createOwnerPaths()
    await mkdir(path.join(paths.homeAgentsMountpoint, "unexpected"))
    const provider = new LocalProcessWorkerProvider(
      createConfig(paths.root),
      pino({ level: "silent" }),
    )

    await expect(provider.prepareOwnerFilesystem(paths)).rejects.toThrow(
      "managed agents mountpoint must be an empty directory",
    )
    await expect(lstat(paths.homeAgentsMountpoint)).resolves.toMatchObject({})
  })
})

function fakeChild(pid: number | undefined) {
  const state: Pick<LocalWorkerProcess, "pid" | "exitCode" | "signalCode"> = {
    pid,
    exitCode: null,
    signalCode: null,
  }
  return Object.assign(new EventEmitter(), {
    ...state,
    killed: false,
    kill: vi.fn(() => true),
  })
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntil(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise((resolveWait) => setTimeout(resolveWait, 10))
  }
  throw new Error("condition was not met before timeout")
}

async function createOwnerPaths(): Promise<WorkerOwnerPaths> {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-local-worker-"))
  temporaryRoots.push(root)
  const owner = path.join(root, ownerId)
  const home = path.join(owner, "home")
  const managed = path.join(owner, "managed")
  const managedAgents = path.join(managed, "agents")
  const control = path.join(owner, "control")
  const workspaces = path.join(home, "workspaces")
  const paths = {
    root,
    owner,
    home,
    homeAgentsMountpoint: path.join(home, ".agents"),
    managed,
    managedAgents,
    managedSkills: path.join(managedAgents, "skills"),
    managedPluginSources: path.join(managedAgents, "plugin-sources"),
    managedPlugins: path.join(managedAgents, "plugins"),
    control,
    workspaces,
  } satisfies WorkerOwnerPaths
  await Promise.all([
    mkdir(paths.homeAgentsMountpoint, { recursive: true }),
    mkdir(paths.managedSkills, { recursive: true }),
    mkdir(paths.managedPluginSources, { recursive: true }),
    mkdir(paths.managedPlugins, { recursive: true }),
    mkdir(paths.control, { recursive: true }),
    mkdir(paths.workspaces, { recursive: true }),
  ])
  return paths
}

function createConfig(userDataRoot: string) {
  return parseRunnerConfig({
    NODE_ENV: "development",
    LINKSENSE_RUNNER_MODE: "controller",
    LINKSENSE_RUNNER_HOST: "127.0.0.1",
    LINKSENSE_WORKER_PROVIDER: "local-process",
    LINKSENSE_USER_DATA_ROOT: userDataRoot,
    LINKSENSE_RUNNER_SHARED_SECRET:
      "runner-555555555555555555555555555555",
    LINKSENSE_API_INTERNAL_URL: "http://127.0.0.1:4000",
    LINKSENSE_CONTROLLER_INTERNAL_URL: "http://127.0.0.1:4010",
  })
}
