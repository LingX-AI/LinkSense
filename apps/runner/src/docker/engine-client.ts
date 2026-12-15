import { request as httpRequest, type IncomingMessage } from "node:http"

import { z } from "zod"
import {
  DOCKER_ENGINE_REQUEST_TIMEOUT_MS,
  DOCKER_WORKER_CREATE_TIMEOUT_MS,
  type DiskUsage,
} from "@linksense/shared"
import { collectDockerDiskUsage, type DockerDiskUsageInput } from "./disk-usage.js"

const versionSchema = z.object({ ApiVersion: z.string().regex(/^\d+\.\d+$/u) })
const createResponseSchema = z.object({ Id: z.string().min(1) })
const containerInspectSchema = z.object({
  State: z.object({ Running: z.boolean() }),
})
const containerCpuConfigSchema = z.object({
  HostConfig: z.object({
    NanoCpus: z.number().int().nonnegative(),
    CpuQuota: z.number().int(),
    CpuPeriod: z.number().int().nonnegative(),
    CpusetCpus: z.string().regex(/^(?:\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)?$/u),
  }),
})
const DEFAULT_CPU_PERIOD_MICROSECONDS = 100_000
const inspectedMountSchema = z.discriminatedUnion("Type", [
  z.object({
    Type: z.literal("bind"),
    Source: z.string(),
    Target: z.string(),
    ReadOnly: z.boolean().default(false),
  }),
  z.object({
    Type: z.literal("volume"),
    Source: z.string(),
    Target: z.string(),
    ReadOnly: z.boolean().default(false),
    VolumeOptions: z.object({ NoCopy: z.boolean().optional(), Subpath: z.string().optional() }).optional(),
  }),
])
const containerInspectionSchema = z.object({
  Id: z.string().min(1),
  Name: z.string(),
  Config: z.object({
    Image: z.string(),
    User: z.string(),
    Env: z.array(z.string()),
    Labels: z.record(z.string(), z.string()).nullish(),
  }).nullable().catch(null),
  HostConfig: z.object({
    Privileged: z.boolean(),
    ReadonlyRootfs: z.boolean(),
    Init: z.boolean(),
    CapDrop: z.array(z.string()),
    CapAdd: z.array(z.string()),
    SecurityOpt: z.array(z.string()),
    PidsLimit: z.number(),
    Memory: z.number(),
    MemorySwap: z.number(),
    NanoCpus: z.number(),
    Tmpfs: z.record(z.string(), z.string()),
    Mounts: z.array(inspectedMountSchema),
    Binds: z.array(z.string()).nullish().transform((binds) => binds ?? []),
    NetworkMode: z.string(),
  }).nullable().catch(null),
  State: z.object({ Status: z.string() }),
})
const containerSummarySchema = z.object({
  Id: z.string().min(1),
  Names: z.array(z.string()),
  Labels: z.record(z.string(), z.string()).default({}),
  State: z.string(),
})
const volumeInspectSchema = z.object({
  Name: z.string().min(1),
  Driver: z.string().min(1),
  Labels: z.record(z.string(), z.string()).nullish(),
  Options: z.record(z.string(), z.string()).nullish(),
})
const requiredUserDataVolumeLabels = {
  "com.linksense.managed-by": "linksense-production",
  "com.linksense.persistence": "critical",
  "com.linksense.role": "user-data",
} as const satisfies Readonly<Record<string, string>>
const containerStatsSchema = z
  .object({
    read: z.string().optional(),
    pids_stats: z
      .object({ current: z.number().int().nonnegative().optional() })
      .passthrough()
      .optional(),
    memory_stats: z
      .object({
        usage: z.number().nonnegative().optional(),
        limit: z.number().nonnegative().optional(),
        stats: z
          .object({
            cache: z.number().nonnegative().optional(),
            inactive_file: z.number().nonnegative().optional(),
            total_inactive_file: z.number().nonnegative().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
    cpu_stats: z
      .object({
        cpu_usage: z
          .object({
            total_usage: z.number().nonnegative().optional(),
            percpu_usage: z.array(z.number().nonnegative()).optional(),
          })
          .passthrough()
          .optional(),
        system_cpu_usage: z.number().nonnegative().optional(),
        online_cpus: z.number().int().positive().optional(),
      })
      .passthrough()
      .optional(),
    precpu_stats: z
      .object({
        cpu_usage: z
          .object({
            total_usage: z.number().nonnegative().optional(),
          })
          .passthrough()
          .optional(),
        system_cpu_usage: z.number().nonnegative().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()

export type DockerContainerSummary = z.infer<typeof containerSummarySchema>
export type DockerContainerInspection = z.infer<typeof containerInspectionSchema>

export type DockerContainerResourceStats = {
  readAt: string | null
  cpuUsedCores: number | null
  memoryUsageBytes: number | null
  memoryLimitBytes: number | null
  pidsCurrent: number | null
}

export type DockerMount =
  | {
      Type: "volume"
      Source: string
      Target: string
      ReadOnly: boolean
      VolumeOptions?: { NoCopy?: boolean; Subpath?: string }
    }
  | {
      Type: "bind"
      Source: string
      Target: string
      ReadOnly: boolean
    }

export type DockerContainerCreate = {
  Image: string
  User: string
  Cmd?: string[]
  WorkingDir?: string
  Env: string[]
  Labels: Record<string, string>
  ExposedPorts: Record<string, Record<string, never>>
  HostConfig: {
    ReadonlyRootfs: boolean
    Init: boolean
    CapDrop: string[]
    CapAdd: string[]
    SecurityOpt: string[]
    PidsLimit: number
    Memory: number
    MemorySwap: number
    NanoCpus: number
    Tmpfs: Record<string, string>
    Mounts: DockerMount[]
    Binds: string[]
    NetworkMode: string
  }
  NetworkingConfig: {
    EndpointsConfig: Record<string, { Aliases?: string[] }>
  }
}

export interface DockerEngine {
  assertCompatible(): Promise<void>
  inspectImage(image: string): Promise<void>
  inspectNetwork(network: string): Promise<void>
  inspectVolume(volume: string): Promise<void>
  listManagedContainers(): Promise<DockerContainerSummary[]>
  listContainersByLabels(labels: string[]): Promise<DockerContainerSummary[]>
  inspectContainerRunning(id: string, signal?: AbortSignal): Promise<boolean>
  inspectContainerByName(name: string, signal?: AbortSignal): Promise<DockerContainerInspection | null>
  inspectContainerCpuLimit(id: string): Promise<number | null>
  inspectContainerResourceStats(id: string): Promise<DockerContainerResourceStats>
  collectDiskUsage(input: DockerDiskUsageInput, signal?: AbortSignal): Promise<DiskUsage>
  createContainer(name: string, body: DockerContainerCreate): Promise<{ id: string; statusCode: number }>
  startContainer(id: string): Promise<number>
  stopContainer(id: string): Promise<void>
  removeContainer(id: string): Promise<void>
}

export class DockerEngineError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly kind?: "timeout" | "connection" | "invalid_response" | "name_conflict" | "state_conflict",
  ) {
    super(message)
    this.name = "DockerEngineError"
  }
}

export class DockerEngineClient implements DockerEngine {
  private readonly apiVersion: string

  constructor(
    private readonly socketPath: string,
    apiVersion: string,
    private readonly requestTimeoutMs = DOCKER_ENGINE_REQUEST_TIMEOUT_MS,
  ) {
    this.apiVersion = apiVersion.startsWith("v") ? apiVersion : `v${apiVersion}`
  }

  async assertCompatible(): Promise<void> {
    if (compareVersions(this.apiVersion.slice(1), "1.45") < 0) {
      throw new DockerEngineError("Docker Engine API 1.45 or newer is required")
    }
    const ping = await this.request("GET", "/_ping")
    if (ping.body.trim() !== "OK") {
      throw new DockerEngineError("Docker Engine ping failed")
    }
    const version = versionSchema.parse(
      JSON.parse((await this.request("GET", "/version")).body),
    )
    if (compareVersions(version.ApiVersion, "1.45") < 0) {
      throw new DockerEngineError("Docker Engine API 1.45 or newer is required")
    }
  }

  async listManagedContainers(): Promise<DockerContainerSummary[]> {
    return this.listContainersByLabels(["com.linksense.runner.managed=true"])
  }

  async listContainersByLabels(labels: string[]): Promise<DockerContainerSummary[]> {
    const filters = encodeURIComponent(
      JSON.stringify({ label: labels }),
    )
    const response = await this.request(
      "GET",
      `${this.versionPath}/containers/json?all=1&filters=${filters}`,
    )
    return z.array(containerSummarySchema).parse(JSON.parse(response.body))
  }

  async inspectContainerRunning(id: string, signal?: AbortSignal): Promise<boolean> {
    const response = await this.request(
      "GET",
      `${this.versionPath}/containers/${encodeURIComponent(id)}/json`,
      undefined,
      undefined,
      signal,
    )
    return containerInspectSchema.parse(JSON.parse(response.body)).State.Running
  }

  async inspectContainerByName(name: string, signal?: AbortSignal): Promise<DockerContainerInspection | null> {
    try {
      const response = await this.request(
        "GET",
        `${this.versionPath}/containers/${encodeURIComponent(name)}/json`,
        undefined,
        undefined,
        signal,
      )
      return containerInspectionSchema.parse(JSON.parse(response.body))
    } catch (error) {
      if (error instanceof DockerEngineError && error.statusCode === 404) return null
      throw error
    }
  }

  async inspectContainerResourceStats(
    id: string,
  ): Promise<DockerContainerResourceStats> {
    const response = await this.request(
      "GET",
      `${this.versionPath}/containers/${encodeURIComponent(id)}/stats?stream=false`,
    )
    return mapContainerResourceStats(
      containerStatsSchema.parse(JSON.parse(response.body)),
    )
  }

  async inspectContainerCpuLimit(id: string): Promise<number | null> {
    const response = await this.request(
      "GET",
      `${this.versionPath}/containers/${encodeURIComponent(id)}/json`,
    )
    const { HostConfig } = containerCpuConfigSchema.parse(JSON.parse(response.body))
    return calculateCpuLimitCores(HostConfig)
  }

  async inspectImage(image: string): Promise<void> {
    await this.request(
      "GET",
      `${this.versionPath}/images/${encodeURIComponent(image)}/json`,
    )
  }

  // Use the daemon's native platform. Pull progress is newline-delimited JSON
  // and the daemon can report a failure after it has already sent HTTP 200.
  async pullImage(repository: string, digest: string, signal: AbortSignal): Promise<void> {
    if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) throw new DockerEngineError("Invalid image digest")
    const query = new URLSearchParams({ fromImage: repository, tag: digest })
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)])
    await new Promise<void>((resolve, reject) => {
      const request = httpRequest({
        method: "POST",
        socketPath: this.socketPath,
        path: `${this.versionPath}/images/create?${query}`,
        signal: deadline,
      }, (response) => {
        void readPullStream(response).then(resolve, reject)
      })
      request.once("error", () => reject(new DockerEngineError("Docker image pull failed")))
      request.end()
    })
    await this.inspectImage(`${repository}@${digest}`)
  }

  async removeUnusedImage(image: string): Promise<void> {
    await this.request("DELETE", `${this.versionPath}/images/${encodeURIComponent(image)}?force=false&noprune=true`)
  }

  async collectDiskUsage(input: DockerDiskUsageInput, signal?: AbortSignal): Promise<DiskUsage> {
    return collectDockerDiskUsage(
      (method, requestPath, body, timeoutMs) => this.request(method, `${this.versionPath}${requestPath}`, body, timeoutMs, method === "DELETE" ? undefined : signal),
      input,
    )
  }

  async inspectNetwork(network: string): Promise<void> {
    await this.request(
      "GET",
      `${this.versionPath}/networks/${encodeURIComponent(network)}`,
    )
  }

  async inspectVolume(volume: string): Promise<void> {
    const response = await this.request(
      "GET",
      `${this.versionPath}/volumes/${encodeURIComponent(volume)}`,
    )
    const inspected = volumeInspectSchema.parse(JSON.parse(response.body))
    if (
      inspected.Name !== volume ||
      inspected.Driver !== "local" ||
      Object.keys(inspected.Options ?? {}).length > 0 ||
      !hasRequiredUserDataVolumeLabels(inspected.Labels)
    ) {
      throw new DockerEngineError(
        "Docker user data volume must be an option-free local volume with production user-data labels",
      )
    }
  }

  async createContainer(
    name: string,
    body: DockerContainerCreate,
  ): Promise<{ id: string; statusCode: number }> {
    const response = await this.request(
      "POST",
      `${this.versionPath}/containers/create?name=${encodeURIComponent(name)}`,
      body,
      DOCKER_WORKER_CREATE_TIMEOUT_MS,
    )
    try {
      return { id: createResponseSchema.parse(JSON.parse(response.body)).Id, statusCode: response.statusCode }
    } catch {
      throw new DockerEngineError("invalid Docker container creation response", response.statusCode, "invalid_response")
    }
  }

  async startContainer(id: string): Promise<number> {
    try {
      const response = await this.request("POST", `${this.versionPath}/containers/${encodeURIComponent(id)}/start`)
      return response.statusCode
    } catch (error) {
      if (error instanceof DockerEngineError && error.statusCode === 304) return 304
      throw error
    }
  }

  async stopContainer(id: string): Promise<void> {
    await this.request("POST", `${this.versionPath}/containers/${encodeURIComponent(id)}/stop?t=10`)
  }

  async removeContainer(id: string): Promise<void> {
    await this.request(
      "DELETE",
      `${this.versionPath}/containers/${encodeURIComponent(id)}?force=1&v=0`,
    )
  }

  private get versionPath(): string {
    return `/${this.apiVersion}`
  }

  private request(
    method: string,
    requestPath: string,
    body?: unknown,
    timeoutMs = this.requestTimeoutMs,
    signal?: AbortSignal,
  ): Promise<{ statusCode: number; body: string }> {
    const serialized = body === undefined ? undefined : JSON.stringify(body)
    return new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          socketPath: this.socketPath,
          path: requestPath,
          method,
          ...(signal ? { signal } : {}),
          headers: serialized
            ? {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(serialized),
              }
            : undefined,
        },
        (response) => {
          response.once("error", () => fail(new DockerEngineError("Docker Engine response failed", response.statusCode, "connection")))
          void readDockerResponse(response).then((result) => {
            clearTimeout(timeout)
            resolve(result)
          }, fail)
        },
      )
      const timeout = setTimeout(() => {
        const error = new DockerEngineError("Docker Engine request timed out", undefined, "timeout")
        fail(error)
        request.destroy(error)
      }, timeoutMs)
      timeout.unref()
      const fail = (error: unknown) => {
        clearTimeout(timeout)
        reject(error)
      }
      request.once("error", (error) => {
        if (error instanceof DockerEngineError) fail(error)
        else if (signal?.aborted) fail(signal.reason)
        else fail(new DockerEngineError("Docker Engine connection failed", undefined, "connection"))
      })
      if (serialized) request.write(serialized)
      request.end()
    })
  }
}

