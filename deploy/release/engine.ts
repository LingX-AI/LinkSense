import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { embeddedScripts } from "./embedded-scripts.js"
import { resolveLocale } from "./i18n.js"
import type { Edition, ManagerEvent } from "./protocol.js"
import { parseManagerEvent, simulationEvents } from "./protocol.js"

export interface EngineRequest {
  action: string
  edition?: Edition
  args?: string[]
  simulate?: boolean
  manifest?: string
  version?: string
  port?: number
  lang?: string
  lookup?: { cancel?: () => void }
}

export interface EngineResult {
  code: number
  events: ManagerEvent[]
}

async function materializeScripts(): Promise<{ directory: string; cleanup: () => Promise<void> }> {
  const directory = await mkdtemp(path.join(tmpdir(), "linksense-manager-"))
  const names = ["linksense-host.sh", "linksense-installer.sh", "linksense-cli.sh"]
  for (const name of names) {
    const source = embeddedScripts[name] || await import("node:fs/promises").then((fs) => fs.readFile(path.join(import.meta.dirname, name), "utf8"))
    const file = path.join(directory, name)
    await writeFile(file, source, { mode: 0o700 })
    await chmod(file, 0o700)
  }
  return { directory, cleanup: () => rm(directory, { recursive: true, force: true }) }
}

export async function runEngine(request: EngineRequest, onEvent: (event: ManagerEvent) => void): Promise<EngineResult> {
  if (request.simulate) {
    const events: ManagerEvent[] = request.action === "install"
      ? simulationEvents(request.edition ?? "core", resolveLocale(request.lang))
      : [{ type: "finish", ok: true }]
    if (request.action === "network") {
      const probes = ["terminal", "docker", "credentials", "pull"]
      if (request.edition === "full") probes.splice(1, 0, "tokenizer")
      events.unshift(...probes.map((code): ManagerEvent => ({ type: "network", code, source: "pass" })))
    }
    for (const event of events) {
      await new Promise((resolve) => setTimeout(resolve, request.action === "network" ? 350 : 100))
      onEvent(event)
    }
    return { code: 0, events }
  }
  let cancelled = false
  if (request.lookup) request.lookup.cancel = () => { cancelled = true }
  const scripts = await materializeScripts()
  const events: ManagerEvent[] = []
  const lookupFile = request.lookup ? path.join(scripts.directory, "lookup") : ""
  if (request.lookup) {
    await writeFile(lookupFile, "", { mode: 0o600 })
    if (cancelled) {
      request.lookup.cancel = undefined
      await scripts.cleanup()
      return { code: 1, events }
    }
    request.lookup.cancel = () => rmSync(lookupFile, { force: true })
  }
  const installerAction = new Set(["plan", "install", "network", "convert", "check-convert", "repair", "resume", "upgrade"]).has(request.action)
  const args = request.args ?? (installerAction
    ? request.action === "plan" ? ["--plan"] : request.action === "network" ? ["--check-network"] : []
    : request.action === "check-update" ? ["upgrade", "--check"]
      : request.action === "uninstall" ? ["uninstall", "--keep-data"]
        : request.action === "status" || request.action === "diagnose" ? [request.action, "--json"] : [request.action])
  const file = installerAction ? "linksense-installer.sh" : "linksense-cli.sh"
  const shellAction = request.action === "plan" || request.action === "network" ? "install" : request.action === "check-convert" ? "convert" : request.action
  const install = request.action === "plan" || request.action === "install"
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LINKSENSE_MANAGER_EVENTS: "1",
    LINKSENSE_MANAGER_LOOKUP_FILE: lookupFile,
    LINKSENSE_INSTALL_ACTION: installerAction ? shellAction : "",
    LINKSENSE_CONVERT_TO: shellAction === "convert" ? request.edition ?? "" : "",
    LINKSENSE_CONVERT_CHECK: request.action === "check-convert" ? "true" : "",
    LINKSENSE_INSTALL_EDITION: ["resume", "repair", "upgrade"].includes(request.action) ? "" : request.edition ?? "core",
    LINKSENSE_MANAGER_MANIFEST: request.manifest ?? "",
    LINKSENSE_VERSION: install || request.action === "upgrade" || request.action === "network" ? request.version ?? process.env.LINKSENSE_VERSION ?? "" : "",
    LINKSENSE_HTTP_PORT: install ? String(request.port ?? process.env.LINKSENSE_HTTP_PORT ?? "") : "",
    LINKSENSE_CLI_LANGUAGE: request.lang ?? process.env.LINKSENSE_CLI_LANGUAGE ?? "",
  }
  // The installer sends public events on fd 3. Its ordinary stdout is not an event source.
  const command = installerAction ? 'exec 3>&1; exec /bin/sh "$@" >/dev/null' : 'exec 3>&1; exec /bin/sh "$@"'
  const child = spawn("/bin/sh", ["-c", command, "linksense-manager", path.join(scripts.directory, file), ...args], {
    env: environment,
    stdio: ["ignore", "pipe", "ignore"],
  })
  let pending = ""
  const diagnosticRoot = request.action === "diagnose"
    ? environment.LINKSENSE_INSTALL_DIR || (process.platform === "darwin" ? `${environment.HOME}/.linksense` : "/opt/linksense")
    : undefined
  const consume = (line: string) => {
    const event = parseManagerEvent(line, request.args?.[1] === "--overview", diagnosticRoot)
    if (!event || (event.type === "credential" && request.action !== "credential")) return
    if (event.type === "finish" && (!installerAction || line.trim() !== "installed")) return
    events.push(event)
    onEvent(event)
  }
  child.stdout?.on("data", (chunk: Buffer) => {
    const lines = (pending + chunk.toString("utf8")).split(/\r?\n/)
    pending = lines.pop() ?? ""
    for (const line of lines) if (line) consume(line)
  })
  // The installer owns the lock and decides when it is safe to stop.
  const interrupt = () => { child.kill("SIGINT") }
  if (installerAction) process.on("SIGINT", interrupt)
  const code = await new Promise<number>((resolve) => {
    child.on("error", () => resolve(1))
    child.on("close", (value) => resolve(value ?? 1))
  })
  if (installerAction) process.off("SIGINT", interrupt)
  if (pending) consume(pending)
  if (request.lookup) request.lookup.cancel = undefined
  await scripts.cleanup()
  return { code, events }
}

// Only the first successful installation emits "installed". A healthy re-run also exits 0.
export async function runInteractiveAction(request: EngineRequest, onEvent: (event: ManagerEvent) => void): Promise<EngineResult> {
  const result = await runEngine(request, event => {
    if (event.type !== "credential" || request.simulate) onEvent(event)
  })
  if (request.action === "install" && !request.simulate && result.code === 0 &&
      result.events.some(event => event.type === "finish" && event.ok) && !result.events.some(event => event.type === "failure")) {
    const setup = await runEngine({ action: "credential", lang: request.lang }, () => {})
    const credential = setup.events.find(event => event.type === "credential")
    if (setup.code === 0 && credential?.type === "credential" && credential.status === "pending") onEvent(credential)
    else if (setup.code !== 0 || !credential) onEvent({ type: "failure", message: "setup_credential" })
  }
  return result
}
