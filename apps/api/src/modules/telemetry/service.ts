import { randomBytes, randomUUID } from "node:crypto"
import {
  telemetryPreviewSchema, telemetryStatusSchema, type TelemetryStatus, type UpdateTelemetry,
} from "@linksense/shared"
import dayjs from "dayjs"
import { z } from "zod"

import type { AppConfig } from "../../config.js"
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js"
import { decryptJson, encryptJson } from "../../lib/crypto.js"
import { AppError } from "../../lib/errors.js"
import { bind, bound, unbind } from "./binding.js"
import { StatisticsClient } from "./client.js"

const settingsId = "00000000-0000-4000-8000-000000000001"
const context = "linksense-community-statistics-v1"
const proof = z.string().regex(/^[0-9a-f]{64}$/u).nullable()
const decision = z.strictObject({
  revision: z.int().nonnegative(),
  id: z.uuidv4().nullable(),
  grant: z.uuidv4().nullable(),
  token: proof,
  receipt: proof,
  mode: z.enum(["off", "on", "unconfirmed"]),
  attempted: z.boolean(),
  last: z.iso.datetime().nullable(),
  next: z.int().nonnegative(),
  failures: z.int().nonnegative(),
})
type State = z.infer<typeof decision>
const off: State = {
  mode: "off", revision: 0, id: null, token: null, receipt: null, grant: null,
  attempted: false, last: null, next: 0, failures: 0,
}

