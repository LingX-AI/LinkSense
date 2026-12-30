import { isWindowsHostDevelopment, runtimeEnvironmentPath } from "@linksense/shared"
import { killWindowsProcessTree } from "@linksense/shared/windows-host"
import { execFile, spawn } from "node:child_process"
import { promisify } from "node:util"
import { randomUUID } from "node:crypto"
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
} from "node:fs"
import { mkdir } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { Logger } from "pino"

import type { RunnerConfig } from "../config.js"
import { ownerWorkerSecret } from "./storage-key.js"
import type {
  WorkerAcquireInput,
  WorkerInstance,
  WorkerOwnerPaths,
  WorkerProvider,
  WorkerProviderCapabilities,
} from "./worker-provider.js"
import { isNodeError } from "./worker-provider-utils.js"
import {
  prepareLocalProcessRuntimeTools,
  resolvePersonalStdioLauncher,
  resolveConnectionLauncher,
} from "./local-process-runtime-tools.js"

export interface LocalWorkerProcess {
  connected?: boolean
  disconnect?(): void
  exitCode: number | null
  pid?: number | undefined
  signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals | number): boolean
  once(event: "error", listener: (error: Error) => void): this
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): this
}

export type LocalProcessWorkerProviderOptions = {
  allocatePort?: () => Promise<number>
  processEnvironment?: NodeJS.ProcessEnv
  runnerEntry?: string
  spawnWorker?: (
    command: string,
    args: readonly string[],
    options: {
      cwd: string
      detached: boolean
      env: NodeJS.ProcessEnv
      shell: false
      stdio: ["ignore", "inherit", "inherit", "ipc"]
    },
  ) => LocalWorkerProcess
  terminateWorker?: (processGroupId: number) => Promise<void>
}

type ManagedLocalProcess = {
  child: LocalWorkerProcess
  processGroupId: number
  worker: WorkerInstance
}

export class LocalProcessWorkerProvider implements WorkerProvider {
  readonly kind = "local-process" as const
  readonly capabilities: WorkerProviderCapabilities

  private readonly preparedPaths = new Map<string, WorkerOwnerPaths>()
  private readonly processes = new Map<string, ManagedLocalProcess>()
  private readonly releases = new Map<string, Promise<void>>()
  private initialized = false
  private readonly allocatePort: () => Promise<number>
  private readonly processEnvironment: NodeJS.ProcessEnv
  private readonly runnerEntry: string
  private readonly spawnWorker: NonNullable<
    LocalProcessWorkerProviderOptions["spawnWorker"]
  >
  private readonly terminateWorker: LocalProcessWorkerProviderOptions["terminateWorker"]
  private readonly runtimeToolRoot: string
  private runtimeToolBin: string | undefined

  constructor(
    private readonly config: RunnerConfig,
    private readonly logger: Logger,
    options: LocalProcessWorkerProviderOptions = {},
  ) {
    const uid = process.getuid?.()
    const gid = process.getgid?.()
    this.capabilities = {
      isolation: "none",
      persistentWorkers: false,
      workspaceIdentity: isWindowsHostDevelopment() ? null : {
        apiUid: uid ?? -1,
        taskUid: uid ?? -1,
        sharedGid: gid ?? -1,
      },
    }
    this.allocatePort = options.allocatePort ?? allocateLoopbackPort
    this.processEnvironment = options.processEnvironment ?? process.env
    this.runnerEntry = options.runnerEntry ?? resolveRunnerEntry(import.meta.url)
    this.spawnWorker = options.spawnWorker ?? spawnLocalWorker
    this.terminateWorker = options.terminateWorker
    this.runtimeToolRoot = path.join(
      config.LINKSENSE_USER_DATA_ROOT,
      ".local-process-runtime-tools",
    )
  }

