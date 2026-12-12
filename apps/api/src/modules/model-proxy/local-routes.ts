import { addAbortListener } from "node:events";
import rateLimit from "@fastify/rate-limit";
import {
  desktopLocalModelGrantInputSchema,
  desktopLocalModelGrantResultSchema,
  desktopLocalModelGrantTokenSchema,
  modelIdentifierSchema,
  modelProviderProtocolModeSchema,
  type Locale,
} from "@linksense/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { z } from "zod";

import { hmacSha256, randomToken, sha256 } from "../../lib/crypto.js";
import { AppError, errorDetails, normalizeError } from "../../lib/errors.js";
import { ok } from "../../lib/http.js";
import { resolveLocale } from "../../lib/locale.js";
import type { AuthUser } from "../../plugins/authentication.js";
import type { AuthService } from "../auth/service.js";
import type { PrivacyMaskingSettingsService } from "../privacy-masking/service.js";
import type { SensitiveDataSettingsService } from "../sensitive-data/settings.js";
import type { ModelProviderSettingsService } from "../system/model-provider-settings.js";
import type { CreditLimitService } from "../usage/credit-limit.js";
import type { ModelUsageRecorder } from "../usage/model-usage.js";
import { forwardLocalModel, providerWireError } from "./local-service.js";
import { reserveLocalModelSlot } from "./request-slots.js";
import { projectModelProxyRequest } from "./request.js";
import { requestDeadline, requestDeadlineMs, requestLimit, streamIdleDeadlineMs } from "./routes.js";
import { withinModelDeadline } from "./service.js";

const grantLifetimeSeconds = 60;
const grantDeadlineMs = 10_000;
const grantSchema = z.strictObject({
  ownerId: z.uuid(),
  authValidAfter: z.iso.datetime(),
  model: modelIdentifierSchema,
  revision: z.number().int().positive(),
  protocolMode: modelProviderProtocolModeSchema,
});
type Grant = z.infer<typeof grantSchema>;
type LocalModelOptions = {
  auth: Pick<AuthService, "getCurrentUser">;
  settings: Pick<ModelProviderSettingsService, "resolveDesktopLocalModelGrant" | "resolveDesktopProxyProvider">;
  creditLimits: Pick<CreditLimitService, "assertCanStartTask">;
  privacyMasking: Pick<PrivacyMaskingSettingsService, "runtimeForUser">;
  sensitiveData: Pick<SensitiveDataSettingsService, "read">;
  usage: ModelUsageRecorder;
  redis: Redis;
  rateLimitSecret: string;
  defaultLocale: Locale;
  setupDeadlineMs?: number;
  streamIdleDeadlineMs?: number;
  fetcher?: typeof fetch;
};

function grantKey(token: string): string {
  return `linksense:desktop-local-model-grant:${sha256(token)}`;
}

function authenticatedActor(request: FastifyRequest): AuthUser {
  if (!request.authUser) throw new AppError("AUTH_REQUIRED");
  return request.authUser;
}

function rejectQuery(request: FastifyRequest): void {
  if (request.url.includes("?")) throw new AppError("VALIDATION_ERROR");
}

