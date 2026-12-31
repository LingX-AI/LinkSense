import {
  DESKTOP_HANDOFF_KEY_HEADER,
  desktopHandoffDeviceKeySchema,
  desktopHandoffFollowupSchema,
  desktopHandoffReceiptInputSchema,
  desktopHandoffRegisterSchema,
  desktopHandoffSnapshotSchema,
  desktopHandoffTaskKeySchema,
} from "@linksense/shared";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { LinkSenseRedis } from "../../adapters/redis.js";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { sseCorsHeaders } from "../../lib/cors.js";
import { AppError } from "../../lib/errors.js";
import { ok } from "../../lib/http.js";
import { DesktopHandoffRepository } from "./repository.js";
import { DesktopHandoffService, handoffChannel, handoffStreamSignal } from "./service.js";

const uuid = z.uuid().transform((value) => value.toLowerCase());
const deviceParams = z.strictObject({ deviceId: uuid });
const localTaskParams = deviceParams.extend({ taskId: desktopHandoffTaskKeySchema });
const commandParams = deviceParams.extend({ requestId: uuid });
const publicTaskParams = z.strictObject({ id: uuid });
const receiptParams = publicTaskParams.extend({ requestId: uuid });
const listParams = z.strictObject({ cursor: uuid.optional() });
const heartbeatMs = 10_000;

type HandoffRedis = Pick<LinkSenseRedis, "client" | "duplicate">;

export const desktopHandoffRoutes: FastifyPluginAsync<{
  prisma: PrismaClient;
  redis: HandoffRedis;
  publicBaseUrl: string;
}> = async (app, { prisma, redis, publicBaseUrl }) => {
  const handoff = new DesktopHandoffService(
    new DesktopHandoffRepository(prisma),
    redis,
    () => app.log.warn("Desktop handoff transient state unavailable"),
  );
  const device = (request: FastifyRequest, id: string) => handoff.device(ownerId(request), id, deviceKey(request));

  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });
  app.addHook("preHandler", app.authenticate);

  app.post("/devices", { bodyLimit: 4096 }, async (request) => {
    const { name } = desktopHandoffRegisterSchema.parse(request.body);
    return ok(await handoff.register(ownerId(request), deviceKey(request), name), request);
  });

  app.delete("/devices/:deviceId", async (request) => {
    const { deviceId } = deviceParams.parse(request.params);
    await handoff.revoke(ownerId(request), deviceId, deviceKey(request));
    return ok({}, request);
  });

  app.put("/devices/:deviceId/tasks/:taskId", { bodyLimit: 1024 * 1024 }, async (request) => {
    const { deviceId, taskId } = localTaskParams.parse(request.params);
    const registeredDevice = await device(request, deviceId);
    const snapshot = desktopHandoffSnapshotSchema.parse(request.body);
    return ok(await handoff.saveSnapshot(registeredDevice, taskId, snapshot), request);
  });

  app.delete("/devices/:deviceId/tasks/:taskId", async (request) => {
    const { deviceId, taskId } = localTaskParams.parse(request.params);
    const registeredDevice = await device(request, deviceId);
    await handoff.removeTask(registeredDevice, taskId);
    return ok({}, request);
  });

  app.post("/devices/:deviceId/commands/:requestId/receipt", { bodyLimit: 4096 }, async (request) => {
    const { deviceId, requestId } = commandParams.parse(request.params);
    const registeredDevice = await device(request, deviceId);
    const { outcome } = desktopHandoffReceiptInputSchema.parse(request.body);
    await handoff.acknowledge(registeredDevice, requestId, outcome);
    return ok({}, request);
  });

  app.get("/devices/:deviceId/commands", { exposeHeadRoute: false }, async (request, reply) => {
    const { deviceId } = deviceParams.parse(request.params);
    const registeredDevice = await device(request, deviceId);

    const wake: { run?: () => void } = {};
    const stream = await openStream(request, reply, redis, handoffChannel(registeredDevice), publicBaseUrl, (signal) => {
      if (handoffStreamSignal(signal)) wake.run?.();
    });
    if (stream.closed.aborted) return;

    let leaseId: string;
    try {
      leaseId = await handoff.connect(registeredDevice);
    } catch {
      stream.close();
      return;
    }

    const release = () => {
      void handoff.disconnect(registeredDevice, leaseId).catch(() => {
        request.log.warn("Desktop handoff connection cleanup failed");
      });
    };
    if (stream.closed.aborted) {
      release();
      return;
    }
    stream.closed.addEventListener("abort", release, { once: true });
    try {
      await device(request, deviceId);
    } catch {
      stream.close();
      return;
    }
    if (!stream.event("ready", {})) return;

    wake.run = watchStream(request, stream, async () => {
      delete request.authUser;
      await app.authenticate(request);
      await device(request, deviceId);
      if (!await handoff.renew(registeredDevice, leaseId)) {
        stream.close();
        return;
      }
      stream.ping();
      for await (const command of handoff.commands(registeredDevice, leaseId)) {
        if (!stream.event("command", command)) break;
      }
    });
    wake.run();
  });

  app.get("/tasks", async (request) => {
    const { cursor } = listParams.parse(request.query);
    return ok({ items: await handoff.list(ownerId(request), cursor) }, request);
  });

  app.get("/tasks/:id", async (request) => {
    const { id } = publicTaskParams.parse(request.params);
    return ok(await handoff.detail(ownerId(request), id), request);
  });

  app.post("/tasks/:id/messages", { bodyLimit: 200 * 1024 }, async (request) => {
    const { id } = publicTaskParams.parse(request.params);
    const input = desktopHandoffFollowupSchema.parse(request.body);
    return ok(await handoff.enqueue(ownerId(request), id, input.request_id, input.text), request);
  });

  app.get("/tasks/:id/messages/:requestId", async (request) => {
    const { id, requestId } = receiptParams.parse(request.params);
    return ok(await handoff.receipt(ownerId(request), id, requestId), request);
  });

  app.get("/tasks/:id/events", { exposeHeadRoute: false }, async (request, reply) => {
    const { id } = publicTaskParams.parse(request.params);
    let source = await handoff.webSource(ownerId(request), id);

    const notify: { run?: () => void } = {};
    const stream = await openStream(request, reply, redis, handoffChannel(source), publicBaseUrl, (signal) => {
      if (handoffStreamSignal(signal, id)) notify.run?.();
    });
    if (stream.closed.aborted) return;

    const publishChange = () => { stream.event("change", {}); };
    notify.run = publishChange;
    publishChange();
    watchStream(request, stream, async () => {
      delete request.authUser;
      await app.authenticate(request);
      const current = await handoff.webSource(ownerId(request), id);
      // Presence can expire without a Redis signal when the API worker is lost.
      if (current.online !== source.online || current.updated !== source.updated) publishChange();
      source = current;
      stream.ping();
    });
  });
};

