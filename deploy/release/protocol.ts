import { copyFor, type Locale } from "./i18n.js"

export type Edition = "core" | "full"

export type ManagerEvent =
  | { type: "stage"; name: string; status?: string; progress?: number }
  | { type: "images"; current: number; total: number }
  | { type: "layer"; image?: string; current: number; total: number; bytes?: number; rate?: number }
  | { type: "release"; version?: string }
  | { type: "network"; status?: string }
  | { type: "credential"; status: "pending" | "expired" | "not_required"; credential?: string }
  | { type: "failure"; message: string }
  | { type: "finish"; ok: boolean; message?: string }

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

export function parseManagerEvent(line: string): ManagerEvent | undefined {
  line = line.trim()
  if (!line) return undefined
  if (!line.startsWith("LINKSENSE_EVENT ")) {
    try {
      const value: unknown = JSON.parse(line)
      if (value && typeof value === "object") {
        const event = value as Record<string, unknown>
        const keys = Object.keys(event)
        if (keys.length > 0 && keys.every((key) => key === "status" || key === "credential") && ["pending", "expired", "not_required"].includes(String(event.status))) {
          const status = event.status as "pending" | "expired" | "not_required"
          if (status !== "pending") return { type: "credential", status }
          if (typeof event.credential === "string" && /^[0-9a-f]{64}$/.test(event.credential)) {
            return { type: "credential", status, credential: event.credential }
          }
        }
      }
    } catch {
      // Legacy text events are parsed below.
    }
    const fields = line.split(" ")
    const kind = fields[0]
    const number = (value: string | undefined) => value && /^\d+$/.test(value) ? Number(value) : undefined
    if (kind === "stage") {
      const current = number(fields[1]); const total = number(fields[2])
      return current !== undefined && total && total > 0 ? { type: "stage", name: `step-${current}`, progress: Math.min(1, current / total) } : undefined
    }
    if (kind === "images") {
      const current = number(fields[1]); const total = number(fields[2])
      return current !== undefined && total !== undefined && total > 0 ? { type: "images", current, total } : undefined
    }
    if (kind === "layer") {
      const current = number(fields[3]); const total = number(fields[4])
      return current !== undefined && total !== undefined && total > 0 ? { type: "layer", image: fields[1], current, total } : undefined
    }
    if (kind === "release" && /^v[0-9]+(?:\.[0-9]+){1,3}$/.test(fields[1] ?? "")) return { type: "release", version: fields[1] }
    if (kind === "network" && fields[2] && ["pass", "fail"].includes(fields[2])) return { type: "network", status: `${fields[1]} ${fields[2]}` }
    if (kind === "failure" && fields[1] && /^[a-z_]+$/.test(fields[1])) return { type: "failure", message: fields[1] }
    if (kind === "installed") return { type: "finish", ok: true }
    return undefined
  }
  try {
    const value: unknown = JSON.parse(line.slice("LINKSENSE_EVENT ".length))
    if (!value || typeof value !== "object" || !("type" in value)) return undefined
    const event = value as Record<string, unknown>
    switch (event.type) {
      case "stage":
        return typeof event.name === "string" ? { type: "stage", name: event.name, status: typeof event.status === "string" ? event.status : undefined, progress: finite(event.progress) } : undefined
      case "images":
        return { type: "images", current: finite(event.current) ?? 0, total: Math.max(1, finite(event.total) ?? 1) }
      case "layer":
        return { type: "layer", image: typeof event.image === "string" ? event.image : undefined, current: finite(event.current) ?? 0, total: Math.max(1, finite(event.total) ?? 1), bytes: finite(event.bytes), rate: finite(event.rate) }
      case "release":
        return { type: "release", version: typeof event.version === "string" ? event.version : undefined }
      case "network":
        return { type: "network", status: typeof event.status === "string" ? event.status : undefined }
      case "credential": {
        const status = event.status
        if (!["pending", "expired", "not_required"].includes(String(status))) return undefined
        if (status !== "pending") return { type: "credential", status: status as "expired" | "not_required" }
        return typeof event.credential === "string" && /^[0-9a-f]{64}$/.test(event.credential)
          ? { type: "credential", status: "pending", credential: event.credential }
          : undefined
      }
      case "failure":
        return typeof event.message === "string" ? { type: "failure", message: event.message } : undefined
      case "finish":
        return { type: "finish", ok: event.ok === true, message: typeof event.message === "string" ? event.message : undefined }
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}

export function simulationEvents(edition: Edition, locale: Locale = "zh-CN", includeCredential = true): ManagerEvent[] {
  const copy = copyFor(locale)
  const images = edition === "full" ? 6 : 3
  return [
    { type: "stage", name: "preflight", status: copy.stages.preflight, progress: 0.12 },
    { type: "images", current: 0, total: images },
    { type: "stage", name: "download", status: copy.stages.download, progress: 0.38 },
    { type: "images", current: images, total: images },
    { type: "layer", image: "linksense-api", current: 15, total: 24, bytes: 438 * 1024 * 1024, rate: 38 * 1024 * 1024 },
    { type: "stage", name: "configure", status: copy.stages.configure, progress: 0.68 },
    { type: "network", status: copy.networkPassed },
    { type: "stage", name: "start", status: copy.stages.start, progress: 0.88 },
    { type: "release", version: "simulation" },
    ...(includeCredential ? [{ type: "credential" as const, status: "pending" as const, credential: "0000000000000000000000000000000000000000000000000000000000000000" }] : []),
    { type: "finish", ok: true, message: copy.simulationComplete },
  ]
}
