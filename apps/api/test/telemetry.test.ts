import { randomBytes, randomUUID } from "node:crypto"
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Fastify from "fastify"
import { expect, it, onTestFinished, vi } from "vitest"

import type { PrismaClient } from "../src/generated/prisma/client.js"
import { errorDetails, normalizeError } from "../src/lib/errors.js"
import { registerAuthentication } from "../src/modules/auth/routes.js"
import { adminSystemRoutes } from "../src/modules/system/routes.js"
import { StatisticsClient } from "../src/modules/telemetry/client.js"
import { TelemetryService } from "../src/modules/telemetry/service.js"
import { authenticationPlugin } from "../src/plugins/authentication.js"
import type { AppServices } from "../src/services.js"
import { testConfig } from "./test-config.js"

const key = () => randomBytes(32).toString("hex")
const admin = randomUUID()
const day = 86_400_000

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "community-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const config = testConfig({ NODE_ENV: "production", LINKSENSE_TELEMETRY_STATE_DIR: dir })
  let settings: Record<string, unknown> = { system_initialized: true, organization_display_name: "Preserved" }
  const audit = vi.fn()
  const user = { id: admin, email: "admin@example.test", role: "admin", status: "active", authValidAfter: new Date(0) }
  const tx = {
    user: { findUnique: async () => user },
    $executeRaw: vi.fn(),
    auditLog: { create: audit },
    systemSetting: {
      findUnique: async () => ({ settingsJson: settings }),
      update: async ({ data }: { data: { settingsJson: Record<string, unknown> } }) => { settings = data.settingsJson },
    },
  }
  const db = { ...tx, $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as PrismaClient
  let now = 1_800_000_000_000
  const receipt = key()
  const network = vi.fn<typeof fetch>(async (url, options) => {
    if (options?.method === "DELETE") return Response.json({ receipt })
    if (String(url).endsWith("/permits/")) return Response.json({ permit: key(), expires: now / 1000 + 300 })
    if (String(url).endsWith("/heartbeat/")) return new Response(null, { status: 204 })
    return Response.json({ receipt })
  })
  const restart = () => new TelemetryService(db, config, new StatisticsClient(network), () => now)
  const service = restart()
  const update = async (action: "enable" | "disable" | "claim" | "retry_delete") =>
    service.update(admin, { action, expected_revision: (await service.status()).revision })
  return {
    config, service, db, restart, network, receipt, update, audit, user, now: () => now,
    tick: () => service.tick(new AbortController().signal),
    advance: (ms: number) => { now += ms },
    state: () => settings, restore: (value: unknown) => { settings = { ...settings, community_statistics: value } },
  }
}

it("B01 B03 defaults legacy settings to off, consumes one invitation and rejects stale consent", async () => {
  const f = await fixture()
  for (const value of [undefined, null, false]) {
    f.restore(value)
    expect(await f.service.status()).toMatchObject({ enabled: false, invite: value !== false, preview: { id: null } })
    await f.restart().tick(new AbortController().signal)
  }
  f.restore(null)
  const claimed = await f.update("claim")
  expect(claimed).toMatchObject({ enabled: false, invite: false })
  await expect(f.service.update(admin, { action: "claim", expected_revision: 0 })).rejects.toMatchObject({ code: "CONFLICT" })
  await f.update("disable")
  await expect(f.service.update(admin, { action: "enable", expected_revision: claimed.revision })).rejects.toMatchObject({ code: "CONFLICT" })
  expect(f.network).not.toHaveBeenCalled()
  expect(f.state().organization_display_name).toBe("Preserved")
  expect(f.audit).toHaveBeenCalledTimes(2)
})

