import { clear, drawMeter, createSpring, defaultTheme, drawBox, runApp, text, type Frame, matchesShortcut } from "tui"
import { runEngine } from "./engine.js"
import type { Edition, ManagerEvent } from "./protocol.js"

const accent = { fg: "#7dd3fc" as const }
const green = { fg: "#86efac" as const }
const muted = { fg: "#94a3b8" as const }
const danger = { fg: "#fb7185" as const }

type Action = { id: string; label: string; detail: string }
const actions: Action[] = [
  { id: "install", label: "Install LinkSense", detail: "Provision a new isolated deployment" },
  { id: "status", label: "Service status", detail: "Inspect the current installation" },
  { id: "doctor", label: "Health diagnostics", detail: "Check host and service readiness" },
  { id: "network", label: "Network check", detail: "Verify registry and release access" },
  { id: "diagnose", label: "Create diagnostics", detail: "Write a redacted diagnostic bundle" },
  { id: "start", label: "Start services", detail: "Start a retained installation" },
  { id: "stop", label: "Stop services", detail: "Stop services and active tasks" },
  { id: "resume", label: "Resume install", detail: "Continue a verified pending operation" },
  { id: "upgrade", label: "Upgrade release", detail: "Apply the next available release" },
  { id: "repair", label: "Repair release", detail: "Reconcile a partial or stopped install" },
  { id: "convert", label: "Convert edition", detail: "Switch between Core and Full" },
  { id: "address", label: "Access address", detail: "Show the configured public URL" },
  { id: "credential", label: "Initialization credential", detail: "Read the one-time setup credential" },
  { id: "uninstall", label: "Uninstall", detail: "Remove services while retaining data" },
]

interface State {
  index: number
  edition: Edition
  running: boolean
  finished: boolean
  ok: boolean
  title: string
  status: string
  stage: string
  progress: number
  images: string
  rate: string
  events: ManagerEvent[]
}

function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== "dumb")
}

function parseArgs(argv: string[]) {
  const flags = new Set(argv)
  const simulate = flags.has("--simulate")
  const json = flags.has("--json")
  const plain = flags.has("--plain")
  const edition = argv.includes("full") ? "full" : "core"
  const valueAfter = (name: string) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined }
  const action = argv.find((value) => ["plan", "install", "status", "doctor", "network", "diagnose", "upgrade", "repair", "resume", "start", "stop", "uninstall", "convert", "check-convert", "address", "credential", "check-update"].includes(value))
  const portValue = Number(valueAfter("--port"))
  return { simulate, json, plain, edition: edition as Edition, action, lang: valueAfter("--lang"), version: valueAfter("--version"), manifest: valueAfter("--manifest"), port: Number.isInteger(portValue) && portValue > 0 ? portValue : undefined }
}

function printUsage() {
  console.log("LinkSense install manager")
  console.log("Usage: linksense-manager [--lang en-US|zh-CN] [--json|--plain] [--yes] [--simulate] [action] [core|full]")
  console.log("Actions: plan, install, status, doctor, network, diagnose, upgrade, repair, resume, start, stop, uninstall, convert, check-convert")
  console.log("--simulate runs a complete visual installation walkthrough without Docker, network, or filesystem changes.")
}

function renderProgress(frame: Frame, state: State) {
  const width = Math.max(24, frame.rect.columns - 6)
  const bar = { x: 3, y: 9, columns: width, rows: 1 }
  drawBox(frame.cells, { x: 1, y: 7, columns: frame.rect.columns - 2, rows: 5 }, { border: "rounded" })
  text(frame, 3, 8, state.stage || "Preparing", accent)
  drawMeter(frame, bar, state.progress, { style: accent, track: { fg: "#334155" } })
  text(frame, 3, 10, `${Math.round(state.progress * 100)}%  ${state.status}`, muted)
  text(frame, 3, 11, `${state.images}${state.rate ? `  •  ${state.rate}` : ""}`, muted)
}

function viewFor(state: State, editionLabel: string) {
  const spring = createSpring(0)
  return (frame: Frame) => {
    spring.to(state.progress)
    const progress = spring.update(frame)
    clear(frame.cells)
    text(frame, 2, 1, "LINKSENSE", { fg: "#e2e8f0", bold: true })
    text(frame, 2, 2, "Native install manager  /  tui", muted)
    text(frame, Math.max(2, frame.rect.columns - 18), 1, state.running ? "● LIVE" : "● READY", state.running ? green : muted)
    if (!state.running && !state.finished) {
      text(frame, 3, 4, "Choose an operation", accent)
      for (let i = 0; i < actions.length; i++) {
        const item = actions[i]
        if (!item) continue
        const selected = i === state.index
        text(frame, 3, 6 + i, selected ? "▸" : "·", selected ? accent : muted)
        text(frame, 6, 6 + i, item.label, selected ? { fg: "#f8fafc", bold: true } : muted)
        if (selected) text(frame, 30, 6 + i, item.detail, muted)
      }
      text(frame, 3, actions.length + 7, `Edition  ${editionLabel}    ↑↓ navigate  enter run  c toggle edition  q quit`, muted)
      return
    }
    text(frame, 3, 4, state.title, state.ok ? green : danger)
    if (state.running) {
      state.progress = progress
      renderProgress(frame, state)
    } else {
      text(frame, 3, 7, state.status, state.ok ? green : danger)
      text(frame, 3, 9, state.events.length ? `${state.events.length} event updates received` : "No changes were made", muted)
      text(frame, 3, 12, "enter return to menu    q quit", muted)
    }
  }
}

