import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises"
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
}

export interface EngineResult {
  code: number
  events: ManagerEvent[]
  output: string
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
    const events = simulationEvents(request.edition ?? "core", resolveLocale(request.lang), request.action === "install")
    for (const event of events) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      onEvent(event)
    }
    return { code: 0, events, output: "" }
  }
  const scripts = await materializeScripts()
  const events: ManagerEvent[] = []
  const output: string[] = []
  const args = request.args ?? (request.action === "plan" ? ["--plan"] : request.action === "network" ? ["--check-network"] : [])
  const installerAction = new Set(["plan", "install", "network", "convert", "check-convert", "repair", "resume", "upgrade"]).has(request.action)
  const file = installerAction ? "linksense-installer.sh" : "linksense-cli.sh"
  const shellAction = request.action === "plan" || request.action === "network" ? "install" : request.action === "check-convert" ? "convert" : request.action
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    LINKSENSE_MANAGER_EVENTS: "1",
    LINKSENSE_INSTALL_ACTION: installerAction ? shellAction : "",
    LINKSENSE_CONVERT_CHECK: request.action === "check-convert" ? "true" : "",
    LINKSENSE_INSTALL_EDITION: request.edition ?? "core",
    LINKSENSE_MANAGER_MANIFEST: request.manifest ?? "",
    LINKSENSE_VERSION: request.version ?? "",
    LINKSENSE_HTTP_PORT: request.port ? String(request.port) : "",
    LINKSENSE_CLI_LANGUAGE: request.lang ?? "",
  }
  const child = spawn("/bin/sh", ["-c", "exec 3>&1; exec \"$@\"", "linksense-manager", path.join(scripts.directory, file), ...args], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const consume = (chunk: Buffer, stream: "mixed" | "output") => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (!line) continue
      if (stream === "mixed") {
        const event = parseManagerEvent(line)
        if (event) {
          events.push(event)
          onEvent(event)
        }
      } else output.push(line)
    }
  }
  child.stdout?.on("data", (chunk: Buffer) => consume(chunk, "mixed"))
  child.stderr?.on("data", (chunk: Buffer) => consume(chunk, "output"))
  const code = await new Promise<number>((resolve) => child.on("close", (value) => resolve(value ?? 1)))
  await scripts.cleanup()
  return { code, events, output: output.join("\n") }
}