it("B02 B05 C03 registers only a committed decision, shares the preview, and sends one current daily report", async () => {
  const f = await fixture()
  const authorized = await f.service.initialDecision()
  await f.tick()
  expect(f.network).not.toHaveBeenCalled()
  f.restore(authorized)
  const { preview } = await f.service.status()
  expect(preview).toMatchObject({ version: "v0.1.1", os: "unknown" })
  await f.tick()
  await f.restart().tick(new AbortController().signal)
  expect(f.network).toHaveBeenCalledTimes(2)
  const request = f.network.mock.calls[1]?.[1]
  expect(JSON.parse(String(request?.body))).toEqual({ ...preview, permit: expect.any(String) })
  expect(await f.service.status()).toMatchObject({ status: "active" })
  const publicState = JSON.stringify([await f.service.status(), f.audit.mock.calls, f.state()])
  expect(publicState).not.toContain(f.receipt)
  expect(publicState).not.toContain(new Headers(request?.headers).get("authorization")?.slice(7))
  f.advance(day - 1)
  await f.tick()
  expect(f.network).toHaveBeenCalledTimes(2)
  f.config.edition = "core"
  f.advance(1)
  await f.tick()
  expect(JSON.parse(String(f.network.mock.calls[2]?.[1]?.body))).toEqual({ ...preview, edition: "core" })
  expect(f.network.mock.calls[2]?.[1]?.method).toBe("PUT")
  f.advance(91 * day)
  f.network.mockResolvedValueOnce(new Response(null, { status: 403 }))
  await f.tick()
  expect(JSON.parse(String(f.network.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ id: preview.id, receipt: f.receipt })
})

it("writes directly to the four canonical HTTPS routes without redirects, cookies or caching", async () => {
  const f = await fixture()
  await f.update("enable")
  await f.tick()
  f.advance(day)
  await f.tick()
  await f.update("disable")
  expect(f.network.mock.calls.map(([url, init]) => [init?.method, url])).toEqual([
    ["POST", "https://linksense.org/api/stats/v1/permits/"],
    ["POST", "https://linksense.org/api/stats/v1/registrations/"],
    ["PUT", "https://linksense.org/api/stats/v1/heartbeat/"],
    ["DELETE", "https://linksense.org/api/stats/v1/registration/"],
  ])
  for (const [, init] of f.network.mock.calls) {
    expect(init).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store" })
  }
})

it.each([
  { NODE_ENV: "development" }, { NODE_ENV: "test" },
  { CI: "true" }, { VITEST: "true" }, { LINKSENSE_TELEMETRY_DISABLED: "true" },
])("C06 prevents writes with an existing production grant under %j", async overrides => {
  const f = await fixture()
  await f.update("enable")
  await f.tick()
  expect(await f.service.status()).toMatchObject({ status: "active" })
  f.network.mockClear()
  f.advance(day)
  const config = testConfig({
    NODE_ENV: "production", LINKSENSE_TELEMETRY_STATE_DIR: f.config.telemetry.stateDir, ...overrides,
  })
  const blocked = new TelemetryService(f.db, config, new StatisticsClient(f.network), f.now)
  await blocked.tick(new AbortController().signal)
  const status = await blocked.status()
  expect(status.status).toBe("disabled")
  await expect(blocked.update(admin, { action: "disable", expected_revision: status.revision }))
    .rejects.toMatchObject({ code: "FORBIDDEN" })
  expect(f.network).not.toHaveBeenCalled()
})

it("B05 withdraws locally before deleting, retries only on request and preserves a counted identity", async () => {
  const f = await fixture()
  const { preview } = await f.update("enable")
  await f.tick()
  const original = f.state().community_statistics
  f.network.mockImplementationOnce(async () => {
    expect((await f.service.status()).enabled).toBe(false)
    throw new Error("offline")
  })
  expect(await f.update("disable")).toMatchObject({ status: "unconfirmed", enabled: false })
  f.advance(3 * day)
  await f.tick()
  expect(f.network).toHaveBeenCalledTimes(3)
  expect(JSON.parse(String(f.network.mock.calls[2]?.[1]?.body))).toEqual({ id: preview.id })
  f.network.mockResolvedValueOnce(Response.json({ receipt: null }))
  expect(await f.update("retry_delete")).toMatchObject({ status: "off" })
  const resumed = await f.update("enable")
  expect(resumed.preview.id).toBe(preview.id)
  await f.tick()
  expect(JSON.parse(String(f.network.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ receipt: f.receipt })
  const headers = (i: number) => new Headers(f.network.mock.calls.at(i)?.[1]?.headers).get("authorization")
  expect(headers(1) === headers(-1)).toBe(false)
  f.restore(original)
  await f.tick()
  expect(await f.service.status()).toMatchObject({ status: "unbound", enabled: false })
  expect(f.network).toHaveBeenCalledTimes(6)
})

it("B05 a withdrawal while acquiring a permit cancels the pending registration", async () => {
  const f = await fixture()
  await f.update("enable")
  f.network.mockImplementationOnce(async () => {
    await f.update("disable")
    return Response.json({ permit: key(), expires: 1_800_000_300 })
  })
  await f.tick()
  expect(f.network.mock.calls.map(call => call[1]?.method)).toEqual(["POST", "DELETE"])
  expect(await f.service.status()).toMatchObject({ enabled: false, status: "off" })
})

it("C04 refuses to send if the deployment marker becomes read-only", async () => {
  const f = await fixture()
  await f.update("enable")
  const dir = f.config.telemetry.stateDir
  if (!dir) throw new Error("Missing test directory")
  await chmod(join(dir, "community-consent"), 0o400)
  await f.tick()
  expect(await f.service.status()).toMatchObject({ enabled: false, status: "unbound" })
  expect(f.network).not.toHaveBeenCalled()
})

it("C04 withdrawal removes the grant without requiring a replacement file", async () => {
  const f = await fixture()
  await f.update("enable")
  const previous = f.state().community_statistics
  const dir = f.config.telemetry.stateDir
  if (!dir) throw new Error("Missing test directory")
  expect(await readdir(dir)).toEqual(["community-consent"])
  await f.update("disable")
  expect(await readdir(dir)).toEqual([])
  f.restore(previous)
  await f.tick()
  expect(f.network).not.toHaveBeenCalled()
  expect((await f.service.status()).enabled).toBe(false)
})

it("B04 audits the final reauthorization after a deployment loses its marker", async () => {
  const f = await fixture()
  await f.update("enable")
  await f.tick()
  const dir = f.config.telemetry.stateDir
  if (!dir) throw new Error("Missing test directory")
  await rm(join(dir, "community-consent"))
  expect(await f.update("enable")).toMatchObject({ status: "pending", enabled: true })
  expect(f.audit.mock.calls.at(-1)?.[0].data.metadataJson).toMatchObject({ action: "enable", enabled: true })
})

it("B04 does not audit an unwritable grant as enabled", async () => {
  const f = await fixture()
  const dir = f.config.telemetry.stateDir
  if (!dir) throw new Error("Missing test directory")
  await rm(dir, { recursive: true })
  expect((await f.update("enable")).status).toBe("unbound")
  expect(f.audit.mock.calls.at(-1)?.[0].data.metadataJson).toMatchObject({ action: "enable", enabled: false })
})

it("B06 C04 policy, database-only restore and corrupt consent never authorize transmission", async () => {
  const f = await fixture()
  await f.update("enable")
  const previous = f.state().community_statistics
  f.config.telemetry.disabled = true
  await f.service.suspend()
  await expect(f.update("enable")).rejects.toMatchObject({ code: "FORBIDDEN" })
  await expect(f.update("disable")).rejects.toMatchObject({ code: "FORBIDDEN" })
  await f.tick()
  expect(await f.service.initialDecision()).toBe(false)
  f.config.telemetry.disabled = false
  f.restore(previous)
  await f.tick()
  expect(await f.service.status()).toMatchObject({ status: "unbound", enabled: false })
  f.restore({ enabled: true })
  await expect(f.tick()).rejects.toMatchObject({ code: "CONFLICT" })
  expect(f.network).not.toHaveBeenCalled()
})

it("B06 revokes the database grant even if the policy takes the binding volume offline", async () => {
  const f = await fixture()
  await f.update("enable")
  await f.tick()
  expect((await f.service.status()).status).toBe("active")
  f.network.mockClear()
  const disabled = new TelemetryService(f.db, {
    ...f.config, telemetry: { ...f.config.telemetry, disabled: true, stateDir: undefined },
  }, new StatisticsClient(f.network))
  await disabled.suspend()
  f.advance(2 * day)
  await f.restart().tick(new AbortController().signal)
  expect(f.network).not.toHaveBeenCalled()
  expect(await f.service.status()).toMatchObject({ enabled: false, status: "unbound" })
})

it("B07 cancels an unavailable endpoint at the request deadline and leaves no immediate retry", async () => {
  const f = await fixture()
  await f.update("enable")
  const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort())
  onTestFinished(() => { deadline.mockRestore() })
  f.network.mockImplementationOnce(async (_url, init) => {
    init?.signal?.throwIfAborted()
    return Response.json({ permit: key(), expires: 1_800_000_300 })
  })
  await f.tick()
  await f.tick()
  expect(deadline).toHaveBeenCalledWith(4000)
  expect(f.network).toHaveBeenCalledTimes(1)
  expect((await f.service.status()).status).toBe("failed")
})

it.each([302, 429, 500, 200])("B07 fails closed on %i or invalid permits and avoids a retry backlog", async status => {
  const f = await fixture()
  await f.update("enable")
  f.network.mockResolvedValueOnce(Response.json({ invalid: true }, { status }))
  await f.tick()
  await f.tick()
  expect(f.network).toHaveBeenCalledTimes(1)
  expect(await f.service.status()).toMatchObject({ status: "failed" })
  f.advance(2 * day)
  await f.tick()
  expect(f.network).toHaveBeenCalledTimes(3)
  expect(await f.service.status()).toMatchObject({ status: "active" })
})

it("B04 rechecks the active administrator and refuses extraneous fields on both management routes", async () => {
  const f = await fixture()
  const app = Fastify()
  onTestFinished(() => app.close())
  await registerAuthentication(app, { jwtSecret: key() })
  await app.register(authenticationPlugin, { prisma: f.db })
  app.setErrorHandler((error, _request, reply) => {
    const failure = normalizeError(error)
    void reply.code(errorDetails(failure.code, "zh-CN").status).send({ code: failure.code })
  })
  await app.register(adminSystemRoutes, {
    prefix: "/api/v1/admin", services: { telemetry: f.service } as unknown as AppServices,
  })
  const url = "/api/v1/admin/telemetry"
  const request = (payload?: object) => app.inject({
    url, method: payload ? "PATCH" : "GET", ...(payload && { payload }),
    headers: { authorization: "Bearer " + app.jwt.sign({
      sub: admin, email: f.user.email, role: f.user.role,
      auth_valid_after: f.user.authValidAfter.toISOString(), exp: Math.floor(Date.now() / 1000) + 60,
    }) },
  })
  const body = { action: "enable", expected_revision: 0 }
  expect((await app.inject({ url })).statusCode).toBe(401)
  for (const input of [undefined, body]) {
    f.user.role = "user"
    expect((await request(input)).statusCode).toBe(403)
    f.user.role = "admin"
    f.user.status = "disabled"
    expect((await request(input)).statusCode).toBe(401)
    f.user.status = "active"
  }
  expect((await request({ ...body, token: "invalid" })).statusCode).toBe(400)
  expect(f.audit).not.toHaveBeenCalled()
  expect((await request(body)).statusCode).toBe(200)
  const result = await request()
  expect(result.json().data).toMatchObject({ status: "pending" })
  expect(result.headers["cache-control"]).toContain("no-store")
  expect(f.audit).toHaveBeenCalledTimes(1)
})
