import { clear, drawMeter, createSpring, defaultTheme, drawBox, runApp, text, type Frame, matchesShortcut } from "tui"
import { runEngine } from "./engine.js"
import { copyFor, resolveLocale, supportedLocales, type ActionId, type Locale } from "./i18n.js"
import type { Edition, ManagerEvent } from "./protocol.js"

const accent = { fg: "#7dd3fc" as const }
const green = { fg: "#86efac" as const }
const muted = { fg: "#94a3b8" as const }
const danger = { fg: "#fb7185" as const }

type Action = { id: ActionId }
const actions: Action[] = [
  { id: "install" }, { id: "status" }, { id: "doctor" }, { id: "network" }, { id: "diagnose" }, { id: "start" }, { id: "stop" },
  { id: "resume" }, { id: "upgrade" }, { id: "repair" }, { id: "convert" }, { id: "address" }, { id: "credential" }, { id: "uninstall" },
]

interface State {
  index: number
  simulate: boolean
  edition: Edition
  running: boolean
  finished: boolean
  ok: boolean
  title: string
  status: string
  stage: string
  progress: number
  imageCurrent: number
  imageTotal: number
  layerCurrent: number
  layerTotal: number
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
  console.log("Usage: linksense-manager [--lang zh-CN|en-US|es-ES|pt-BR|fr-FR|ja-JP] [--json|--plain] [--yes] [--simulate] [action] [core|full]")
  console.log("Actions: plan, install, status, doctor, network, diagnose, upgrade, repair, resume, start, stop, uninstall, convert, check-convert")
  console.log("--simulate runs a complete visual installation walkthrough without Docker, network, or filesystem changes.")
}

function stageLabel(copy: ReturnType<typeof copyFor>, name: string): string {
  const known = copy.stages[name]
  if (known) return known
  const step = /^step-(\d+)$/.exec(name)?.[1]
  return step ? `${copy.stage} ${step}` : name
}

const dashboardStages = ["preflight", "download", "configure", "network", "start", "verify"] as const
const stageThresholds = [0.2, 0.48, 0.72, 0.8, 0.94, 1]