  async prepareHostDsh(): Promise<void> {
    const script = fileURLToPath(new URL("../../../../scripts/dev/dev-host.mjs", import.meta.url))
    const env = Object.fromEntries([
      "PATH", "HOME", "USERPROFILE", "SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "TMPDIR",
      "APPDATA", "LOCALAPPDATA", "npm_execpath", "PNPM_HOME", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
    ].map(key => [key, this.processEnvironment[key]]))
    await promisify(execFile)(process.execPath, [script, "--prepare-dsh"], {
      windowsHide: true,
      timeout: 6 * 60_000,
      env: {
        ...env,
        LINKSENSE_USER_DATA_ROOT: this.config.LINKSENSE_USER_DATA_ROOT,
        LINKSENSE_DSH_BOOTSTRAP_DIR: this.config.LINKSENSE_DSH_BOOTSTRAP_DIR,
        LINKSENSE_NODE_PACKAGE_REGISTRY_URL: this.config.LINKSENSE_NODE_PACKAGE_REGISTRY_URL,
      },
    })
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    if (
      this.config.NODE_ENV !== "development" ||
      this.config.LINKSENSE_WORKER_PROVIDER !== "local-process"
    ) {
      throw new Error(
        "local-process workers are restricted to explicit development configuration",
      )
    }
    const identity = this.capabilities.workspaceIdentity
    if (identity && (identity.apiUid < 1 || identity.sharedGid < 1)) {
      throw new Error("local-process workers require a POSIX user identity")
    }
    await mkdir(this.config.LINKSENSE_USER_DATA_ROOT, {
      recursive: true,
      mode: 0o700,
    })
    this.runtimeToolBin = await prepareLocalProcessRuntimeTools({
      root: this.runtimeToolRoot,
      launcherCommand: process.execPath,
      launcherArgs: [
        ...process.execArgv,
        resolvePersonalStdioLauncher(import.meta.url),
      ],
      connectionLauncherArgs: [...process.execArgv, resolveConnectionLauncher(import.meta.url)],
    })
    this.logger.warn(
      { provider: this.kind, isolation: this.capabilities.isolation },
      "local-process workers are not isolated and must only run trusted development workloads",
    )
    this.initialized = true
  }

  async discover(): Promise<WorkerInstance[]> {
    // Host child processes intentionally die with their controller and are not
    // adopted across restarts. A fresh process is safer than trusting a PID.
    return []
  }

  async prepareOwnerFilesystem(paths: WorkerOwnerPaths): Promise<void> {
    prepareManagedAgentsLink(paths)
    this.preparedPaths.set(paths.owner, paths)
  }

  async acquire(input: WorkerAcquireInput): Promise<WorkerInstance> {
    const paths = this.preparedPaths.get(
      path.join(this.config.LINKSENSE_USER_DATA_ROOT, runtimeEnvironmentPath(input.ownerId, input.serviceSessionId)),
    )
    if (!paths) {
      throw new Error("local-process worker filesystem was not prepared")
    }
    if ([...this.processes.values()].some(({ worker }) => worker.ownerId === input.ownerId && worker.serviceSessionId === input.serviceSessionId)) {
      throw new Error(
        "local-process worker cleanup must complete before replacement",
      )
    }
    const port = await this.allocatePort()
    const id = randomUUID()
    const worker: WorkerInstance = {
      id,
      name: input.name,
      endpoint: `http://127.0.0.1:${port}`,
      storageKey: input.storageKey,
      ownerId: input.ownerId,
      ...(input.serviceSessionId ? { serviceSessionId: input.serviceSessionId } : {}),
      state: "running",
    }
    const child = this.spawnWorker(
      process.execPath,
      [...process.execArgv, this.runnerEntry],
      {
        cwd: repositoryRoot(import.meta.url),
        detached: process.platform !== "win32",
        env: localWorkerEnvironment(
          this.config,
          input.ownerId,
          port,
          paths,
          this.processEnvironment,
          this.requiredRuntimeToolBin(),
          input.serviceSessionId,
        ),
        shell: false,
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      },
    )
    // Failed spawn can return no PID and emit error on the next tick. Attach
    // listeners immediately, and never signal a process we did not acquire.
    child.once("error", () => {
      worker.state = "failed"
    })
    child.once("exit", () => {
      if (worker.state !== "failed") worker.state = "stopped"
    })
    if (
      child.pid === undefined ||
      !Number.isSafeInteger(child.pid) ||
      child.pid <= 0
    ) {
      throw new Error("local-process worker did not expose a process group ID")
    }
    const managed: ManagedLocalProcess = {
      child,
      processGroupId: child.pid,
      worker,
    }
    this.processes.set(worker.id, managed)
    return worker
  }

  async resume(): Promise<WorkerInstance> {
    throw new Error("local-process workers cannot be adopted or resumed")
  }

  async inspect(worker: WorkerInstance) {
    const managed = this.processes.get(worker.id)
    if (!managed) return "stopped" as const
    if (managed.worker.state === "failed") return "failed" as const
    if (
      managed.child.exitCode !== null ||
      managed.child.signalCode !== null
    ) {
      return "stopped" as const
    }
    return "running" as const
  }

  async release(worker: WorkerInstance): Promise<void> {
    const inFlight = this.releases.get(worker.id)
    if (inFlight) return inFlight
    const release = this.releaseOnce(worker)
    this.releases.set(worker.id, release)
    void release.then(
      () => this.clearRelease(worker.id, release),
      () => this.clearRelease(worker.id, release),
    )
    return release
  }

  async hasWorkerForEnvironment(ownerId: string, serviceSessionId?: string): Promise<boolean> {
    return [...this.processes.values()].some(
      ({ worker }) => worker.ownerId === ownerId && worker.serviceSessionId === serviceSessionId,
    )
  }

