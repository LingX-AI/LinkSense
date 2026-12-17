import type { ActionId } from "./i18n.js"
import type { Edition, ManagerEvent } from "./protocol.js"

export type Host = Extract<ManagerEvent, { type: "status" }>
export type Upgrade = { version: string; manifest: string }

export function actionsFor(host: Host, upgrade = false): ActionId[] {
  const checks: ActionId[] = ["doctor", "network"]
  if (host.code === "fresh") return ["install", ...checks]
  if (!host.edition || !host.version) return checks
  switch (host.code) {
    case "legacy": return upgrade ? ["upgrade", "network"] : ["network"]
    case "legacy-pending": return ["resume", "network"]
    case "pending": return ["resume", "status", "network", "diagnose"]
    case "retained": return ["repair", "network", "diagnose"]
    case "starting": return ["status", "stop", "network", "diagnose"]
    case "project-conflict":
    case "project-conflict-stopped":
    case "project-conflict-running":
      return ["status", ...checks]
    case "stopped":
    case "running":
    case "ready": {
      const items: ActionId[] = ["status"]
      if (upgrade) items.push("upgrade")
      if (host.code === "stopped") items.push("start")
      else items.push("restart", "stop", "address")
      return [...items, ...checks, "diagnose", "repair", "convert", "uninstall"]
    }
    default: return ["status", ...checks, "diagnose"]
  }
}

export function sameHost(a: Host, b: Host): boolean {
  return a.code === b.code && a.version === b.version && a.edition === b.edition && a.port === b.port && a.address === b.address
}

export function upgradeFor(host: Host, events: ManagerEvent[]): Upgrade | undefined {
  const fact = events[0]
  if (events.length !== 1 || fact.type !== "update" || fact.version !== host.version || fact.edition !== host.edition) return
  return { version: fact.target, manifest: fact.manifest_sha256 }
}

// The demo has exactly one newer release. It never queries a live host.
export function simulationRelease(host: Host): string | undefined {
  if (host.code === "fresh") return "v1.0.0"
  if (host.version === "v1.0.0" && actionsFor(host, true).includes("upgrade")) return "v1.1.0"
  return undefined
}

export function simulatedHost(host: Host, action: ActionId, edition: Edition, port?: number, purge = false): Host {
  switch (action) {
    case "install": return { type: "status", code: "ready", edition, version: simulationRelease(host), port: port ?? 18081 }
    case "upgrade": return { ...host, code: "ready", version: simulationRelease(host) }
    case "convert": return { ...host, code: "ready", edition }
    case "uninstall": return purge ? { type: "status", code: "fresh" } : { ...host, code: "retained" }
    case "stop": return { ...host, code: "stopped" }
    case "start": case "restart": case "repair": case "resume": return { ...host, code: "ready" }
    default: return host
  }
}