const pullProgressSchema = z.object({
  status: z.string(),
  error: z.never().optional(),
  errorDetail: z.never().optional(),
})

async function readPullStream(response: IncomingMessage): Promise<void> {
  try {
    if (response.statusCode !== 200) throw new DockerEngineError("Docker rejected image pull", response.statusCode)
    response.setEncoding("utf8")
    let pending = ""
    let received = false
    for await (const chunk of response) {
      pending += String(chunk)
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      if (pending.length > 64_000) throw new DockerEngineError("Invalid Docker image progress")
      for (const line of lines) {
        if (!line.trim()) continue
        pullProgressSchema.parse(JSON.parse(line))
        received = true
      }
    }
    if (pending.trim()) {
      pullProgressSchema.parse(JSON.parse(pending))
      received = true
    }
    if (!received || !response.complete) throw new DockerEngineError("Incomplete Docker image pull")
  } catch {
    throw new DockerEngineError("Docker image pull failed")
  } finally {
    response.destroy()
  }
}

async function readDockerResponse(
  response: IncomingMessage,
): Promise<{ statusCode: number; body: string }> {
  try {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of response) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      length += bytes.byteLength
      if (length > 4 * 1024 * 1024) {
        throw new DockerEngineError("Docker response is too large", response.statusCode, "invalid_response")
      }
      chunks.push(bytes)
    }
    const body = Buffer.concat(chunks, length).toString("utf8")
    const statusCode = response.statusCode ?? 500
    if (statusCode < 200 || statusCode >= 300) {
      throw new DockerEngineError(
        `Docker Engine returned ${statusCode}: ${body.slice(0, 500)}`,
        statusCode,
      )
    }
    return { statusCode, body }
  } catch (error) {
    if (error instanceof DockerEngineError) throw error
    throw new DockerEngineError("Docker Engine response failed", response.statusCode, "connection")
  } finally {
    response.destroy()
  }
}

