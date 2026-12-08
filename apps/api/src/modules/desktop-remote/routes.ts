import {
  DESKTOP_REMOTE_PROMPT_MAX_BYTES,
  desktopRemoteCommandInputSchema,
  desktopRemoteHostConnectInputSchema,
  desktopRemoteHostConnectionInputSchema,
  desktopRemoteHostSyncInputSchema,
} from "@linksense/shared"
import type { FastifyPluginAsync, FastifyRequest } from "fastify"
import type { Redis } from "ioredis"

import { sha256 } from "../../lib/crypto.js"
import { AppError } from "../../lib/errors.js"
import { ok } from "../../lib/http.js"
import { RedisDesktopRemoteStore } from "./store.js"

type DesktopRemoteOptions = {
  redis: Redis
  instanceId(): Promise<string>
  credentialMasterKey: string
  credentialKeyId: string
}

export const desktopRemoteRoutes: FastifyPluginAsync<DesktopRemoteOptions> = async (app, options) => {
  const store = new RedisDesktopRemoteStore(options.redis, options.credentialMasterKey, options.credentialKeyId)
  app.addHook("onRequest", async (request, reply) => {
    reply.header("cache-control", "no-store")
    await app.authenticate(request)
  })

  async function scope(request: FastifyRequest): Promise<string> {
    const user = request.authUser
    if (!user) throw new AppError("AUTH_REQUIRED")
    return sha256(JSON.stringify([await options.instanceId(), user.id, user.authValidAfter.toISOString()]))
  }

  app.get("/connection", async (request) =>
    ok(await store.status(await scope(request)), request),
  )
  // One UTF-8 byte can occupy up to six bytes when escaped in JSON.
  app.post("/commands", { bodyLimit: 6 * DESKTOP_REMOTE_PROMPT_MAX_BYTES + 2048 }, async (request) => {
    const input = desktopRemoteCommandInputSchema.parse(request.body)
    return ok(await store.enqueue(await scope(request), input), request)
  })
  app.post("/host/connect", { bodyLimit: 4096 }, async (request) => {
    const input = desktopRemoteHostConnectInputSchema.parse(request.body)
    await store.connect(await scope(request), input)
    return ok(null, request)
  })
  app.post("/host/sync", { bodyLimit: 4096 }, async (request) => {
    const input = desktopRemoteHostSyncInputSchema.parse(request.body)
    return ok({ command: await store.sync(await scope(request), input) }, request)
  })
  app.delete("/host/connection", { bodyLimit: 1024 }, async (request) => {
    const input = desktopRemoteHostConnectionInputSchema.parse(request.body)
    await store.disconnect(await scope(request), input)
    return ok(null, request)
  })
}
