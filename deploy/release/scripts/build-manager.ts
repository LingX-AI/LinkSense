import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { spawn } from "node:child_process"

const root = path.resolve(import.meta.dirname, "..")
const names = ["linksense-host.sh", "linksense-installer.sh", "linksense-cli.sh", "linksense-setup.sh"]
const entries = await Promise.all(names.map(async (name) => [name, await readFile(path.join(root, name), "utf8")] as const))
const generated = `export const embeddedScripts: Record<string, string> = ${JSON.stringify(Object.fromEntries(entries))}\n`
await writeFile(path.join(root, "embedded-scripts.ts"), generated)

const args = ["build", path.join(root, "manager.ts"), "-o", path.join(root, "linksense-manager"), "--npm-static", "tui"]
const child = spawn("scriptc", args, { cwd: root, stdio: "inherit", env: process.env })
const code = await new Promise<number>((resolve) => child.on("close", (value) => resolve(value ?? 1)))
process.exitCode = code