function hasRequiredUserDataVolumeLabels(
  labels: Record<string, string> | null | undefined,
): boolean {
  if (!labels) return false
  return Object.entries(requiredUserDataVolumeLabels).every(
    ([key, expected]) => labels[key] === expected,
  )
}

function mapContainerResourceStats(
  stats: z.infer<typeof containerStatsSchema>,
): DockerContainerResourceStats {
  const cpuUsedCores = calculateCpuUsedCores(stats)
  const memoryUsageBytes = calculateMemoryUsage(stats)
  const memoryLimitBytes = integerOrNull(stats.memory_stats?.limit)
  return {
    readAt: stats.read ?? null,
    cpuUsedCores,
    memoryUsageBytes,
    memoryLimitBytes,
    pidsCurrent: integerOrNull(stats.pids_stats?.current),
  }
}

function calculateCpuUsedCores(
  stats: z.infer<typeof containerStatsSchema>,
): number | null {
  const totalUsage = stats.cpu_stats?.cpu_usage?.total_usage
  const previousTotalUsage = stats.precpu_stats?.cpu_usage?.total_usage
  const systemUsage = stats.cpu_stats?.system_cpu_usage
  const previousSystemUsage = stats.precpu_stats?.system_cpu_usage
  if (
    totalUsage === undefined ||
    previousTotalUsage === undefined ||
    systemUsage === undefined ||
    previousSystemUsage === undefined
  ) {
    return null
  }
  const cpuDelta = totalUsage - previousTotalUsage
  const systemDelta = systemUsage - previousSystemUsage
  if (cpuDelta < 0 || systemDelta <= 0) return null
  const cpuCount =
    stats.cpu_stats?.online_cpus ??
    stats.cpu_stats?.cpu_usage?.percpu_usage?.length
  return cpuCount
    ? finiteNonNegativeOrNull((cpuDelta / systemDelta) * cpuCount)
    : null
}

