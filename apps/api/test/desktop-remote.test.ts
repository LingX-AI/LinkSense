import { randomBytes, randomUUID } from "node:crypto"
import jwt from "@fastify/jwt"
import {
  DESKTOP_REMOTE_PATH,
  desktopRemoteStatusSchema,
  type DesktopRemoteCommand,
} from "@linksense/shared"
import Fastify from "fastify"
import type { Redis } from "ioredis"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import type { PrismaClient } from "../src/generated/prisma/client.js"
import { sha256 } from "../src/lib/crypto.js"
import { sendAppError } from "../src/lib/http.js"
import { desktopRemoteRoutes } from "../src/modules/desktop-remote/routes.js"
import { authenticationPlugin } from "../src/plugins/authentication.js"
import { registerClientBuildGuard } from "../src/plugins/client-build.js"
import { createRedisFixture } from "./fixtures/redis.js"

const applications: ReturnType<typeof Fastify>[] = []
const replicaClients: Redis[] = []
let redis: Awaited<ReturnType<typeof createRedisFixture>>
const empty = { connection: null, task: null, request: null }

beforeAll(async () => { redis = await createRedisFixture() })
afterEach(async () => {
  await Promise.all(applications.splice(0).map(app => app.close()))
  for (const client of replicaClients.splice(0)) client.disconnect()
})
afterAll(async () => { await redis?.close() })

function user() {
  return {
    id: randomUUID(), email: "desktop@example.test", name: "Desktop owner",
    role: "user", status: "active", preferredLocale: "en-US", avatarObjectKey: null,
    authValidAfter: new Date(0),
  }
}

async function fixture() {
  const owner = user()
  const other = user()
  const instanceId = randomBytes(32).toString("hex")
  const masterKey = randomBytes(32).toString("base64")
  const jwtSecret = randomUUID()
  async function createApp(instance = instanceId, client = redis.client) {
    const app = Fastify()
    applications.push(app)
    registerClientBuildGuard(app, "b".repeat(64))
    app.setErrorHandler((error, request, reply) => sendAppError(reply, request, error))
    await app.register(jwt, { secret: jwtSecret, sign: { expiresIn: "5m" } })
    await app.register(authenticationPlugin, {
      prisma: { user: { findUnique: async ({ where }: { where: { id: string } }) =>
        [owner, other].find(candidate => candidate.id === where.id) } } as unknown as PrismaClient,
    })
    await app.register(desktopRemoteRoutes, {
      prefix: DESKTOP_REMOTE_PATH, redis: client, instanceId: async () => instance,
      credentialMasterKey: masterKey, credentialKeyId: "test",
    })
    return app
  }
  const app = await createApp()
  const token = (current = owner) => app.jwt.sign({
    sub: current.id, email: current.email, role: current.role,
    auth_valid_after: current.authValidAfter.toISOString(),
  })
  const authorization = token()
  const request = (
    method: "GET" | "POST" | "DELETE",
    path: string,
    payload?: object,
    bearer = authorization,
    target = app,
  ) => target.inject({
    method, url: `${DESKTOP_REMOTE_PATH}${path}`,
    ...(payload && { payload }),
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  })
  const host = { connection_id: randomUUID(), secret: randomBytes(32).toString("base64url") }
  const connection = { ...host, folder_name: "Selected folder", platform: "darwin" }
  const task = { thread_id: randomUUID(), turn_id: "turn-1" }
  const key = `linksense:desktop-remote:{${sha256(JSON.stringify([instanceId, owner.id, owner.authValidAfter.toISOString()]))}}`
  let sequence = 0
  return {
    owner, other, host, task, connection, request, token, createApp, authorization,
    leaseKey: `${key}:lease`, pendingKey: `${key}:pending`,
    connect: () => request("POST", "/host/connect", connection),
    status: async () => desktopRemoteStatusSchema.parse((await request("GET", "/connection")).json().data),
    enqueue: (command: DesktopRemoteCommand) => request("POST", "/commands", { connection_id: host.connection_id, command }),
    sync: (payload: object, bearer = authorization, target = app, order = ++sequence) =>
      request("POST", "/host/sync", { ...payload, sequence: order }, bearer, target),
  }
}

function start(): Extract<DesktopRemoteCommand, { kind: "start" }> {
  return { id: randomUUID(), kind: "start", model: "fixture-model", prompt: "Private fixture prompt" }
}

