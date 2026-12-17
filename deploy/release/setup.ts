import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { embeddedScripts } from "./embedded-scripts.js"

export type DockerSetup = { kind: "open"; app: string } | { kind: "download" } | { kind: "install" | "start" }

export function desktopSetup(code: string, home = process.env.HOME, exists: (file: string) => boolean = existsSync): DockerSetup | undefined {
  if (code !== "docker_missing" && code !== "docker_unreachable") return
  const app = ["/Applications/Docker.app", home + "/Applications/Docker.app"].find(file => exists(file))
  if (app) return { kind: "open", app }
  if (code === "docker_missing") return { kind: "download" }
}

export function dockerDownload(arch = process.arch): string {
  return "https://desktop.docker.com/mac/main/" + (arch === "arm64" ? "arm64" : "amd64") + "/Docker.dmg"
}

export async function linuxEngine(action: "probe" | "install" | "start"): Promise<string> {
  const script = embeddedScripts["linksense-setup.sh"] || await readFile(path.join(import.meta.dirname, "linksense-setup.sh"), "utf8")
  const args = ["-c", script, "linksense-setup", action]
  const child = action === "probe"
    ? spawn("/bin/sh", args, { stdio: ["ignore", "pipe", "ignore"] })
    : spawn("/bin/sh", args, { stdio: "inherit" })
  let output = ""
  child.stdout?.on("data", chunk => { output += chunk.toString() })
  return new Promise(resolve => {
    child.on("error", () => resolve("failed"))
    child.on("close", code => resolve(code === 0 ? output.trim() : "failed"))
  })
}

export async function prepareDocker(setup: DockerSetup): Promise<"waiting" | "engineFailed" | "openFailed"> {
  if (setup.kind === "install" || setup.kind === "start") {
    return await linuxEngine(setup.kind) === "failed" ? "engineFailed" : "waiting"
  }
  const target = setup.kind === "open" ? setup.app : dockerDownload()
  return new Promise(resolve => {
    const child = spawn("/usr/bin/open", [target], { stdio: "ignore" })
    child.on("error", () => resolve("openFailed"))
    child.on("close", code => resolve(code === 0 ? "waiting" : "openFailed"))
  })
}
