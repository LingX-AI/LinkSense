import {
  systemReleaseSchema,
  type LinkSenseEdition,
  type SystemRelease,
  type SystemUpdateCheckErrorCode,
  type SystemUpdateStatus,
} from "@linksense/shared"
import semver from "semver"
import { z } from "zod"

import type { LinkSenseRedis } from "../../adapters/redis.js"

const UPDATE_CHECK_URL = "https://linksense.org/api/update/check/"
const AUTOMATIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000
const FAILED_CHECK_RETRY_INTERVAL_MS = 5 * 60 * 1_000
const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60
// Allow two 2s database waits and the service's 3s upstream timeout before fallback.
const REQUEST_TIMEOUT_MS = 9_000
const UPDATE_RESPONSE_MAX_BYTES = 1_000_000

const cachedUpdateCheckSchema = z.strictObject({
  release: systemReleaseSchema.nullable(),
  checked_at: z.iso.datetime(),
  next_check_at: z.iso.datetime(),
  error_code: z
    .enum([
      "UPDATE_SERVICE_UNAVAILABLE",
      "UPDATE_SERVICE_RATE_LIMITED",
      "UPDATE_RESPONSE_INVALID",
    ])
    .nullable(),
})

type CachedUpdateCheck = z.infer<typeof cachedUpdateCheckSchema>
type UpdateCheckCache = Pick<
  LinkSenseRedis,
  "getSystemUpdateCache" | "setSystemUpdateCache"
>

export class SystemUpdateChecker {
  #inFlight: Promise<SystemUpdateStatus> | null = null
  readonly #edition: LinkSenseEdition
  readonly #os: "linux" | "macos" | "unknown"
  readonly #arch: "amd64" | "arm64" | "unknown"

  constructor(
    private readonly currentVersion: string,
    private readonly cache: UpdateCheckCache,
    private readonly options: {
      enabled: boolean
      edition?: LinkSenseEdition
      os?: "linux" | "macos" | "unknown"
      arch?: "amd64" | "arm64" | "unknown"
      instanceId: (manual: boolean) => Promise<string | null>
      fetch?: typeof fetch
      now?: () => Date
      automaticCheckIntervalMs?: number
      failedCheckRetryIntervalMs?: number
      requestTimeoutMs?: number
    },
  ) {
    this.#edition = options.edition ?? "full"
    this.#os = options.os ?? runtimeOs()
    this.#arch = options.arch ?? runtimeArch()
  }

