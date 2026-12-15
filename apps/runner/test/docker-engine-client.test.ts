import { createServer } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { parseRunnerConfig } from "../src/config.js"
import { buildWorkerContainerSpec } from "../src/controller/docker-worker-provider.js"
import {
  DockerEngineClient,
  DockerEngineError,
} from "../src/docker/engine-client.js"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe("Docker Engine client", () => {
  it("streams image pulls, rejects in-band failures and checks the immutable reference", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-pull-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    const repository = "registry.example/worker"
    const digest = "sha256:" + "7".repeat(64)
    const paths: string[] = []
    let fail = true
    const server = createServer((request, response) => {
      paths.push(request.url ?? "")
      if (request.method === "POST") {
        response.write('{"status":"Pull')
        response.write('ing"}\n')
        response.end(fail ? '{"error":"synthetic registry error"}\n' : '{"status":"Complete"}\n')
      } else {
        response.end("{}")
      }
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45")
      const signal = AbortSignal.timeout(3000)
      await expect(client.pullImage(repository, "latest", signal)).rejects.toThrow("Invalid image digest")
      await expect(client.pullImage(repository, digest, signal)).rejects.toThrow("Docker image pull failed")
      fail = false
      await client.pullImage(repository, digest, signal)
      const request = `/v1.45/images/create?fromImage=registry.example%2Fworker&tag=${encodeURIComponent(digest)}`
      expect(paths).toEqual([request, request, `/v1.45/images/${encodeURIComponent(repository + "@" + digest)}/json`])
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })

  it("inspects the exact container name and recognizes a concurrent start", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-recovery-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    const paths: string[] = []
    const server = createServer((request, response) => {
      const requestPath = request.url ?? ""
      paths.push(requestPath)
      if (requestPath.endsWith("/container-id/start")) {
        response.writeHead(304)
        response.end()
      } else if (requestPath.endsWith("/worker-name/json")) {
        response.end(JSON.stringify({
          Id: "container-id",
          Name: "/worker-name",
          Config: { Image: "other-image", User: "", Env: [], Labels: null },
          HostConfig: { Init: null },
          State: { Running: false, Status: "created" },
        }))
      } else {
        response.writeHead(404)
        response.end()
      }
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45")
      await expect(client.inspectContainerByName("worker-name")).resolves.toMatchObject({
        Id: "container-id",
        Name: "/worker-name",
        Config: { Labels: null },
        HostConfig: null,
        State: { Status: "created" },
      })
      await expect(client.inspectContainerByName("missing-worker")).resolves.toBeNull()
      await expect(client.startContainer("container-id")).resolves.toBe(304)
      expect(paths).toEqual([
        "/v1.45/containers/worker-name/json",
        "/v1.45/containers/missing-worker/json",
        "/v1.45/containers/container-id/start",
      ])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("gives container creation 120 seconds and leaves start on the 15-second deadline", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-timeouts-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    let resolveReceived!: (received: void) => void
    const requestsReceived = new Promise<void>((resolve) => { resolveReceived = resolve })
    let received = 0
    const server = createServer((request, response) => {
      request.resume()
      if (request.url?.endsWith("/containers/create?name=slow-worker")) {
        setTimeout(() => {
          response.writeHead(201)
          response.end(JSON.stringify({ Id: "slow-created-container" }))
        }, 110_000)
      }
      if (++received === 3) resolveReceived()
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const client = new DockerEngineClient(socket, "v1.45")
      const spec = buildWorkerContainerSpec(parseRunnerConfig({
        LINKSENSE_RUNNER_MODE: "controller",
        LINKSENSE_RUNNER_SHARED_SECRET: "test-runner-secret-00000000000000",
        LINKSENSE_API_INTERNAL_URL: "http://api:4000",
        LINKSENSE_USER_DATA_ROOT: root,
      }), "01900000-0000-7000-8000-000000000001", "fixture")
      const creation = client.createContainer("slow-worker", spec)
      void creation.catch(() => undefined)
      const stalledCreation = client.createContainer("stalled-worker", spec)
      const rejected = vi.fn()
      void stalledCreation.catch(rejected)
      const start = expect(client.startContainer("pending-container")).rejects.toMatchObject({ kind: "timeout" })
      void start.catch(() => undefined)
      await requestsReceived
      await vi.advanceTimersByTimeAsync(15_000)
      await start
      await vi.advanceTimersByTimeAsync(95_000)
      await expect(creation).resolves.toEqual({ id: "slow-created-container", statusCode: 201 })
      await vi.advanceTimersByTimeAsync(9_999)
      expect(rejected).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(stalledCreation).rejects.toMatchObject({ kind: "timeout" })
    } finally {
      vi.useRealTimers()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("cancels a long disk scan and removes its probe before shutdown completes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-disk-cancel-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    let startedWaiting!: () => void
    const waiting = new Promise<void>((resolve) => { startedWaiting = resolve })
    let removed = false
    const server = createServer((request, response) => {
      request.resume()
      const url = request.url ?? ""
      if (url.includes("/wait?")) { startedWaiting(); return }
      response.writeHead(200, { "content-type": "application/json" })
      if (url.endsWith("/containers/json?all=1")) response.end("[]")
      else if (url.endsWith("/info")) response.end(JSON.stringify({ DockerRootDir: "/docker" }))
      else if (url.includes("/images/")) response.end(JSON.stringify({ Size: 0, GraphDriver: { Data: null } }))
      else if (url.includes("/containers/create?")) response.end(JSON.stringify({ Id: "disk-probe" }))
      else { if (request.method === "DELETE") removed = true; response.end("{}") }
    })
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve) })
    try {
      const abort = new AbortController()
      const client = new DockerEngineClient(socket, "v1.45", 1000)
      const result = client.collectDiskUsage({ project: "fixture", instance: "fixture", image: "worker", userDataRoot: "/fixture" }, abort.signal)
      await waiting
      abort.abort()
      await expect(result).resolves.toMatchObject({ total_bytes: null })
      expect(removed).toBe(true)
    } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) }
  })
  it("inspects a configured managed volume by its exact name", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    let requestPath: string | undefined
    const server = createServer((request, response) => {
      requestPath = request.url
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          Name: "linksense/user-data",
          Driver: "local",
          Labels: managedUserDataVolumeLabels(),
          Options: null,
        }),
      )
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 100)
      await expect(
        client.inspectVolume("linksense/user-data"),
      ).resolves.toBeUndefined()
      expect(requestPath).toBe("/v1.45/volumes/linksense%2Fuser-data")
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it.each([
    [
      "a bind-backed local volume",
      "local",
      { type: "none", o: "bind", device: "/srv/users" },
    ],
    ["a local volume with an arbitrary mount option", "local", { o: "uid=1000" }],
    ["a non-local volume driver", "nfs", null],
  ])("rejects %s", async (_case, driver, options) => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          Name: "linksense-user-data",
          Driver: driver,
          Labels: managedUserDataVolumeLabels(),
          Options: options,
        }),
      )
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 100)
      await expect(
        client.inspectVolume("linksense-user-data"),
      ).rejects.toThrow(
        "Docker user data volume must be an option-free local volume with production user-data labels",
      )
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it.each([
    ["missing labels", undefined],
    ["null labels", null],
    [
      "a wrong manager label",
      managedUserDataVolumeLabels({
        "com.linksense.managed-by": "manual",
      }),
    ],
    [
      "a wrong persistence label",
      managedUserDataVolumeLabels({
        "com.linksense.persistence": "temporary",
      }),
    ],
    [
      "a wrong role label",
      managedUserDataVolumeLabels({
        "com.linksense.role": "backups",
      }),
    ],
  ])("rejects a local volume with %s", async (_case, labels) => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          Name: "linksense-user-data",
          Driver: "local",
          Labels: labels,
          Options: null,
        }),
      )
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 100)
      await expect(
        client.inspectVolume("linksense-user-data"),
      ).rejects.toThrow(
        "Docker user data volume must be an option-free local volume with production user-data labels",
      )
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it("reads the authoritative container running state", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    let requestPath: string | undefined
    const server = createServer((request, response) => {
      requestPath = request.url
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ State: { Running: true } }))
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 100)
      await expect(
        client.inspectContainerRunning("container/id"),
      ).resolves.toBe(true)
      expect(requestPath).toBe("/v1.45/containers/container%2Fid/json")
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it.each([
    { name: "online CPU count", totalUsage: 300, onlineCpus: 2, perCpuUsage: undefined, cpuUsedCores: 0.4 },
    { name: "per-CPU counters", totalUsage: 300, onlineCpus: undefined, perCpuUsage: [0, 0], cpuUsedCores: 0.4 },
    { name: "idle container", totalUsage: 100, onlineCpus: 2, perCpuUsage: undefined, cpuUsedCores: 0 },
    { name: "reset counters", totalUsage: 99, onlineCpus: 2, perCpuUsage: undefined, cpuUsedCores: null },
    { name: "missing CPU count", totalUsage: 300, onlineCpus: undefined, perCpuUsage: [], cpuUsedCores: null },
  ])("reads resource stats with $name", async ({ totalUsage, onlineCpus, perCpuUsage, cpuUsedCores }) => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    let requestPath: string | undefined
    const server = createServer((request, response) => {
      requestPath = request.url
      response.writeHead(200, { "content-type": "application/json" })
      response.end(
        JSON.stringify({
          read: "2026-08-05T08:00:00.000Z",
          cpu_stats: {
            cpu_usage: {
              total_usage: totalUsage,
              percpu_usage: perCpuUsage,
            },
            system_cpu_usage: 2_000,
            online_cpus: onlineCpus,
          },
          precpu_stats: {
            cpu_usage: { total_usage: 100 },
            system_cpu_usage: 1_000,
          },
          memory_stats: {
            usage: 100 * 1024 * 1024,
            limit: 512 * 1024 * 1024,
            stats: { inactive_file: 4 * 1024 * 1024 },
          },
          pids_stats: { current: 17 },
        }),
      )
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 100)

      await expect(
        client.inspectContainerResourceStats("container/id"),
      ).resolves.toEqual({
        readAt: "2026-08-05T08:00:00.000Z",
        cpuUsedCores,
        memoryUsageBytes: 96 * 1024 * 1024,
        memoryLimitBytes: 512 * 1024 * 1024,
        pidsCurrent: 17,
      })
      expect(requestPath).toBe(
        "/v1.45/containers/container%2Fid/stats?stream=false",
      )
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it.each([
    { name: "NanoCpus", config: { NanoCpus: 4_000_000_000 }, cores: 4 },
    { name: "explicit CFS period", config: { CpuQuota: 25_000, CpuPeriod: 50_000 }, cores: 0.5 },
    { name: "default CFS period", config: { CpuQuota: 50_000 }, cores: 0.5 },
    { name: "overlapping CPU sets", config: { CpusetCpus: "8,0-3,2-5,8" }, cores: 7 },
    { name: "CPU set below the quota", config: { NanoCpus: 4_000_000_000, CpusetCpus: "0,3" }, cores: 2 },
    { name: "CPU set above the quota", config: { NanoCpus: 500_000_000, CpusetCpus: "0,3" }, cores: 0.5 },
    { name: "no configured limit", config: { CpuQuota: -1, CpuShares: 1024 }, cores: null },
  ])("reports the container CPU limit for $name", async ({ config, cores }) => {
    await withDockerInspection({
      NanoCpus: 0,
      CpuQuota: 0,
      CpuPeriod: 0,
      CpusetCpus: "",
      ...config,
    }, async (client) => {
      await expect(client.inspectContainerCpuLimit("container/id")).resolves.toBe(cores)
    })
  })

  it.each([
    { name: "missing CPU limit fields", config: {} },
    { name: "an invalid CPU set", config: { NanoCpus: 0, CpuQuota: 0, CpuPeriod: 0, CpusetCpus: "5-3" } },
  ])("rejects $name instead of reporting an unlimited CPU", async ({ config }) => {
    await withDockerInspection(config, async (client) => {
      await expect(client.inspectContainerCpuLimit("container/id")).rejects.toThrow()
    })
  })

  it("fails a half-open Unix socket request within the configured deadline", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    const server = createServer(() => {
      // Intentionally keep the response open to exercise the total deadline.
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 20)
      await expect(client.assertCompatible()).rejects.toBeInstanceOf(
        DockerEngineError,
      )
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  })

  it("rejects a configured API version that cannot express volume subpaths", async () => {
    const client = new DockerEngineClient("/missing/docker.sock", "v1.44", 20)
    await expect(client.assertCompatible()).rejects.toThrow(
      "Docker Engine API 1.45 or newer is required",
    )
  })

  it("rejects a truncated response immediately and still accepts the next request", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    let count = 0
    const server = createServer((_request, response) => {
      count += 1
      if (count === 1) {
        response.writeHead(200, { "content-length": "1000" })
        response.write('{"State":')
        response.socket?.end()
        return
      }
      response.end(JSON.stringify({ State: { Running: true } }))
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 200)
      await expect(client.inspectContainerRunning("test-container"))
        .rejects.toMatchObject({ message: "Docker Engine response failed", kind: "connection", statusCode: 200 })
      await expect(client.inspectContainerRunning("test-container")).resolves.toBe(true)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("rejects an oversized response while keeping the client usable", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
    roots.push(root)
    const socket = path.join(root, "docker.sock")
    const server = createServer((_request, response) => {
      response.end(Buffer.alloc(4 * 1024 * 1024 + 1))
    })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(socket, resolve)
    })
    try {
      const client = new DockerEngineClient(socket, "v1.45", 1_000)
      await expect(client.inspectContainerRunning("test-container"))
        .rejects.toThrow("Docker response is too large")
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

async function withDockerInspection(
  hostConfig: Record<string, unknown>,
  run: (client: DockerEngineClient) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "linksense-docker-socket-"))
  roots.push(root)
  const socket = path.join(root, "docker.sock")
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/v1.45/containers/container%2Fid/json") {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ HostConfig: hostConfig }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socket, resolve)
  })
  try {
    await run(new DockerEngineClient(socket, "v1.45", 100))
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
}

function managedUserDataVolumeLabels(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    "com.linksense.managed-by": "linksense-production",
    "com.linksense.persistence": "critical",
    "com.linksense.role": "user-data",
    ...overrides,
  }
}