function clockLabel(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000)
  return `00:${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}

function viewFor(state: State, getCopy: () => ReturnType<typeof copyFor>) {
  const spring = createSpring(0)
  return (frame: Frame) => {
    const copy = getCopy()
    spring.to(state.progress)
    const progress = spring.update(frame)
    clear(frame.cells)
    const selected = actions[state.index]
    const selectedCopy = selected ? copy.actions[selected.id] : undefined
    const title = state.title || selectedCopy?.label || "LinkSense"
    const width = Math.max(54, frame.rect.columns)
    const outer = { x: 1, y: 2, columns: width - 2, rows: 16 }
    const card = drawBox(frame.cells, outer, { border: "rounded" })
    const right = card.x + Math.max(32, Math.floor(card.columns * 0.58))
    const status = state.running ? copy.live : state.finished ? (state.ok ? copy.ready : state.status) : copy.ready
    const statusStyle = state.running ? green : state.finished && !state.ok ? danger : green
    const stageProgress = state.finished && state.ok ? 1 : progress
    const imageValue = state.imageTotal ? `${state.imageCurrent}/${state.imageTotal}` : "—"
    const layerValue = state.layerTotal ? `${state.layerCurrent}/${state.layerTotal}` : "—"

    text(frame, 2, 0, "▲ deploy", muted)
    text(frame, 14, 0, "─".repeat(Math.max(8, width - 32)), { fg: "#475569" })
    text(frame, 2, 1, "▲", accent)
    text(frame, 4, 1, "tui/linksense", { fg: "#f8fafc", bold: true })
    text(frame, 18, 1, state.simulate ? copy.simulation : copy.production, muted)
    text(frame, Math.max(2, width - 12), 1, clockLabel(frame.time), muted)

    text(frame, card.x + 1, card.y, status, statusStyle)
    text(frame, card.x + 1, card.y + 1, `${Math.round(stageProgress * 100)}%`, { fg: "#e2e8f0", bold: true })
    const meterX = card.x + 9
    const meterWidth = Math.max(20, right - meterX - 2)
    drawMeter(frame, { x: meterX, y: card.y + 1, columns: meterWidth, rows: 1 }, stageProgress, { style: green, track: { fg: "#334155" } })
    text(frame, card.x + card.columns - 7, card.y + 1, `${Math.round(stageProgress * 100)}%`, muted)
    text(frame, card.x + 1, card.y + 3, `${copy.operation}  ${title}`, { fg: "#f8fafc", bold: true })
    text(frame, card.x + 1, card.y + 4, state.running || state.finished ? state.status : (selectedCopy?.detail ?? ""), muted)

    for (let i = 0; i < dashboardStages.length; i++) {
      const done = state.finished ? state.ok : stageProgress >= (stageThresholds[i] ?? 1)
      const current = !done && state.running && state.stage === dashboardStages[i]
      text(frame, card.x + 1, card.y + 6 + i, done ? "✓" : current ? "◆" : "·", done ? green : current ? accent : muted)
      text(frame, card.x + 4, card.y + 6 + i, copy.checklist[i] ?? dashboardStages[i], done ? { fg: "#f8fafc" } : current ? accent : muted)
    }

    text(frame, right, card.y + 6, `${copy.metricImages}       ${imageValue}`, muted)
    text(frame, right, card.y + 7, `${copy.metricLayers}       ${layerValue}`, muted)
    text(frame, right, card.y + 8, `${copy.metricRate}        ${state.rate || "—"}`, muted)
    text(frame, right, card.y + 9, `${copy.metricEdition}      ${state.edition === "core" ? copy.core : copy.full}`, muted)
    text(frame, right, card.y + 10, `${copy.metricEvents}       ${state.events.length}`, muted)
    text(frame, right, card.y + 11, `${copy.metricChanges}      ${state.finished ? "100%" : "—"}`, muted)
    text(frame, card.x + 1, card.y + 14, `${copy.metricEvents} ${state.events.length}  ·  0 B ${copy.metricSent}`, muted)
    text(frame, 2, outer.y + outer.rows + 1, copy.help, muted)
    text(frame, Math.max(2, width - 22), outer.y + outer.rows + 1, `${copy.edition}  ${state.edition === "core" ? copy.core : copy.full}`, muted)
  }
}

async function runInteractive(simulate: boolean, initialEdition: Edition, locale: Locale) {
  let currentLocale = locale
  let copy = copyFor(currentLocale)
  const state: State = { index: 0, simulate, edition: initialEdition, running: false, finished: false, ok: true, title: "", status: "", stage: "", progress: 0, imageCurrent: 0, imageTotal: 0, layerCurrent: 0, layerTotal: 0, rate: "", events: [] }
  let app: ReturnType<typeof runApp>
  const start = async () => {
    const selected = actions[state.index]
    if (!selected) return
    state.running = true
    state.finished = false
    state.ok = true
    state.title = copy.actions[selected.id].label
    state.status = simulate ? copy.simulationMode : copy.runningInstaller
    state.stage = ""
    state.progress = 0
    state.imageCurrent = 0
    state.imageTotal = 0
    state.layerCurrent = 0
    state.layerTotal = 0
    state.rate = ""
    state.events = []
    app.redraw()
    const result = await runEngine({ action: selected.id, edition: state.edition, simulate, lang: currentLocale }, (event) => {
      state.events.push(event)
      if (event.type === "stage") { state.stage = event.name; state.status = event.status ?? stageLabel(copy, event.name); state.progress = event.progress ?? state.progress }
      if (event.type === "images") { state.imageCurrent = event.current; state.imageTotal = event.total }
      if (event.type === "layer") { state.rate = event.rate ? `${Math.round(event.rate / 1024 / 1024)} MB/s` : ""; state.layerCurrent = event.current; state.layerTotal = event.total; state.progress = Math.max(state.progress, event.current / event.total) }
      if (event.type === "network") { state.stage = "network"; state.status = event.status ?? state.status; state.progress = Math.max(state.progress, 0.76) }
      if (event.type === "finish") { state.ok = event.ok; state.status = event.message ?? (event.ok ? (simulate ? copy.simulationComplete : copy.installationComplete) : state.status); state.progress = event.ok ? 1 : state.progress }
      if (event.type === "failure") { state.ok = false; state.status = copy.failure(event.message) }
      app.redraw()
    })
    state.ok = result.code === 0 && state.ok
    state.running = false
    state.finished = true
    app.redraw()
  }
  app = runApp({ rows: 22, fps: 30, theme: { ...defaultTheme, primary: accent, muted, success: green, destructive: danger }, view: viewFor(state, () => copy), keys: (key) => {
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) { app.exit(0); return true }
    if (state.running) return true
    if (state.finished && matchesShortcut(key, "enter")) { state.finished = false; state.title = ""; state.status = ""; state.progress = 0; app.redraw(); return true }
    if (matchesShortcut(key, "up")) { state.index = (state.index + actions.length - 1) % actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "down")) { state.index = (state.index + 1) % actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "c")) { state.edition = state.edition === "core" ? "full" : "core"; app.redraw(); return true }
    if (matchesShortcut(key, "l")) {
      const next = (supportedLocales.indexOf(currentLocale) + 1) % supportedLocales.length
      currentLocale = supportedLocales[next] ?? "zh-CN"
      copy = copyFor(currentLocale)
      if (!state.running) {
        state.title = copy.actions[actions[state.index]?.id ?? "install"].label
        if (state.finished && state.ok) state.status = state.simulate ? copy.simulationComplete : copy.installationComplete
      }
      app.redraw()
      return true
    }
    if (matchesShortcut(key, "enter")) { void start(); return true }
    return false
  } })
  await app.done()
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  if (process.argv.includes("--help") || process.argv.includes("-h")) { printUsage(); return }
  const locale = resolveLocale(parsed.lang ?? process.env.LINKSENSE_CLI_LANGUAGE ?? process.env.LC_ALL ?? process.env.LANG)
  if (!parsed.action && isInteractive()) return runInteractive(parsed.simulate, parsed.edition, locale)
  if (parsed.simulate) {
    const events: ManagerEvent[] = []
    const result = await runEngine({ action: parsed.action ?? "install", edition: parsed.edition, simulate: true, lang: locale }, (event) => events.push(event))
    if (parsed.json) console.log(JSON.stringify({ ok: result.code === 0, events }))
    else for (const event of events) console.log(`[simulate] ${event.type}${event.type === "stage" ? ` ${event.name}` : ""}`)
    process.exitCode = result.code
    return
  }
  if (!parsed.action) { printUsage(); process.exitCode = 2; return }
  const installerAction = new Set(["plan", "install", "network", "convert", "check-convert", "repair", "resume", "upgrade"]).has(parsed.action)
  const args = installerAction
    ? parsed.action === "plan" ? ["--plan"] : parsed.action === "network" ? ["--check-network"] : []
    : parsed.action === "check-update" ? ["upgrade", "--check"]
      : parsed.action === "uninstall" ? ["uninstall", "--keep-data"]
        : parsed.action === "status" || parsed.action === "diagnose" ? [parsed.action, "--json"] : [parsed.action]
  const result = await runEngine({ action: parsed.action, edition: parsed.edition, args, lang: parsed.lang, version: parsed.version, manifest: parsed.manifest, port: parsed.port }, (event) => { if (parsed.json) process.stdout.write(`${JSON.stringify(event)}\n`) })
  if (!parsed.json && (parsed.plain || result.output)) process.stdout.write(result.output + (result.output ? "\n" : ""))
  process.exitCode = result.code
}

await main()