async function runInteractive(simulate: boolean, initialEdition: Edition) {
  const state: State = { index: 0, edition: initialEdition, running: false, finished: false, ok: true, title: "", status: "", stage: "", progress: 0, images: "", rate: "", events: [] }
  let app: ReturnType<typeof runApp>
  const start = async () => {
    const selected = actions[state.index]
    if (!selected) return
    state.running = true
    state.finished = false
    state.ok = true
    state.title = selected.label
    state.status = simulate ? "Simulation mode · host untouched" : "Running bundled installer"
    state.progress = 0
    state.events = []
    app.redraw()
    const result = await runEngine({ action: selected.id, edition: state.edition, simulate, args: selected.id === "install" ? ["install"] : [selected.id] }, (event) => {
      state.events.push(event)
      if (event.type === "stage") { state.stage = event.name; state.status = event.status ?? state.status; state.progress = event.progress ?? state.progress }
      if (event.type === "images") state.images = `Images  ${event.current}/${event.total}`
      if (event.type === "layer") { state.rate = event.rate ? `${Math.round(event.rate / 1024 / 1024)} MB/s` : ""; state.images = `${event.image ?? "Layer"}  ${event.current}/${event.total}`; state.progress = Math.max(state.progress, event.current / event.total) }
      if (event.type === "network") state.status = event.status ?? state.status
      if (event.type === "finish") { state.ok = event.ok; state.status = event.message ?? state.status; state.progress = event.ok ? 1 : state.progress }
      if (event.type === "failure") { state.ok = false; state.status = event.message }
      app.redraw()
    })
    state.ok = result.code === 0 && state.ok
    state.running = false
    state.finished = true
    app.redraw()
  }
  app = runApp({ rows: actions.length + 9, fps: 30, theme: { ...defaultTheme, primary: accent, muted, success: green, destructive: danger }, view: viewFor(state, state.edition), keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) { app.exit(0); return true }
    if (state.running) return true
    if (state.finished && matchesShortcut(key, "enter")) { state.finished = false; state.title = ""; state.status = ""; state.progress = 0; app.redraw(); return true }
    if (matchesShortcut(key, "up")) { state.index = (state.index + actions.length - 1) % actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "down")) { state.index = (state.index + 1) % actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "c")) { state.edition = state.edition === "core" ? "full" : "core"; app.redraw(); return true }
    if (matchesShortcut(key, "enter")) { void start(); return true }
    return false
  } })
  await app.done()
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  if (process.argv.includes("--help") || process.argv.includes("-h")) { printUsage(); return }
  if (!parsed.action && isInteractive()) return runInteractive(parsed.simulate, parsed.edition)
  if (parsed.simulate) {
    const events: ManagerEvent[] = []
    const result = await runEngine({ action: parsed.action ?? "install", edition: parsed.edition, simulate: true }, (event) => events.push(event))
    if (parsed.json) console.log(JSON.stringify({ ok: result.code === 0, events }))
    else for (const event of events) console.log(`[simulate] ${event.type}${event.type === "stage" ? ` ${event.name}` : ""}`)
    process.exitCode = result.code
    return
  }
  if (!parsed.action) { printUsage(); process.exitCode = 2; return }
  const installerAction = new Set(["plan", "install", "network", "convert", "check-convert", "repair", "resume", "upgrade"]).has(parsed.action)
  const args = installerAction
    ? [parsed.action, ...(parsed.action === "install" || parsed.action === "plan" ? [parsed.edition] : [])]
    : parsed.action === "check-update" ? ["upgrade", "--check"]
      : parsed.action === "uninstall" ? ["uninstall", "--keep-data"]
        : parsed.action === "status" || parsed.action === "diagnose" ? [parsed.action, "--json"] : [parsed.action]
  const result = await runEngine({ action: parsed.action, edition: parsed.edition, args, lang: parsed.lang, version: parsed.version, manifest: parsed.manifest, port: parsed.port }, (event) => { if (parsed.json) process.stdout.write(`${JSON.stringify(event)}\n`) })
  if (!parsed.json && (parsed.plain || result.output)) process.stdout.write(result.output + (result.output ? "\n" : ""))
  process.exitCode = result.code
}

await main()