function ownerId(request: FastifyRequest): string {
  if (!request.authUser) throw new AppError("AUTH_REQUIRED");
  return request.authUser.id;
}

function deviceKey(request: FastifyRequest): string {
  const parsed = desktopHandoffDeviceKeySchema.safeParse(request.headers[DESKTOP_HANDOFF_KEY_HEADER]);
  if (!parsed.success) throw new AppError("FORBIDDEN");
  return parsed.data;
}

type HandoffStream = {
  closed: AbortSignal;
  event(name: "ready" | "command" | "change", data: object): boolean;
  ping(): void;
  close(): void;
};

async function openStream(
  request: FastifyRequest,
  reply: FastifyReply,
  redis: HandoffRedis,
  channel: string,
  publicBaseUrl: string,
  onSignal: (signal: string) => void,
): Promise<HandoffStream> {
  const subscriber = redis.duplicate();
  const controller = new AbortController();
  const response = reply.raw;
  let started = false;
  const cleanup = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    subscriber.disconnect();
  };
  const close = () => {
    cleanup();
    if (!response.destroyed) response.destroy();
  };
  const write = (data: string): boolean => {
    if (response.destroyed || controller.signal.aborted) return false;
    if (response.write(data)) return true;
    close();
    return false;
  };

  response.once("close", cleanup);
  subscriber.on("message", (_channel, signal: string) => {
    if (!controller.signal.aborted) onSignal(signal);
  });
  subscriber.on("error", () => {
    if (started) close();
  });

  try {
    await subscriber.connect();
    await subscriber.subscribe(channel);
  } catch {
    cleanup();
    if (response.destroyed) {
      reply.hijack();
      return { closed: controller.signal, event: () => false, ping: () => undefined, close };
    }
    throw new AppError("RUNNER_UNAVAILABLE");
  }

  reply.hijack();
  if (!response.destroyed) {
    started = true;
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      ...sseCorsHeaders(request.headers.origin, publicBaseUrl),
    });
    response.flushHeaders();
  } else {
    cleanup();
  }

  return {
    closed: controller.signal,
    event: (name, data) => write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
    ping: () => { write(": keepalive\n\n"); },
    close,
  };
}

function watchStream(request: FastifyRequest, stream: HandoffStream, work: () => Promise<void>): () => void {
  let running = false;
  let scheduled = false;
  const wake = () => {
    if (stream.closed.aborted) return;
    scheduled = true;
    if (running) return;
    running = true;
    void (async () => {
      while (scheduled && !stream.closed.aborted) {
        scheduled = false;
        await work();
      }
    })().catch(() => {
      request.log.warn("Desktop handoff stream closed");
      stream.close();
    }).finally(() => {
      running = false;
      if (scheduled) wake();
    });
  };

  const timer = setInterval(wake, heartbeatMs);
  timer.unref();
  stream.closed.addEventListener("abort", () => clearInterval(timer), { once: true });
  if (stream.closed.aborted) clearInterval(timer);
  return wake;
}
