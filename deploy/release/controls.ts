import type { ActionId } from "./i18n.js"
import type { DockerSetup, prepareDocker } from "./setup.js"

export function moveChoice(index: number, direction: number, count: number): number {
  return (index + direction + count) % count
}

export function confirmationChoices(action: ActionId, purge: boolean): ("execute" | "keep" | "purge" | "cancel")[] {
  if (action !== "uninstall") return ["execute", "cancel"]
  return purge ? ["cancel", "purge"] : ["keep", "cancel"]
}

export function errorChoices(kind?: DockerSetup["kind"], status?: Awaited<ReturnType<typeof prepareDocker>> | "dockerTimeout"):
  ("setup" | "recheck" | "edition")[] {
  if (status === "waiting") return ["edition"]
  if (kind === "open" || kind === "download") return ["setup", "recheck", "edition"]
  if (kind && !status) return ["recheck", "setup", "edition"]
  return ["recheck", "edition"]
}