  async healthDetails(): Promise<Record<string, unknown>> {
    return {
      worker_provider: {
        kind: this.kind,
        isolation: this.capabilities.isolation,
      },
    }
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(
      [...this.processes.values()].map(({ worker }) => this.release(worker)),
    )
  }

  private async releaseOnce(worker: WorkerInstance): Promise<void> {
    const managed = this.processes.get(worker.id)
    if (!managed) return
    if (this.terminateWorker) await this.terminateWorker(managed.processGroupId)
    else if (process.platform === "win32") await terminateWindowsWorker(managed.child)
    else await terminateLocalWorker(managed.processGroupId)
    managed.worker.state = "stopped"
    this.processes.delete(worker.id)
  }

  private clearRelease(workerId: string, release: Promise<void>): void {
    if (this.releases.get(workerId) === release) {
      this.releases.delete(workerId)
    }
  }

  private requiredRuntimeToolBin(): string {
    if (!this.runtimeToolBin) {
      throw new Error("local-process runtime tools are not initialized")
    }
    return this.runtimeToolBin
  }
}

function prepareManagedAgentsLink(paths: WorkerOwnerPaths): void {
  const sourceInfo = lstatSync(paths.managedAgents)
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
    throw new Error("managed agents projection must be a real directory")
  }
  let mountpoint
  try {
    mountpoint = lstatSync(paths.homeAgentsMountpoint)
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error
  }
  if (mountpoint?.isSymbolicLink()) {
    if (realpathSync(paths.homeAgentsMountpoint) !== realpathSync(paths.managedAgents)) {
      throw new Error("managed agents link has an unexpected target")
    }
    return
  }
  if (mountpoint) {
    if (!mountpoint.isDirectory() || readdirSync(paths.homeAgentsMountpoint).length > 0) {
      throw new Error("managed agents mountpoint must be an empty directory")
    }
    rmdirSync(paths.homeAgentsMountpoint)
  }
  if (process.platform === "win32") {
    symlinkSync(paths.managedAgents, paths.homeAgentsMountpoint, "junction")
  } else {
    symlinkSync(
      path.relative(path.dirname(paths.homeAgentsMountpoint), paths.managedAgents),
      paths.homeAgentsMountpoint,
      "dir",
    )
  }
}

function localWorkerEnvironment(
  config: RunnerConfig,
  ownerId: string,
  port: number,
  paths: WorkerOwnerPaths,
  source: NodeJS.ProcessEnv,
  runtimeToolBin: string,
  serviceSessionId?: string,
): NodeJS.ProcessEnv {
  const environment = Object.fromEntries(
    [
      "LANG",
      "LC_ALL",
      "PATH",
      "SHELL",
      "TMPDIR",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "NO_PROXY",
      "NODE_OPTIONS",
      ...(process.platform === "win32"
        ? ["SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP", "ProgramFiles"]
        : []),
    ].flatMap((key) => (source[key] === undefined ? [] : [[key, source[key]]])),
  )
  return {
    ...environment,
    NODE_ENV: "development",
    HOME: paths.home,
    ...(process.platform === "win32" ? { USERPROFILE: paths.home } : {}),
    CODEX_HOME: path.join(paths.control, "supervisor-codex"),
    CODEX_BIN: config.CODEX_BIN,
    LINKSENSE_RUNNER_MODE: "worker",
    LINKSENSE_EDITION: config.LINKSENSE_EDITION,
    LINKSENSE_WORKER_PROVIDER: "local-process",
    LINKSENSE_MANAGED_BROWSER_ENABLED: "false",
    LINKSENSE_WORKER_OWNER_ID: ownerId,
    ...(serviceSessionId ? { LINKSENSE_SERVICE_SESSION_ID: serviceSessionId } : {}),
    LINKSENSE_USER_DATA_ROOT: paths.home,
    LINKSENSE_WORKER_CONTROL_ROOT: paths.control,
    LINKSENSE_RUNTIME_TOOL_BIN: runtimeToolBin,
    LINKSENSE_RUNNER_SHARED_SECRET: ownerWorkerSecret(
      ownerId,
      config.LINKSENSE_RUNNER_SHARED_SECRET,
      serviceSessionId,
    ),
    LINKSENSE_API_INTERNAL_URL: config.LINKSENSE_CONTROLLER_INTERNAL_URL,
    LINKSENSE_CONTROLLER_INTERNAL_URL:
      config.LINKSENSE_CONTROLLER_INTERNAL_URL,
    LINKSENSE_RUNNER_HOST: "127.0.0.1",
    LINKSENSE_RUNNER_PORT: String(port),
    LINKSENSE_WORKER_PORT: String(port),
    LINKSENSE_MAX_CONCURRENT_CONVERSATIONS: String(
      config.LINKSENSE_MAX_CONCURRENT_CONVERSATIONS,
    ),
    LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT: String(
      config.LINKSENSE_RUNNER_APP_SERVER_PROCESS_LIMIT,
    ),
    LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS: String(
      config.LINKSENSE_CODEX_APP_SERVER_IDLE_TTL_SECONDS,
    ),
    LINKSENSE_WORKER_IDLE_TTL_SECONDS: String(
      config.LINKSENSE_WORKER_IDLE_TTL_SECONDS,
    ),
    LINKSENSE_WORKER_READY_TIMEOUT_SECONDS: String(
      config.LINKSENSE_WORKER_READY_TIMEOUT_SECONDS,
    ),
    LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS: String(
      config.LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS,
    ),
    LINKSENSE_AGENTS_TEMPLATE_VERSION: config.LINKSENSE_AGENTS_TEMPLATE_VERSION,
    LINKSENSE_CODEX_HOME_TEMPLATE:
      config.LINKSENSE_CODEX_HOME_TEMPLATE ??
      path.join(repositoryRoot(import.meta.url), "deploy/codex-home-template"),
    LINKSENSE_PYTHON_BASE_SITE_PACKAGES:
      config.LINKSENSE_PYTHON_BASE_SITE_PACKAGES,
    LINKSENSE_NODE_BASE_PROJECT: config.LINKSENSE_NODE_BASE_PROJECT,
    LINKSENSE_NODE_REGISTER_HOOK: config.LINKSENSE_NODE_REGISTER_HOOK,
    LINKSENSE_DSH_BOOTSTRAP_DIR: config.LINKSENSE_DSH_BOOTSTRAP_DIR,
    LINKSENSE_PNPM_VERSION: config.LINKSENSE_PNPM_VERSION,
    LINKSENSE_PYTHON_PACKAGE_INDEX_URL:
      config.LINKSENSE_PYTHON_PACKAGE_INDEX_URL,
    LINKSENSE_NODE_PACKAGE_REGISTRY_URL:
      config.LINKSENSE_NODE_PACKAGE_REGISTRY_URL,
    LINKSENSE_BROWSER_SESSION_LIMIT: String(
      config.LINKSENSE_BROWSER_SESSION_LIMIT,
    ),
  }
}