describe("desktop remote work routes with Redis", () => {
  it("launches, stops and continues the registered task through the same-account mailbox", async () => {
    const f = await fixture()
    const command = start()
    const sync = (task: object | null, result?: object) =>
      f.sync({ ...f.host, task, ...(result && { result }) })

    expect(await f.status()).toEqual(empty)
    const connected = await f.connect()
    expect(connected.statusCode).toBe(200)
    expect(connected.headers["cache-control"]).toBe("no-store")
    expect(connected.json()).toMatchObject({ success: true, data: null })
    expect(await f.status()).toEqual({
      ...empty, connection: { id: f.host.connection_id, platform: "darwin", folder_name: "Selected folder" },
    })
    expect((await f.enqueue(command)).json().data.request).toEqual({ id: command.id, status: "pending" })
    expect(await redis.client.hget(f.leaseKey, "state")).not.toContain(f.host.secret)
    expect(await redis.client.hget(f.leaseKey, "state")).not.toContain("Private fixture prompt")
    const encrypted = await redis.client.get(f.pendingKey)
    expect(encrypted).toBeTruthy()
    expect(encrypted).not.toContain("Private fixture prompt")
    expect(await redis.client.pttl(f.pendingKey)).toBeLessThanOrEqual(20_000)
    expect((await sync(null)).json()).toMatchObject({ success: true, data: { command } })
    expect(await redis.client.get(f.pendingKey)).toBeNull()
    expect((await f.status()).request).toEqual({ id: command.id, status: "processing" })
    const running = { ...f.task, status: "running" }
    await sync(running, { id: command.id, status: "accepted" })
    expect(await f.status()).toMatchObject({ task: running, request: { id: command.id, status: "accepted" } })

    const next = { ...start(), kind: "continue" as const, thread_id: f.task.thread_id }
    expect((await f.enqueue(start())).statusCode).toBe(409)
    expect((await f.enqueue(next)).statusCode).toBe(409)
    const stop = { ...f.task, id: randomUUID(), kind: "stop" as const }
    expect((await f.enqueue({ ...stop, turn_id: "stale" })).statusCode).toBe(409)
    expect((await f.enqueue(stop)).statusCode).toBe(200)
    expect((await sync({ ...running, status: "waiting" })).json().data.command).toEqual(stop)
    const terminal = { ...running, status: "interrupted" }
    await sync(terminal, { id: stop.id, status: "accepted" })
    expect((await f.enqueue({ ...next, thread_id: randomUUID() })).statusCode).toBe(409)
    expect((await f.enqueue(next)).statusCode).toBe(200)
    expect((await sync(terminal)).json().data.command).toEqual(next)
    await sync({ ...terminal, status: "failed" }, { id: next.id, status: "failed" })
    expect((await f.status()).request).toMatchObject({ id: next.id, status: "failed" })
    expect((await f.request("DELETE", "/host/connection", f.host)).json().data).toBeNull()
    expect(await f.status()).toEqual(empty)
  })

  it("authenticates every route and isolates accounts, grants, server instances and auth rotation", async () => {
    const f = await fixture()
    const sync = { ...f.host, task: null }
    const input = { connection_id: f.host.connection_id, command: start() }
    for (const [method, path, payload] of [
      ["GET", "/connection", undefined],
      ["POST", "/commands", input],
      ["POST", "/host/connect", f.connection],
      ["POST", "/host/sync", sync],
      ["DELETE", "/host/connection", f.host],
    ] as const) {
      const response = await f.request(method, path, payload, "")
      expect(response.statusCode).toBe(401)
      expect(response.headers["cache-control"]).toBe("no-store")
    }
    expect((await f.connect()).statusCode).toBe(200)
    expect((await f.connect()).statusCode).toBe(200)
    expect((await f.request("POST", "/host/connect", { ...f.connection, connection_id: randomUUID() })).statusCode).toBe(409)
    for (const field of ["connection_id", "secret"] as const) {
      const wrong = { ...f.host, [field]: field === "secret" ? "w".repeat(43) : randomUUID() }
      expect((await f.sync({ ...wrong, task: null })).statusCode).toBe(403)
      expect((await f.request("DELETE", "/host/connection", wrong)).statusCode).toBe(403)
    }
    const other = f.token(f.other)
    expect((await f.request("GET", "/connection", undefined, other)).json().data).toEqual(empty)
    expect((await f.request("POST", "/commands", input, other)).statusCode).toBe(409)
    expect((await f.sync(sync, other)).statusCode).toBe(403)
    const otherInstance = await f.createApp(randomBytes(32).toString("hex"))
    expect((await f.request("GET", "/connection", undefined, f.authorization, otherInstance)).json().data).toEqual(empty)
    expect((await f.sync(sync, f.authorization, otherInstance)).statusCode).toBe(403)
    expect((await f.request("POST", "/commands", input)).statusCode).toBe(200)
    f.owner.authValidAfter = new Date(1)
    expect((await f.sync(sync)).json().error_code).toBe("AUTH_SESSION_EXPIRED")
    const renewed = f.token()
    expect((await f.request("GET", "/connection", undefined, renewed)).json().data).toEqual(empty)
    expect((await f.sync(sync, renewed)).statusCode).toBe(403)
  })

  it("admits one command and delivers it once across racing API replicas and duplicate retries", async () => {
    const f = await fixture()
    const replicaClient = redis.client.duplicate({ lazyConnect: true })
    replicaClients.push(replicaClient)
    await replicaClient.connect()
    const replica = await f.createApp(undefined, replicaClient)
    const first = start()
    const second = start()
    await f.connect()
    const enqueue = (command: DesktopRemoteCommand, app?: typeof replica) => f.request(
      "POST", "/commands", { connection_id: f.host.connection_id, command }, f.authorization, app,
    )
    const admission = await Promise.all([enqueue(first), enqueue(second, replica)])
    expect(admission.map(response => response.statusCode).sort()).toEqual([200, 409])
    const claimed = admission[0]?.statusCode === 200 ? first : second
    expect((await enqueue(claimed, replica)).json().data.request).toMatchObject({ id: claimed.id, status: "pending" })
    expect((await enqueue({ ...claimed, id: claimed.id.toUpperCase() }, replica)).json().data.request)
      .toEqual({ id: claimed.id, status: "pending" })
    expect((await enqueue({ ...claimed, kind: "start", model: "different", prompt: "Different" }, replica)).statusCode).toBe(409)
    const poll = (app?: typeof replica, result?: object) => f.sync(
      { ...f.host, task: null, ...(result && { result }) }, f.authorization, app,
    )
    const results = await Promise.all([poll(), poll(replica), poll(), poll(replica)])
    expect(results.map(response => response.statusCode)).toEqual([200, 200, 200, 200])
    expect(results.map(response => response.json().data.command).filter(Boolean)).toEqual([claimed])
    expect((await enqueue(claimed, replica)).json().data.request).toMatchObject({ id: claimed.id, status: "processing" })
    expect((await poll()).json().data.command).toBeNull()
    await poll(replica, { id: claimed.id, status: "accepted" })
    await poll(undefined, { id: claimed.id, status: "failed" })
    expect((await f.status()).request).toEqual({ id: claimed.id, status: "accepted" })
    expect((await enqueue(start())).statusCode).toBe(200)
    expect((await enqueue(claimed, replica)).statusCode).toBe(409)
    expect((await enqueue({ ...claimed, id: claimed.id.toUpperCase() }, replica)).statusCode).toBe(409)
  })

  it("ignores delayed and repeated host syncs without changing state, delivering commands or extending the lease", async () => {
    const f = await fixture()
    const replica = await f.createApp()
    const command = start()
    const completed = { ...f.task, status: "completed" }
    const baseSequence = Number.MAX_SAFE_INTEGER - 4
    const stale = { ...f.host, task: null, result: { id: command.id, status: "failed" } }
    await f.connect()
    await f.enqueue(command)
    expect((await f.sync({ ...f.host, task: null }, undefined, undefined, baseSequence)).json().data.command).toEqual(command)
    const latest = { ...f.host, task: completed }
    expect((await f.sync(latest, undefined, undefined, baseSequence + 2)).statusCode).toBe(200)
    expect(await redis.client.pexpire(f.leaseKey, 10_000)).toBe(1)
    for (const sequence of [baseSequence + 1, baseSequence + 2]) {
      const response = await f.sync(stale, undefined, replica, sequence)
      expect(response.statusCode).toBe(200)
      expect(response.json().data.command).toBeNull()
    }
    expect(await f.status()).toMatchObject({ task: completed, request: { id: command.id, status: "processing" } })
    const ttl = await redis.client.pttl(f.leaseKey)
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(10_000)

    const accepted = { ...latest, result: { id: command.id, status: "accepted" } }
    expect((await f.sync(accepted, undefined, undefined, baseSequence + 3)).statusCode).toBe(200)
    expect(await f.status()).toMatchObject({ task: completed, request: { id: command.id, status: "accepted" } })
    const next = start()
    expect((await f.enqueue(next)).statusCode).toBe(200)
    expect((await f.sync(stale, undefined, replica, baseSequence + 3)).json().data.command).toBeNull()
    expect((await f.status()).request).toEqual({ id: next.id, status: "pending" })
    expect((await f.sync(latest, undefined, replica, baseSequence + 4)).json().data.command).toEqual(next)
  })

  it("rejects a pending stop when the desktop reports a different turn at claim time", async () => {
    const f = await fixture()
    const active = { ...f.task, status: "running" }
    const stop = { ...f.task, id: randomUUID(), kind: "stop" as const }
    await f.connect()
    await f.sync({ ...f.host, task: active })
    expect((await f.enqueue(stop)).statusCode).toBe(200)
    const latest = { ...active, turn_id: "turn-2" }
    expect((await f.sync({ ...f.host, task: latest })).json().data.command).toBeNull()
    expect(await f.status()).toMatchObject({ task: latest, request: { id: stop.id, status: "failed" } })
    expect(await redis.client.get(f.pendingKey)).toBeNull()
  })

  it.each(["accepted", "failed"] as const)(
    "reconciles the current unknown claim as %s using late native evidence",
    async status => {
      const f = await fixture()
      const command = start()
      const report = (id: string, status: string) =>
        f.sync({ ...f.host, task: null, result: { id, status } })
      await f.connect()
      await f.enqueue(command)
      const claim = await report(command.id, "accepted")
      expect(claim.json().data.command).toEqual(command)
      expect((await f.status()).request).toEqual({ id: command.id, status: "processing" })

      expect((await report(command.id, "unknown")).json().data.command).toBeNull()
      expect((await report(randomUUID(), status)).json().data.command).toBeNull()
      expect((await f.status()).request).toEqual({ id: command.id, status: "unknown" })
      expect((await report(command.id, status)).json().data.command).toBeNull()
      expect((await f.status()).request).toEqual({ id: command.id, status })
      await report(command.id, "unknown")
      expect((await f.enqueue(command)).json().data.request).toEqual({ id: command.id, status })
      expect(await redis.client.get(f.pendingKey)).toBeNull()
    },
  )

  it("ignores late evidence after a newer command or host grant supersedes it", async () => {
    const f = await fixture()
    const older = start()
    const current = start()
    await f.connect()
    await f.enqueue(older)
    await f.sync({ ...f.host, task: null })
    await f.sync({ ...f.host, task: null, result: { id: older.id, status: "unknown" } })
    expect((await f.enqueue(current)).statusCode).toBe(200)
    const late = { ...f.host, task: null, result: { id: older.id, status: "accepted" } }
    expect((await f.sync(late)).json().data.command).toEqual(current)
    expect((await f.status()).request).toEqual({ id: current.id, status: "processing" })

    await f.request("DELETE", "/host/connection", f.host)
    const fresh = { ...f.connection, connection_id: randomUUID(), secret: randomBytes(32).toString("base64url") }
    expect((await f.request("POST", "/host/connect", fresh)).statusCode).toBe(200)
    expect((await f.sync(late)).statusCode).toBe(403)
    expect(await f.status()).toMatchObject({ connection: { id: fresh.connection_id }, request: null })
  })

  it("expires undelivered prompts, classifies lost claims as unknown and fences expired connection IDs", async () => {
    const f = await fixture()
    const undelivered = start()
    await f.connect()
    const ttl = await redis.client.pttl(f.leaseKey)
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(50_000)
    await f.enqueue(undelivered)
    expect(await redis.client.pexpireat(f.pendingKey, 1)).toBe(1)
    expect((await f.status()).request).toEqual({ id: undelivered.id, status: "failed" })
    expect((await f.sync({ ...f.host, task: null })).json().data.command).toBeNull()

    const lostClaim = start()
    await f.enqueue(lostClaim)
    await f.sync({ ...f.host, task: null })
    const raw = await redis.client.hget(f.leaseKey, "state")
    if (!raw) throw new Error("test lease missing")
    const lease = JSON.parse(raw)
    lease.request.deadline = 1
    await redis.client.hset(f.leaseKey, "state", JSON.stringify(lease))
    expect((await f.status()).request).toEqual({ id: lostClaim.id, status: "unknown" })
    expect((await f.sync({ ...f.host, task: null })).json().data.command).toBeNull()

    expect((await f.enqueue(start())).statusCode).toBe(200)
    await redis.client.pexpireat(f.leaseKey, 1)
    expect((await f.sync({ ...f.host, task: null })).statusCode).toBe(403)
    const fresh = { ...f.connection, connection_id: randomUUID(), secret: randomBytes(32).toString("base64url") }
    expect((await f.request("POST", "/host/connect", fresh)).statusCode).toBe(200)
    expect((await f.enqueue(start())).statusCode).toBe(409)
    expect((await f.sync({ connection_id: fresh.connection_id, secret: fresh.secret, task: null }, undefined, undefined, 1)).json().data.command).toBeNull()
    expect(await redis.client.get(f.pendingKey)).toBeNull()
  })

  it("rejects sensitive projection data before replacing the current task", async () => {
    const f = await fixture()
    await f.connect()
    const response = await f.sync({
      ...f.host, task: { ...f.task, status: "running", output: "Private fixture output" },
    })
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain("Private fixture output")
    expect((await f.status()).task).toBeNull()
  })
})