export class TelemetryService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: Pick<AppConfig, "telemetry" | "credentialMasterKey" | "credentialKeyId" | "edition" | "releaseVersion">,
    private readonly client = new StatisticsClient(),
    private readonly now = Date.now,
  ) {}

  private encode(state: State): string {
    return encryptJson(decision.parse(state), this.config.credentialMasterKey, this.config.credentialKeyId, context)
  }

  private async read(db: Prisma.TransactionClient) {
    const row = await db.systemSetting.findUnique({ where: { id: settingsId }, select: { settingsJson: true } })
    const raw = row?.settingsJson
    const settings = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
    const value = settings.community_statistics
    const initialized = settings.system_initialized === true
    if (value == null || value === false) {
      return { settings, initialized, state: { ...off, revision: value === false ? 1 : 0 } }
    }
    try {
      const state = decision.parse(decryptJson<unknown>(z.string().parse(value),
        this.config.credentialMasterKey, this.config.credentialKeyId, context))
      return { settings, initialized, state }
    } catch {
      // Corrupt or unreadable authorizations must never become an invitation or a new identity.
      throw new AppError("CONFLICT")
    }
  }

  private async change(
    action: (current: State) => Promise<State> | State,
    actor?: { id: string, action: UpdateTelemetry["action"] },
  ): Promise<State> {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('linksense-system-settings', 0))`
      const { settings, initialized, state } = await this.read(tx)
      if (!initialized) throw new AppError("CONFLICT")
      const next = await action(state)
      if (next === state) return state
      await tx.systemSetting.update({
        where: { id: settingsId },
        data: {
          settingsJson: { ...settings, community_statistics: this.encode(next) },
          ...(actor ? { updatedBy: actor.id } : {}),
        },
      })
      if (actor) {
        await tx.auditLog.create({
          data: {
            actorId: actor.id, action: "community_statistics_updated", targetType: "system_settings",
            targetId: settingsId, result: "success",
            metadataJson: { action: actor.action, enabled: await this.authorized(next) },
          },
        })
      }
      return next
    })
  }

  private async enable(current: State): Promise<State> {
    const { stateDir, disabled } = this.config.telemetry
    if (disabled || !stateDir) throw new AppError("FORBIDDEN")
    const grant = randomUUID()
    // A rollback can leave an orphan marker, but only an exact committed match permits sending.
    const persisted = await bind(stateDir, grant).then(() => true, () => false)
    return {
      ...off, mode: "on", revision: current.revision + 1, id: current.id ?? randomUUID(),
      token: randomBytes(32).toString("hex"), receipt: current.receipt, grant: persisted ? grant : null,
    }
  }

  async initialDecision(): Promise<string | false> {
    return this.config.telemetry.disabled ? false : this.encode(await this.enable(off))
  }

  private preview(id: string | null): TelemetryStatus["preview"] {
    const version = telemetryPreviewSchema.shape.version.safeParse(this.config.releaseVersion)
    return {
      id, edition: this.config.edition, os: this.config.telemetry.os,
      version: version.success && version.data !== "v0.0.0" ? version.data : "unknown",
      arch: process.arch === "x64" ? "amd64" : process.arch === "arm64" ? "arm64" : "unknown",
    }
  }

  private async authorized(state: State): Promise<boolean> {
    const { disabled, stateDir } = this.config.telemetry
    return !disabled && state.mode === "on" && !!state.id && !!state.token && await bound(stateDir, state.grant)
  }

  private async view(state: State, initialized: boolean): Promise<TelemetryStatus> {
    const disabled = this.config.telemetry.disabled
    const enabled = initialized && await this.authorized(state)
    const status = disabled ? "disabled" : state.mode !== "on" ? state.mode :
      !enabled ? "unbound" : state.failures ? "failed" : state.last ? "active" : "pending"
    return telemetryStatusSchema.parse({
      enabled, disabled, status, revision: state.revision,
      invite: initialized && !disabled && state.revision === 0,
      preview: this.preview(state.id), last_success_at: state.last,
    })
  }

  async status(): Promise<TelemetryStatus> {
    const { state, initialized } = await this.read(this.prisma)
    return this.view(state, initialized)
  }

  // Also invalidate the independent marker so restoring an old database cannot resume a withdrawn grant.
  private async invalidate(): Promise<void> {
    const dir = this.config.telemetry.stateDir
    if (!dir) return
    try {
      await unbind(dir)
    } catch {
      // Read-only and missing volumes already fail the send check. Still commit local withdrawal.
      return
    }
  }

  async suspend(): Promise<void> {
    if (!this.config.telemetry.disabled) return
    await this.invalidate()
    const { initialized, state } = await this.read(this.prisma)
    if (initialized && state.mode === "on" && state.grant) {
      await this.change(current => current.mode === "on" && current.grant
        ? { ...current, grant: null, revision: current.revision + 1 } : current)
    }
  }

  async update(actorId: string, input: UpdateTelemetry): Promise<TelemetryStatus> {
    if (this.config.telemetry.disabled) throw new AppError("FORBIDDEN")
    const { action, expected_revision } = input
    const stopped = await this.change(async current => {
      if (current.revision !== expected_revision) throw new AppError("CONFLICT")
      const revision = current.revision + 1
      if (action === "claim") {
        if (current.revision !== 0) throw new AppError("CONFLICT")
        return { ...off, revision }
      }
      if (action === "retry_delete" && current.mode !== "unconfirmed") throw new AppError("CONFLICT")
      if (action === "enable") {
        if (current.mode === "unconfirmed" || await this.authorized(current)) throw new AppError("CONFLICT")
        if (!current.attempted) return this.enable(current)
      }
      await this.invalidate()
      if (current.token && current.attempted) {
        return { ...current, mode: "unconfirmed", grant: null, revision }
      }
      return { ...off, id: current.id, receipt: current.receipt, revision }
    }, { id: actorId, action })

    if (stopped.mode !== "unconfirmed" || !stopped.id || !stopped.token) return this.view(stopped, true)
    // Local authorization is already off. Only an explicit administrator action retries a deletion.
    let receipt: string | null
    try {
      receipt = await this.client.remove(stopped.id, stopped.token)
    } catch {
      return this.view(stopped, true)
    }
    const next = await this.change(current => {
      if (current.revision !== stopped.revision || current.mode !== "unconfirmed") return current
      const cleared = { ...off, revision: current.revision + 1, id: current.id, receipt: receipt ?? current.receipt }
      return action === "enable" ? this.enable(cleared) : cleared
    }, action === "enable" ? { id: actorId, action } : undefined)
    return this.view(next, true)
  }

  async tick(signal: AbortSignal): Promise<void> {
    if (this.config.telemetry.disabled || signal.aborted) return
    const { initialized, state } = await this.read(this.prisma)
    if (!initialized || state.mode !== "on" || state.next > this.now()) return
    // Reserve a bounded retry window across replicas, without holding the settings lock over HTTP.
    let reserved = false
    const attempt = await this.change(async current => {
      if (current.next > this.now() || !await this.authorized(current)) return current
      reserved = true
      const delay = [5, 30, 120][current.failures] ?? 1440
      return { ...current, attempted: true, next: this.now() + delay * 60_000 }
    })
    if (!reserved || !attempt.token) return
    const check = async () => {
      const latest = await this.read(this.prisma)
      return latest.initialized && latest.state.grant === attempt.grant && await this.authorized(latest.state)
    }
    let receipt: string | null = null
    try {
      receipt = await this.client.report(this.preview(attempt.id), attempt.token, attempt.receipt,
        !!attempt.last, check, signal)
    } catch {
      // No external payloads or network errors are copied into storage or job logs.
    }
    await this.change(current => {
      if (current.grant !== attempt.grant || current.mode !== "on") return current
      if (!receipt) return { ...current, failures: Math.min(current.failures + 1, 3) }
      const now = dayjs(this.now())
      return { ...current, failures: 0, last: now.toISOString(), next: now.add(24, "hour").valueOf(), receipt }
    })
  }
}