export const desktopLocalModelRoutes: FastifyPluginAsync<LocalModelOptions> = async (app, options) => {
  await app.register(rateLimit, {
    global: false,
    redis: options.redis,
    max: 90,
    timeWindow: "1 minute",
    nameSpace: "linksense:desktop-local-model-grants:",
    skipOnError: false,
    keyGenerator: request => hmacSha256(options.rateLimitSecret, "desktop-local-model-owner:", authenticatedActor(request).id),
  });
  const checkRateLimit = app.createRateLimit();
  const grants = new WeakMap<FastifyRequest, Grant>();
  const deadlines = new WeakMap<FastifyRequest, { signal: AbortSignal; handOff(): AbortSignal }>();
  const deadlineFor = (request: FastifyRequest): AbortSignal => {
    const deadline = deadlines.get(request);
    if (!deadline) throw new AppError("RUNNER_UNAVAILABLE");
    return deadline.signal;
  };
  const assertCurrentPolicy = async (ownerId: string, signal: AbortSignal): Promise<void> => {
    const [privacy, protection] = await withinModelDeadline(Promise.all([
      options.privacyMasking.runtimeForUser(ownerId),
      options.sensitiveData.read(),
      options.creditLimits.assertCanStartTask(ownerId),
    ]), signal);
    if (privacy) throw new AppError("DESKTOP_PRIVACY_MASKING_UNAVAILABLE");
    if (protection.enabled) throw new AppError("FORBIDDEN");
  };

  app.post("/grant", {
    bodyLimit: 2048,
    onRequest: async (request, reply) => {
      deadlines.set(request, requestDeadline(request, reply, grantDeadlineMs));
      reply.header("cache-control", "no-store");
      rejectQuery(request);
      await withinModelDeadline(app.authenticate(request), deadlineFor(request));
      const limit = await withinModelDeadline(checkRateLimit(request), deadlineFor(request));
      if (!limit.isAllowed && limit.isExceeded) {
        reply.header("retry-after", limit.ttlInSeconds);
        throw new AppError("RUNNER_UNAVAILABLE", undefined, 429);
      }
    },
  }, async request => {
    const actor = authenticatedActor(request);
    const { model } = desktopLocalModelGrantInputSchema.parse(request.body);
    const signal = deadlineFor(request);
    await assertCurrentPolicy(actor.id, signal);
    const selected = await withinModelDeadline(options.settings.resolveDesktopLocalModelGrant(model), signal);
    const grant = grantSchema.parse({
      ownerId: actor.id,
      authValidAfter: actor.authValidAfter.toISOString(),
      model,
      ...selected,
    });
    const token = `lsdl_${randomToken(32)}`;
    const stored = await withinModelDeadline(options.redis.set(grantKey(token), JSON.stringify(grant), "EX", grantLifetimeSeconds, "NX"), signal);
    if (stored !== "OK") throw new AppError("RUNNER_UNAVAILABLE");
    return ok(desktopLocalModelGrantResultSchema.parse({ token }), request);
  });

  app.post("/responses", {
    bodyLimit: requestLimit,
    onRequest: (request, reply, done) => {
      deadlines.set(request, requestDeadline(request, reply, options.setupDeadlineMs ?? requestDeadlineMs));
      reply.header("cache-control", "no-store, no-transform");
      done();
    },
    preParsing: async (request, _reply, payload) => {
      rejectQuery(request);
      const value = request.headers.authorization;
      const token = desktopLocalModelGrantTokenSchema.safeParse(value?.startsWith("Bearer ") ? value.slice(7) : null);
      if (!token.success) throw new AppError("AUTH_REQUIRED");
      const signal = deadlineFor(request);
      const raw = await withinModelDeadline(options.redis.getdel(grantKey(token.data)), signal);
      if (!raw) throw new AppError("AUTH_SESSION_EXPIRED");
      const grant = grantSchema.parse(JSON.parse(raw));
      const actor = await withinModelDeadline(options.auth.getCurrentUser(grant.ownerId), signal);
      if (actor.id !== grant.ownerId || actor.status !== "active" || actor.authValidAfter.toISOString() !== grant.authValidAfter) {
        throw new AppError("AUTH_SESSION_EXPIRED");
      }
      // The global maintenance guard accepts the revalidated actor in this hook.
      request.authUser = { ...actor, status: "active" };
      grants.set(request, grant);
      return payload;
    },
    errorHandler: (error, request, reply) => {
      if (reply.raw.headersSent) {
        reply.raw.destroy();
        return;
      }
      const failure = normalizeError(error);
      const locale = resolveLocale(request, request.authUser?.preferredLocale, options.defaultLocale);
      const details = errorDetails(failure.code, locale);
      if (details.status >= 500) request.log.warn({ errorCode: failure.code }, "local model request failed");
      void reply.code(failure.statusOverride ?? details.status).send({
        error: { code: failure.code, message: details.message },
      });
    },
  }, async (request, reply) => {
    const grant = grants.get(request);
    if (!grant) throw new AppError("AUTH_REQUIRED");
    const projected = projectModelProxyRequest("responses", request.body);
    if (grant.model !== projected.model) throw new AppError("FORBIDDEN");
    const signal = deadlineFor(request);
    signal.throwIfAborted();
    // Redis already bounds the command. Keep its release handle even if the client disconnects while acquiring it.
    const reservation = await reserveLocalModelSlot(options.redis, grant.ownerId);
    let handedOff = false;
    const releaseSlot = async (): Promise<void> => {
      try { await reservation.release(); } catch { request.log.warn("local model concurrency slot will expire"); }
    };
    try {
      const requestSignal = AbortSignal.any([signal, reservation.signal]);
      requestSignal.throwIfAborted();
      const [provider] = await withinModelDeadline(Promise.all([
        options.settings.resolveDesktopProxyProvider({
          model: grant.model, revision: grant.revision, protocolMode: grant.protocolMode, purpose: "primary",
        }),
        assertCurrentPolicy(grant.ownerId, requestSignal),
      ]), requestSignal);
      const result = await forwardLocalModel({
        ...projected, ownerId: grant.ownerId, protocol: grant.protocolMode,
      }, provider, {
        ...options,
        signal: requestSignal,
        streamIdleDeadlineMs: options.streamIdleDeadlineMs ?? streamIdleDeadlineMs,
        warn: reason => request.log.warn({ reason }, "local model usage not recorded"),
      });
      if (!result.ok) return reply.code(result.status).send({ error: providerWireError(result.code) });
      if (signal.aborted || reply.sent || reply.raw.destroyed) {
        result.stream.destroy();
        return;
      }
      const streamSignal = deadlines.get(request)?.handOff();
      const subscription = streamSignal
        ? addAbortListener(streamSignal, () => result.stream.destroy(new AppError("RUNNER_UNAVAILABLE")))
        : undefined;
      result.stream.once("close", () => {
        subscription?.[Symbol.dispose]();
        void releaseSlot();
      });
      handedOff = true;
      if (result.contentType === "text/event-stream") reply.header("x-accel-buffering", "no");
      return reply.type(result.contentType).send(result.stream);
    } finally {
      if (!handedOff) await releaseSlot();
    }
  });
};