  async getStatus(
    forceRefresh = false,
    autoCheck = true,
  ): Promise<SystemUpdateStatus> {
    if (!this.options.enabled) return this.#unavailable(autoCheck)
    if (!autoCheck && !forceRefresh) return this.#disabled()
    const now = this.#now()
    const cached = await this.#readCache()
    if (
      !forceRefresh &&
      cached &&
      Date.parse(cached.next_check_at) > now.getTime()
    ) {
      return this.#projectCache(cached, autoCheck)
    }
    if (this.#inFlight) {
      const pending = await this.#inFlight
      if (pending.status !== "disabled") return { ...pending, auto_check: autoCheck }
      if (!forceRefresh) return pending
    }
    this.#inFlight ??= this.#check(cached, now, autoCheck, forceRefresh).finally(() => {
      this.#inFlight = null
    })
    return this.#inFlight
  }

  async #check(
    cached: CachedUpdateCheck | null,
    checkedAt: Date,
    autoCheck: boolean,
    manual: boolean,
  ): Promise<SystemUpdateStatus> {
    try {
      const id = await this.options.instanceId(manual)
      if (id === null) return this.#disabled()
      const response = await (this.options.fetch ?? fetch)(UPDATE_CHECK_URL, {
        method: "POST",
        body: JSON.stringify({
          id,
          version: this.#reportedVersion(),
          edition: this.#edition,
          os: this.#os,
          arch: this.#arch,
        }),
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(
          this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
        ),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new UpdateServiceError(errorCodeForStatus(response.status))
      }
      const contentLength = Number(response.headers.get("content-length"))
      if (
        Number.isFinite(contentLength) &&
        contentLength > UPDATE_RESPONSE_MAX_BYTES
      ) {
        await response.body?.cancel()
        throw new UpdateServiceError("UPDATE_RESPONSE_INVALID")
      }
      const text = await response.text()
      if (Buffer.byteLength(text, "utf8") > UPDATE_RESPONSE_MAX_BYTES) {
        throw new UpdateServiceError("UPDATE_RESPONSE_INVALID")
      }
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        throw new UpdateServiceError("UPDATE_RESPONSE_INVALID")
      }
      const release = systemReleaseSchema.safeParse(json)
      if (!release.success) {
        throw new UpdateServiceError("UPDATE_RESPONSE_INVALID")
      }
      return await this.#storeSuccess(release.data, checkedAt, autoCheck)
    } catch (error) {
      const errorCode =
        error instanceof UpdateServiceError
          ? error.code
          : "UPDATE_SERVICE_UNAVAILABLE"
      const failure: CachedUpdateCheck = {
        release: cached?.release ?? null,
        checked_at: checkedAt.toISOString(),
        next_check_at: new Date(
          checkedAt.getTime() +
            (this.options.failedCheckRetryIntervalMs ??
              FAILED_CHECK_RETRY_INTERVAL_MS),
        ).toISOString(),
        error_code: errorCode,
      }
      await this.#writeCache(failure)
      return this.#projectCache(failure, autoCheck)
    }
  }

  async #storeSuccess(
    release: SystemRelease,
    checkedAt: Date,
    autoCheck: boolean,
  ): Promise<SystemUpdateStatus> {
    const success: CachedUpdateCheck = {
      release,
      checked_at: checkedAt.toISOString(),
      next_check_at: new Date(
        checkedAt.getTime() +
          (this.options.automaticCheckIntervalMs ??
            AUTOMATIC_CHECK_INTERVAL_MS),
      ).toISOString(),
      error_code: null,
    }
    await this.#writeCache(success)
    return this.#projectCache(success, autoCheck)
  }

  #projectCache(
    cached: CachedUpdateCheck,
    autoCheck: boolean,
  ): SystemUpdateStatus {
    if (cached.error_code || !cached.release) {
      return {
        status: "check_failed",
        current_version: this.currentVersion,
        latest_release: null,
        checked_at: cached.checked_at,
        error_code: cached.error_code ?? "UPDATE_RESPONSE_INVALID",
        auto_check: autoCheck,
      }
    }
    return {
      status: semver.gt(cached.release.version, this.currentVersion)
        ? "update_available"
        : "up_to_date",
      current_version: this.currentVersion,
      latest_release: cached.release,
      checked_at: cached.checked_at,
      error_code: null,
      auto_check: autoCheck,
    }
  }

  #disabled(): SystemUpdateStatus {
    return {
      status: "disabled",
      current_version: this.currentVersion,
      latest_release: null,
      checked_at: null,
      error_code: null,
      auto_check: false,
    }
  }

  #unavailable(autoCheck: boolean): SystemUpdateStatus {
    return {
      status: "unavailable",
      current_version: this.currentVersion,
      latest_release: null,
      checked_at: null,
      error_code: null,
      auto_check: autoCheck,
    }
  }

  #reportedVersion(): string {
    return /^v\d{1,6}\.\d{1,6}\.\d{1,6}$/u.test(this.currentVersion) &&
      this.currentVersion !== "v0.0.0"
      ? this.currentVersion
      : "unknown"
  }

  async #readCache(): Promise<CachedUpdateCheck | null> {
    try {
      const raw = await this.cache.getSystemUpdateCache()
      if (!raw) return null
      const parsed = cachedUpdateCheckSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  async #writeCache(value: CachedUpdateCheck): Promise<void> {
    try {
      await this.cache.setSystemUpdateCache(
        JSON.stringify(value),
        CACHE_TTL_SECONDS,
      )
    } catch {
      // Update checks remain best-effort when the shared cache is unavailable.
    }
  }

  #now(): Date {
    return this.options.now?.() ?? new Date()
  }
}

function errorCodeForStatus(status: number): SystemUpdateCheckErrorCode {
  if (status === 429) return "UPDATE_SERVICE_RATE_LIMITED"
  if (status === 502) return "UPDATE_RESPONSE_INVALID"
  return "UPDATE_SERVICE_UNAVAILABLE"
}

function runtimeOs(): "linux" | "macos" | "unknown" {
  return process.platform === "linux"
    ? "linux"
    : process.platform === "darwin"
      ? "macos"
      : "unknown"
}

function runtimeArch(): "amd64" | "arm64" | "unknown" {
  return process.arch === "x64"
    ? "amd64"
    : process.arch === "arm64"
      ? "arm64"
      : "unknown"
}

class UpdateServiceError extends Error {
  constructor(readonly code: SystemUpdateCheckErrorCode) {
    super(code)
    this.name = "UpdateServiceError"
  }
}
