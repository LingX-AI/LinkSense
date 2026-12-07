import { isIP } from "node:net";
import type { FastifyRateLimitStore, RateLimitPluginOptions } from "@fastify/rate-limit";
import type { FastifyRequest } from "fastify";
import { AppError } from "../../lib/errors.js";

declare module "fastify" {
  interface FastifyContextConfig {
    legacySiteUnlock?: boolean;
    publicAppGateway?: boolean;
  }
}

export function publicSiteClientIp(request: FastifyRequest): string {
  // The supplied gateways replace the forwarding chain with the observed client.
  const forwarded = request.ips?.length === 2 ? request.ips[1] : undefined;
  return forwarded && isIP(forwarded) ? forwarded : request.raw.socket.remoteAddress ?? request.ip;
}

export type PublicSiteRateCounter = { current: number; ttl: number };
export type PublicSiteRateRedis = {
  eval(script: string, keys: number, key: string, ...args: Array<string | number>): Promise<unknown>;
};

export async function incrementPublicSiteRate(redis: PublicSiteRateRedis, key: string): Promise<PublicSiteRateCounter> {
  const result = await redis.eval(`
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
    return {count, redis.call('PTTL', KEYS[1])}`, 1, key);
  if (!Array.isArray(result)) throw new AppError("SERVICE_TEMPORARILY_UNAVAILABLE");
  const [current, ttl]: unknown[] = result;
  if (typeof current !== "number" || !Number.isSafeInteger(current) || current < 1 ||
      typeof ttl !== "number" || !Number.isSafeInteger(ttl) || ttl < 0) {
    throw new AppError("SERVICE_TEMPORARILY_UNAVAILABLE");
  }
  return { current, ttl };
}

export type SiteUnlockLimits = {
  incrementIp: (ip: string) => Promise<PublicSiteRateCounter>;
  takeSite: (siteId: string) => Promise<boolean>;
};
export const siteUnlockIpLimit = 5;

// The store leaves key selection to the counter, so aliases and API replicas share the same window.
export function publicSiteRateLimitOptions(
  increment: (ip: string) => Promise<PublicSiteRateCounter>,
  max: number,
  applies?: (request: FastifyRequest) => boolean,
): RateLimitPluginOptions {
  class SharedStore implements FastifyRateLimitStore {
    incr(ip: string, complete: Parameters<FastifyRateLimitStore["incr"]>[1]): void {
      void increment(ip).then(result => complete(null, result), () => complete(new AppError("SERVICE_TEMPORARILY_UNAVAILABLE")));
    }
    child(): FastifyRateLimitStore { return this; }
  }
  return {
    global: false, max, timeWindow: 60_000, store: SharedStore, keyGenerator: publicSiteClientIp,
    ...(applies ? { allowList: (request: FastifyRequest) => !applies(request) } : {}),
    addHeadersOnExceeding: { "x-ratelimit-limit": false, "x-ratelimit-remaining": false, "x-ratelimit-reset": false },
    errorResponseBuilder: () => new AppError("APPLICATION_EXTERNAL_RATE_LIMITED"),
  };
}