function calculateCpuLimitCores(
  config: z.infer<typeof containerCpuConfigSchema>["HostConfig"],
): number | null {
  const quotaCores =
    config.NanoCpus > 0
      ? config.NanoCpus / 1_000_000_000
      : config.CpuQuota > 0
        ? config.CpuQuota / (config.CpuPeriod || DEFAULT_CPU_PERIOD_MICROSECONDS)
        : null
  if (!config.CpusetCpus) return quotaCores
  const cpusetCores = countCpusetCores(config.CpusetCpus)
  return quotaCores === null ? cpusetCores : Math.min(quotaCores, cpusetCores)
}

function countCpusetCores(cpuset: string): number {
  const ranges = cpuset
    .split(",")
    .map((range) => {
      const [lower, upper = lower] = range.split("-")
      const start = Number(lower)
      const end = Number(upper)
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end + 1) || end < start) {
        throw new DockerEngineError(
          "Docker Engine returned an invalid CPU set",
          undefined,
          "invalid_response",
        )
      }
      return { start, end }
    })
    .sort((left, right) => left.start - right.start)

  // Count each CPU only once, even when configured ranges overlap.
  let cores = 0
  let countedThrough = -1
  for (const { start, end } of ranges) {
    if (end <= countedThrough) continue
    cores += end - Math.max(start, countedThrough + 1) + 1
    countedThrough = end
  }
  return cores
}

function calculateMemoryUsage(
  stats: z.infer<typeof containerStatsSchema>,
): number | null {
  const usage = stats.memory_stats?.usage
  if (usage === undefined) return null
  const inactiveFile =
    stats.memory_stats?.stats?.inactive_file ??
    stats.memory_stats?.stats?.total_inactive_file ??
    stats.memory_stats?.stats?.cache ??
    0
  return integerOrNull(Math.max(usage - inactiveFile, 0))
}

function integerOrNull(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value)) return null
  return Math.max(Math.round(value), 0)
}

function finiteNonNegativeOrNull(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null
  return value
}

function compareVersions(left: string, right: string): number {
  const [leftMajor = 0, leftMinor = 0] = left.split(".").map(Number)
  const [rightMajor = 0, rightMinor = 0] = right.split(".").map(Number)
  return leftMajor === rightMajor ? leftMinor - rightMinor : leftMajor - rightMajor
}