function resolveRunnerEntry(moduleUrl: string): string {
  const directory = path.dirname(fileURLToPath(moduleUrl))
  const built = path.resolve(directory, "../index.js")
  if (existsSync(built)) return built
  const source = path.resolve(directory, "../index.ts")
  if (existsSync(source)) return source
  throw new Error("LinkSense runner entrypoint was not found")
}

function repositoryRoot(moduleUrl: string): string {
  return path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../../../..")
}

function spawnLocalWorker(
  command: string,
  args: readonly string[],
  options: {
    cwd: string
    detached: boolean
    env: NodeJS.ProcessEnv
    shell: false
    stdio: ["ignore", "inherit", "inherit", "ipc"]
  },
): LocalWorkerProcess {
  return spawn(command, [...args], options)
}

async function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.unref()
    server.once("error", rejectPort)
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
      const address = server.address()
      if (!address || typeof address === "string") {
        server.close()
        rejectPort(new Error("failed to allocate a local worker port"))
        return
      }
      server.close((error) => {
        if (error) rejectPort(error)
        else resolvePort(address.port)
      })
    })
  })
}

async function terminateWindowsWorker(child: LocalWorkerProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  // The worker's disconnect handler uses the same graceful shutdown as SIGTERM.
  if (child.connected) child.disconnect?.()
  const deadline = Date.now() + 5_000
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  killWindowsProcessTree(child)
}

async function terminateLocalWorker(processGroupId: number): Promise<void> {
  if (!isProcessGroupAlive(processGroupId)) return
  signalProcessGroup(processGroupId, "SIGTERM")
  if (await waitForProcessGroupExit(processGroupId, 5_000)) return
  signalProcessGroup(processGroupId, "SIGKILL")
  if (await waitForProcessGroupExit(processGroupId, 1_000)) return
  throw new Error("local-process worker group did not terminate")
}

async function waitForProcessGroupExit(
  processGroupId: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isProcessGroupAlive(processGroupId)) return true
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  return !isProcessGroupAlive(processGroupId)
}

function signalProcessGroup(
  processGroupId: number,
  signal: NodeJS.Signals,
): void {
  try {
    process.kill(-processGroupId, signal)
  } catch (error) {
    if (!isNodeError(error, "ESRCH")) throw error
  }
}

function isProcessGroupAlive(processGroupId: number): boolean {
  try {
    process.kill(-processGroupId, 0)
    return true
  } catch (error) {
    if (isNodeError(error, "ESRCH")) return false
    if (isNodeError(error, "EPERM")) return true
    throw error
  }
}
