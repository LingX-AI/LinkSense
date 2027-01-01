import { isFailureCode, isFailureReason } from "./failures.js"
import { copyFor, type Locale } from "./i18n.js"

export type Edition = "core" | "full"

export type ManagerEvent =
  | { type: "stage"; name: string; status?: string; progress?: number; step?: number; total?: number }
  | { type: "status"; code: string; edition?: Edition; version?: string; port?: number; address?: string }
  | { type: "update"; edition: Edition; version: string; target: string; manifest_sha256: string }
  | { type: "reason"; reason: string }
  | { type: "warning"; code: "update_checks_unsupported" }
  | { type: "port"; port: number }
  | { type: "memory" | "startup" | "storage"; available: number; required: number }
  | { type: "image"; image: string; source: string }
  | { type: "probe"; code: "full" }
  | { type: "images"; current: number; total: number }
  | { type: "layer"; image?: string; current: number; total: number; bytes?: number; rate?: number }
  | { type: "release"; version?: string; manifest_sha256?: string }
  | { type: "network"; status?: string; code?: string; source?: string }
  | { type: "archive"; archive: string }
  | { type: "credential"; status: "pending" | "expired" | "not_required"; credential?: string }
  | { type: "failure"; message: string }
  | { type: "finish"; ok: boolean; message?: string }

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

function newerRelease(target: string, version: string): boolean {
  const parts = (tag: string) => tag.slice(1).split(".").map(Number)
  const next = parts(target)
  const current = parts(version)
  for (let i = 0; i < 3; i++) if (next[i] !== current[i]) return next[i] > current[i]
  return false
}

const releaseTag = (tag: unknown): tag is string => typeof tag === "string" && tag.length <= 64 &&
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)

