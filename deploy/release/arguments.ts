import { parseArgs } from "node:util"
import { actionIds, supportedLocales } from "./i18n.js"
import type { Edition } from "./protocol.js"

export interface ManagerArgs {
  simulate: boolean
  json: boolean
  plain: boolean
  edition: Edition
  action?: string
  lang?: string
  port?: number
  version?: string
  manifest?: string
}

export function requiresConfirmation(action: string): boolean {
  return ["install", "upgrade", "repair", "resume", "start", "restart", "stop", "uninstall", "convert"].includes(action)
}

export function parseManagerArgs(argv: string[], invalid?: (reason: string, lang?: string) => void): ManagerArgs | undefined {
  let parsed
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        simulate: { type: "boolean" }, json: { type: "boolean" }, plain: { type: "boolean" }, yes: { type: "boolean" },
        lang: { type: "string" }, version: { type: "string" }, manifest: { type: "string" }, port: { type: "string" },
      },
    })
  } catch {
    return undefined
  }
  const { values, positionals } = parsed
  const { simulate = false, json = false, plain = false, lang, version, manifest } = values
  if ((json && plain) || (lang !== undefined && !supportedLocales.some(locale => locale === lang))) return undefined
  const first = positionals[0]
  const action = actionIds.some(id => id === first) || ["plan", "check-convert", "check-update"].includes(first) ? first : undefined
  const edition = positionals[action ? 1 : 0] ?? "core"
  if (edition !== "core" && edition !== "full") return undefined
  if (action) {
    const needsEdition = ["plan", "install", "convert", "check-convert"].includes(action)
    if (positionals.length !== (needsEdition ? 2 : 1)) return undefined
    if (requiresConfirmation(action) && !simulate && !values.yes) return undefined
  } else if (positionals.length > 1 || values.yes || (!simulate && (plain || json))) return undefined

  const reject = (reason: string) => { invalid?.(reason, lang); return undefined }
  if (version !== undefined && (version.length > 64 || !/^v\d+\.\d+\.\d+$/.test(version) ||
    (action && !["plan", "install", "network", "upgrade"].includes(action)))) return reject("version")
  if (manifest !== undefined && (!version || action !== "install" || !/^[a-f0-9]{64}$/.test(manifest))) return reject("manifest")
  if (values.port !== undefined && (!/^[1-9]\d{0,4}$/.test(values.port) || Number(values.port) > 65535 ||
    (action && action !== "plan" && action !== "install"))) return reject("http_port")
  return { simulate, json, plain, edition, action, lang, version, manifest, port: values.port ? Number(values.port) : undefined }
}