export function parseManagerEvent(line: string, overview = false, diagnosticRoot?: string): ManagerEvent | undefined {
  line = line.trim()
  if (!line) return undefined
  if (!line.startsWith("LINKSENSE_EVENT ")) {
    try {
      const value: unknown = JSON.parse(line)
      if (value && typeof value === "object") {
        const event = value as Record<string, unknown>
        if (diagnosticRoot && typeof event.archive === "string") {
          const root = diagnosticRoot.replace(/\/+$/, "")
          const archive = event.archive
          if (/^\/[a-zA-Z0-9._/-]+$/.test(root) && !root.split("/").some(part => part === "." || part === "..") &&
            archive.startsWith(root) && /^\/+diagnostics\/linksense-diagnostics-\d{8}T\d{6}Z-[1-9]\d{0,9}\.tar\.gz$/.test(archive.slice(root.length))) {
            return { type: "archive", archive }
          }
          return undefined
        }
        if (event.state === "fresh" && Object.keys(event).length === 1) return { type: "status", code: "fresh" }
        const { state, ready, pending, edition, version, http_port: port } = event
        const { target, manifest_sha256 } = event
        if (Object.keys(event).length === 4 && (edition === "core" || edition === "full") &&
          releaseTag(version) && releaseTag(target) && newerRelease(target, version) &&
          typeof manifest_sha256 === "string" && /^[0-9a-f]{64}$/.test(manifest_sha256)) {
          return { type: "update", edition, version, target, manifest_sha256 }
        }
        if ((edition === "core" || edition === "full") && typeof version === "string" && /^v\d+\.\d+\.\d+$/.test(version)
          && typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535) {
          if (typeof state === "string" && /^(ready|starting|running|stopped|pending|retained|legacy|legacy-pending|project-conflict(-stopped|-running)?|docker-unavailable|docker-context|compose-unavailable|invalid-runtime|inventory-unavailable|unknown)$/.test(state)) {
            const address = event.public_base_url
            if (overview && typeof address === "string" && address.length <= 300 &&
              /^https?:\/\/(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?$/.test(address)) {
              return { type: "status", code: state, edition, version, port, address }
            }
            return { type: "status", code: state, edition, version, port }
          }
          if (typeof ready === "boolean" && typeof pending === "boolean") {
            return { type: "status", code: pending ? "pending" : ready ? "ready" : "unknown", edition, version, port }
          }
        }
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
    const number = (value: string | undefined) => value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
    if (kind === "stage") {
      const current = number(fields[1]); const total = number(fields[2])
      return current && total && current <= total ? { type: "stage", name: `step-${current}`, step: current, total, progress: (current - 1) / total } : undefined
    }
    if (kind === "memory" || kind === "storage" || kind === "startup") {
      const available = number(fields[1]); const required = number(fields[2])
      return available !== undefined && required !== undefined ? { type: kind, available, required } : undefined
    }
    if (kind === "port") {
      const port = number(fields[1])
      return port && port <= 65535 ? { type: "port", port } : undefined
    }
    if (line === "warning update_checks_unsupported") return { type: "warning", code: "update_checks_unsupported" }
    if (line === "probe full") return { type: "probe", code: "full" }
    if (kind === "image" && /^(LINKSENSE_(API|WEB|MIGRATE|RUNNER|WORKER)|POSTGRES|REDIS|MINIO|MINIO_CLIENT|BUSYBOX|GATEWAY|ELASTICSEARCH|DOCLING)$/.test(fields[1] ?? "")
      && ["cache", "origin", "mirror"].includes(fields[2] ?? "") && fields.length === 3) return { type: "image", image: fields[1], source: fields[2] }
    if (kind === "images") {
      const current = number(fields[1]); const total = number(fields[2])
      return current !== undefined && total !== undefined && total > 0 ? { type: "images", current, total } : undefined
    }
    if (kind === "layer") {
      const current = number(fields[3]); const total = number(fields[4])
      return current !== undefined && total !== undefined && total > 0 ? { type: "layer", image: fields[1], current, total } : undefined
    }
    if (kind === "release" && fields.length === 3 && fields[1].length <= 64 &&
      /^v\d+\.\d+\.\d+$/.test(fields[1]) && /^[0-9a-f]{64}$/.test(fields[2])) {
      return { type: "release", version: fields[1], manifest_sha256: fields[2] }
    }
    if (kind === "network" && /^(terminal|docker|credentials|pull|tokenizer)$/.test(fields[1] ?? "") && fields[2] && ["pass", "fail"].includes(fields[2])) return { type: "network", code: fields[1], source: fields[2], status: `${fields[1]} ${fields[2]}` }
    if (kind === "reason" && fields.length === 2 && isFailureReason(fields[1])) return { type: "reason", reason: fields[1] }
    if (kind === "failure" && fields.length === 2 && isFailureCode(fields[1])) return { type: "failure", message: fields[1] }
    if (line === "installed") return { type: "finish", ok: true }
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
        return releaseTag(event.version) ? { type: "release", version: event.version } : undefined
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
        return typeof event.message === "string" && isFailureCode(event.message) ? { type: "failure", message: event.message } : undefined
      case "finish":
        return { type: "finish", ok: event.ok === true, message: typeof event.message === "string" ? event.message : undefined }
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}

export function failureDetails(events: ManagerEvent[], fallback = "unknown"): { code: string; reason?: string } {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    const previous = events[index - 1]
    if (event.type === "failure") return previous?.type === "reason"
      ? { code: event.message, reason: previous.reason } : { code: event.message }
  }
  const network = events.find(event => event.type === "network" && event.source === "fail")
  if (network?.type === "network") {
    const code = network.code === "docker" ? "docker_unreachable" : network.code === "credentials" ? "credential"
      : network.code === "pull" ? "pull" : "download"
    return { code }
  }
  return { code: fallback }
}

export function approvedInstallation(events: ManagerEvent[], port?: number, version?: string):
  { version: string; manifest: string; port: number } | undefined {
  const releases = events.filter(event => event.type === "release")
  const ports = events.filter(event => event.type === "port")
  if (releases.length !== 1 || ports.length !== 1 || events.some(event => event.type === "failure")) return undefined
  const release = releases[0]
  if (!release.version || !release.manifest_sha256 || (version && version !== release.version) || (port && port !== ports[0].port)) return undefined
  return { version: release.version, manifest: release.manifest_sha256, port: ports[0].port }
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
