import { parseManagerArgs, requiresConfirmation, type ManagerArgs } from "./arguments.js"
import { clear, drawMeter, createSpring, defaultTheme, drawBox, runApp, text, type Frame, matchesShortcut, truncate, widthOf } from "tui"
import { runEngine, runInteractiveAction } from "./engine.js"
import { copyFor, resolveLocale, screenCopy, supportedLocales, type ActionId, type Locale } from "./i18n.js"
import { approvedInstallation, type Edition, type ManagerEvent } from "./protocol.js"

const accent = { fg: "#7dd3fc" as const }
const green = { fg: "#86efac" as const }
const muted = { fg: "#94a3b8" as const }
const danger = { fg: "#fb7185" as const }
const white = { fg: "#f8fafc" as const }
const localeNames: Record<Locale, string> = {
  "zh-CN": "简体中文",
  "en-US": "English",
  "es-ES": "Español",
  "pt-BR": "Português (Brasil)",
  "fr-FR": "Français",
  "ja-JP": "日本語",
}

type Action = { id: ActionId }
type Screen = "home" | "preflight" | "confirm" | "running" | "complete" | "error" | "language"
type ReturnScreen = Exclude<Screen, "language">
const actions: Action[] = [
  { id: "install" }, { id: "status" }, { id: "doctor" }, { id: "network" }, { id: "diagnose" }, { id: "start" }, { id: "stop" },
  { id: "resume" }, { id: "upgrade" }, { id: "repair" }, { id: "convert" }, { id: "address" }, { id: "credential" }, { id: "uninstall" },
]
const toolStart = 7

interface State {
  screen: Screen
  languageReturn: ReturnScreen
  languageIndex: number
  index: number
  simulate: boolean
  edition: Edition
  running: boolean
  ok: boolean
  initialInstall: boolean
  title: string
  status: string
  errorMessage: string
  stage: string
  progress: number
  imageCurrent: number
  imageTotal: number
  layerCurrent: number
  layerTotal: number
  rate: string
  eventCount: number
  installStep: number
  hostState?: string
  installedVersion?: string
  plan?: ReturnType<typeof approvedInstallation>
  credential?: string
  credentialCopied: boolean
  copyRequested: boolean
  address: string
}

function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== "dumb")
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

function fit(value: string, width: number): string {
  return width <= 0 ? "" : truncate(value, width)
}

function lines(value: string, width: number): string[] {
  if (width < 1) return [value]
  const result: string[] = []
  for (let offset = 0; offset < value.length; offset += width) result.push(value.slice(offset, offset + width))
  return result.length ? result : [""]
}

function header(frame: Frame, width: number, copy: ReturnType<typeof copyFor>, title: string, simulate: boolean) {
  text(frame, 2, 0, "▲ linksense", accent)
  text(frame, 16, 0, "─".repeat(Math.max(8, width - 34)), { fg: "#475569" })
  text(frame, 2, 1, title, { fg: "#f8fafc", bold: true })
  const mode = simulate ? copy.simulation : copy.production
  text(frame, Math.max(2, width - widthOf(mode) - 12), 1, mode, muted)
  text(frame, Math.max(2, width - 11), 1, clockLabel(frame.time), muted)
}

function footer(frame: Frame, y: number, value: string) {
  text(frame, 2, Math.min(frame.rect.rows - 1, y), fit(value, Math.max(1, frame.rect.columns - 4)), muted)
}

function renderHome(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = Math.max(58, frame.rect.columns)
  header(frame, width, copy, screen.welcome, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: Math.max(19, Math.min(23, frame.rect.rows - 6)) }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  const split = card.x + Math.max(29, Math.floor(card.columns * 0.44))
  text(frame, card.x + 2, card.y + 1, copy.chooseOperation, { fg: "#f8fafc", bold: true })
  text(frame, split, card.y + 1, screen.host, { fg: "#f8fafc", bold: true })
  let y = card.y + 3
  for (let index = 0; index < actions.length; index += 1) {
    if (index === toolStart) {
      text(frame, card.x + 2, y, screen.tools, muted)
      y += 1
    }
    const action = actions[index]
    const selected = index === state.index
    const label = fit(copy.actions[action.id].label, Math.max(18, split - card.x - 7))
    text(frame, card.x + 2, y, selected ? "▸" : " ", selected ? accent : muted)
    text(frame, card.x + 4, y, label, selected ? { fg: "#f8fafc", bold: true } : white)
    y += 1
  }

  const selected = actions[state.index]
  const selectedCopy = selected ? copy.actions[selected.id] : copy.actions.install
  text(frame, split, card.y + 3, screen.welcome, accent)
  for (const [offset, line] of lines(selectedCopy.detail, Math.max(18, card.x + card.columns - split - 3)).entries()) {
    text(frame, split, card.y + 5 + offset, line, muted)
  }
  text(frame, split, card.y + 9, screen.host, muted)
  const status = state.hostState === "fresh" ? screen.notInstalled
    : state.hostState === "pending" || state.hostState === "legacy-pending" ? screen.pending
    : state.installedVersion ? screen.installed : "—"
  text(frame, split, card.y + 10, `● ${status}`, state.hostState === "ready" ? green : muted)
  const version = state.installedVersion ? `${screen.installedVersion}  ${state.installedVersion}` : `${screen.latest}  ${state.plan?.version ?? "—"}`
  text(frame, split, card.y + 12, version, muted)
  text(frame, split, card.y + 13, `${copy.edition}       ${state.edition === "core" ? copy.core : copy.full}`, muted)
  text(frame, split, card.y + 15, state.simulate ? copy.simulationMode : copy.production, state.simulate ? accent : muted)
  footer(frame, outer.y + outer.rows + 1, copy.navigation)
}

function renderPreflight(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = Math.max(58, frame.rect.columns)
  const confirm = state.screen === "confirm"
  header(frame, width, copy, confirm ? screen.confirmAction : screen.preflightTitle, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: Math.max(18, Math.min(21, frame.rect.rows - 6)) }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  const action = actions[state.index].id
  const selected = copy.actions[action]
  text(frame, card.x + 2, card.y + 1, selected.label, { fg: "#f8fafc", bold: true })
  const edition = state.edition === "core" ? copy.core : copy.full
  if (confirm) {
    text(frame, card.x + 2, card.y + 3, fit(selected.detail, card.columns - 4), muted)
    if (action === "convert") text(frame, card.x + 2, card.y + 5, `→ ${edition}`, accent)
    text(frame, card.x + 2, card.y + 8, `y  ${screen.confirmAction}    esc  ${screen.backHome}`, white)
    return
  }
  text(frame, card.x + 2, card.y + 2, screen.preflightDescription, muted)
  const checks = [
    screen.installSteps[0],
    screen.installSteps[1],
    `${copy.edition}: ${edition}`,
  ]
  checks.forEach((value, index) => {
    text(frame, card.x + 3, card.y + 5 + index, state.running ? "·" : "✓", state.running ? muted : green)
    text(frame, card.x + 6, card.y + 5 + index, value, white)
  })
  text(frame, card.x + 2, card.y + 11, state.running ? copy.stages.preflight : screen.readyToInstall, state.running ? muted : green)
  const target = state.plan ? `LinkSense ${state.plan.version}   ${state.address}` : state.simulate ? copy.simulationMode : copy.production
  text(frame, card.x + 2, card.y + 13, target, white)
  footer(frame, outer.y + outer.rows + 1, state.running ? copy.preparing : `enter ${selected.label} · c ${copy.edition} · esc ${screen.backHome} · l`)
}

function renderRunning(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, spring: ReturnType<typeof createSpring>) {
  spring.to(state.progress)
  const progress = spring.update(frame)
  const width = Math.max(58, frame.rect.columns)
  header(frame, width, copy, state.title || copy.runningInstaller, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: Math.max(17, Math.min(20, frame.rect.rows - 6)) }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  const right = card.x + Math.max(31, Math.floor(card.columns * 0.58))
  const stageProgress = Math.min(1, Math.max(0, progress))
  const imageValue = state.imageTotal ? `${state.imageCurrent}/${state.imageTotal}` : "—"
  const layerValue = !state.layerTotal ? "—" : state.simulate ? `${state.layerCurrent}/${state.layerTotal}` : `${Math.floor(state.layerCurrent / state.layerTotal * 100)}%`
  text(frame, card.x + 2, card.y + 1, state.running ? copy.live : copy.ready, state.running ? green : muted)
  const meterX = card.x + 12
  const meterWidth = Math.max(18, right - meterX - 2)
  drawMeter(frame, { x: meterX, y: card.y + 1, columns: meterWidth, rows: 1 }, stageProgress, { style: green, track: { fg: "#334155" } })
  text(frame, card.x + card.columns - 7, card.y + 1, `${Math.round(stageProgress * 100)}%`, muted)
  text(frame, card.x + 2, card.y + 3, `${copy.operation}  ${state.title}`, { fg: "#f8fafc", bold: true })
  text(frame, card.x + 2, card.y + 4, state.status || copy.preparing, muted)
  const steps = state.installStep ? screen.installSteps.length : copy.checklist.length
  for (let index = 0; index < steps; index += 1) {
    const done = state.installStep ? index + 1 < state.installStep : stageProgress >= (stageThresholds[index] ?? 1)
    const current = state.installStep ? index + 1 === state.installStep : !done && state.stage === dashboardStages[index]
    text(frame, card.x + 2, card.y + 6 + index, done ? "✓" : current ? "◆" : "·", done ? green : current ? accent : muted)
    text(frame, card.x + 5, card.y + 6 + index, fit(state.installStep ? screen.installSteps[index] : copy.checklist[index], right - card.x - 6), done ? white : current ? accent : muted)
  }
  text(frame, right, card.y + 6, `${copy.metricImages}   ${imageValue}`, muted)
  text(frame, right, card.y + 7, `${copy.metricLayers}   ${layerValue}`, muted)
  text(frame, right, card.y + 8, `${copy.metricRate}    ${state.rate || "—"}`, muted)
  text(frame, right, card.y + 9, `${copy.metricEdition}  ${state.edition === "core" ? copy.core : copy.full}`, muted)
  text(frame, right, card.y + 10, `${copy.metricEvents}   ${state.eventCount}`, muted)
  footer(frame, outer.y + outer.rows + 1, state.simulate ? copy.simulationMode : copy.runningInstaller)
}

function renderComplete(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = Math.max(58, frame.rect.columns)
  const action = actions[state.index].id
  const title = action === "install" ? screen.completeTitle : copy.actions[action].label
  header(frame, width, copy, title, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: Math.max(18, Math.min(21, frame.rect.rows - 6)) }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  text(frame, card.x + 2, card.y + 1, "●", green)
  text(frame, card.x + 5, card.y + 1, state.simulate ? copy.simulationComplete : action === "install" ? copy.installationComplete : title, { fg: "#f8fafc", bold: true })
  text(frame, card.x + 2, card.y + 3, `${copy.edition}: ${state.edition === "core" ? copy.core : copy.full}`, muted)
  text(frame, card.x + 2, card.y + 4, `${screen.openAddress}: ${state.address}`, white)
  if (state.initialInstall) {
    text(frame, card.x + 2, card.y + 6, copy.actions.credential.label, { fg: "#f8fafc", bold: true })
    if (state.credential) {
      const credentialLines = lines(state.credential, Math.max(24, Math.min(48, card.columns - 5)))
      credentialLines.forEach((line, index) => text(frame, card.x + 3, card.y + 8 + index, line, { fg: "#fbbf24", bold: true }))
      text(frame, card.x + 2, card.y + 9 + credentialLines.length, state.simulate ? screen.credentialSimulation : screen.credentialHint, muted)
      text(frame, card.x + 2, card.y + 11 + credentialLines.length, state.credentialCopied ? screen.copied : screen.copyCredential, accent)
      if (state.copyRequested) {
        frame.copy(state.credential)
        state.copyRequested = false
        state.credentialCopied = true
      }
    } else {
      text(frame, card.x + 3, card.y + 8, copy.actions.credential.detail, danger)
    }
  } else {
    text(frame, card.x + 2, card.y + 6, copy.actions[actions[state.index]?.id ?? "install"].detail, muted)
  }
  footer(frame, outer.y + outer.rows + 1, state.initialInstall ? `p ${screen.copyCredential} · enter ${screen.backHome} · l` : `enter ${screen.backHome} · l`)
}

function renderError(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = Math.max(58, frame.rect.columns)
  header(frame, width, copy, screen.errorTitle, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: 17 }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  text(frame, card.x + 2, card.y + 1, "●", danger)
  text(frame, card.x + 5, card.y + 1, screen.errorTitle, { fg: "#f8fafc", bold: true })
  text(frame, card.x + 2, card.y + 3, state.status || copy.failure(state.errorMessage || "1"), danger)
  text(frame, card.x + 2, card.y + 5, copy.actions[actions[state.index]?.id ?? "install"].label, white)
  text(frame, card.x + 2, card.y + 7, state.simulate ? copy.simulationMode : copy.production, muted)
  text(frame, card.x + 2, card.y + 10, `${screen.retry}  enter`, accent)
  footer(frame, outer.y + outer.rows + 1, `esc ${screen.backHome} · l`)
}

function renderLanguage(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, currentLocale: Locale) {
  const width = Math.max(58, frame.rect.columns)
  header(frame, width, copy, screen.languageTitle, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: 15 }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  text(frame, card.x + 2, card.y + 1, screen.languageTitle, { fg: "#f8fafc", bold: true })
  text(frame, card.x + 2, card.y + 2, screen.languageDescription, muted)
  supportedLocales.forEach((locale, index) => {
    const selected = index === state.languageIndex
    const current = locale === currentLocale ? "●" : ""
    text(frame, card.x + 3, card.y + 4 + index, selected ? "▸" : " ", selected ? accent : muted)
    text(frame, card.x + 6, card.y + 4 + index, localeNames[locale], selected ? { fg: "#f8fafc", bold: true } : white)
    text(frame, card.x + 28, card.y + 4 + index, locale, muted)
    if (current) text(frame, card.x + 39, card.y + 4 + index, current, muted)
  })
  footer(frame, outer.y + outer.rows + 1, `${screen.applyLanguage} enter · ${screen.cancelLanguage} esc`)
}

function viewFor(state: State, getLocale: () => Locale) {
  const spring = createSpring(0)
  return (frame: Frame) => {
    const locale = getLocale()
    const copy = copyFor(locale)
    const screen = screenCopy(locale)
    clear(frame.cells)
    if (state.screen === "home") renderHome(frame, state, copy, screen)
    else if (state.screen === "preflight" || state.screen === "confirm") renderPreflight(frame, state, copy, screen)
    else if (state.screen === "running") renderRunning(frame, state, copy, screen, spring)
    else if (state.screen === "complete") renderComplete(frame, state, copy, screen)
    else if (state.screen === "error") renderError(frame, state, copy, screen)
    else renderLanguage(frame, state, copy, screen, locale)
  }
}

async function runInteractive(options: ManagerArgs, locale: Locale) {
  const { simulate, edition: initialEdition, port, version } = options
  let currentLocale = locale
  const state: State = {
    screen: "home", languageReturn: "home", languageIndex: supportedLocales.indexOf(locale), index: 0, simulate, edition: initialEdition,
    running: false, ok: true, initialInstall: false, title: "", status: "", errorMessage: "", stage: "", progress: 0,
    imageCurrent: 0, imageTotal: 0, layerCurrent: 0, layerTotal: 0, rate: "", eventCount: 0, installStep: 0, credentialCopied: false,
    copyRequested: false, address: `http://localhost:${port ?? 18081}`,
  }
  const readOverview = async () => {
    if (simulate) { state.hostState = "fresh"; return }
    if (process.platform === "linux" && process.getuid?.() !== 0) return
    state.hostState = undefined
    state.installedVersion = undefined
    const result = await runEngine({ action: "status", args: ["status", "--overview"], lang: currentLocale }, () => {})
    const status = result.events.find(event => event.type === "status")
    if (result.code === 0 && status?.type === "status") {
      state.hostState = status.code
      state.installedVersion = status.version
      if (status.port) state.address = `http://localhost:${status.port}`
    }
  }
  await readOverview()
  let app: ReturnType<typeof runApp>
  const goHome = () => {
    state.credential = undefined
    state.initialInstall = false
    state.screen = "home"
    state.title = ""
    app.redraw()
  }
  const preflight = async () => {
    state.screen = "preflight"
    state.plan = undefined
    state.errorMessage = ""
    state.running = !simulate
    app.redraw()
    if (simulate) return
    const copy = copyFor(currentLocale)
    const plan = await runEngine({ action: "plan", edition: state.edition, lang: currentLocale, port, version }, event => {
      if (event.type === "failure") state.errorMessage = event.message
      app.redraw()
    })
    state.running = false
    state.plan = approvedInstallation(plan.events, port, version)
    if (plan.code !== 0 || state.errorMessage || !state.plan) {
      state.status = copy.failure(state.errorMessage || (plan.code ? String(plan.code) : "invalid_plan"))
      state.screen = "error"
    } else {
      state.address = `http://localhost:${state.plan.port}`
    }
    app.redraw()
  }
  const openLanguage = () => {
    if (state.running) return
    state.languageReturn = state.screen === "language" ? "home" : state.screen
    state.languageIndex = supportedLocales.indexOf(currentLocale)
    state.screen = "language"
    app.redraw()
  }
  const resetRunState = (selected: Action) => {
    const copy = copyFor(currentLocale)
    state.running = true
    state.screen = "running"
    state.ok = true
    state.initialInstall = false
    state.title = copy.actions[selected.id].label
    state.status = simulate ? copy.simulationMode : copy.runningInstaller
    state.errorMessage = ""
    state.stage = ""
    state.progress = 0
    state.imageCurrent = 0
    state.imageTotal = 0
    state.layerCurrent = 0
    state.layerTotal = 0
    state.rate = ""
    state.eventCount = 0
    state.installStep = 0
    state.credential = undefined
    state.credentialCopied = false
    state.copyRequested = false
  }
  const start = async () => {
    const selected = actions[state.index]
    if (!selected || state.running) return
    resetRunState(selected)
    app.redraw()
    const copy = copyFor(currentLocale)
    const handleEvent = (event: ManagerEvent) => {
      state.eventCount += 1
      if (event.type === "stage") {
        state.installStep = selected.id === "install" && event.total === 7 ? event.step ?? 0 : 0
        state.stage = event.name
        state.status = event.status ?? (state.installStep ? screenCopy(currentLocale).installSteps[state.installStep - 1] : stageLabel(copy, event.name))
        state.progress = event.progress ?? state.progress
      }
      if (event.type === "port") state.address = `http://localhost:${event.port}`
      if (event.type === "images") {
        state.imageCurrent = simulate ? event.current : 0
        state.imageTotal = event.total
      }
      if (event.type === "image" && state.imageCurrent < state.imageTotal) {
        state.imageCurrent += 1
        if (state.installStep === 4) state.progress = (3 + state.imageCurrent / state.imageTotal) / 7
      }
      if (event.type === "layer") {
        state.rate = event.rate ? `${Math.round(event.rate / 1024 / 1024)} MB/s` : ""
        state.layerCurrent = event.current
        state.layerTotal = event.total
      }
      if (event.type === "network") { state.stage = "network"; state.status = event.status ?? state.status; state.progress = Math.max(state.progress, 0.76) }
      if (event.type === "credential" && selected.id === "install" && event.credential) {
        state.initialInstall = true
        state.credential = event.credential
      }
      if (event.type === "finish") { state.ok = state.ok && event.ok; state.status = event.message ?? (event.ok ? (simulate ? copy.simulationComplete : copy.installationComplete) : state.status); state.progress = event.ok ? 1 : state.progress }
      if (event.type === "failure") { state.ok = false; state.errorMessage = event.message; state.status = copy.failure(event.message) }
      app.redraw()
    }
    const target = selected.id === "install" ? state.plan : undefined
    const result = await runInteractiveAction({ action: selected.id, edition: state.edition, simulate, lang: currentLocale, ...target }, handleEvent)
    state.ok = result.code === 0 && state.ok
    if (!simulate) await readOverview()
    if (!state.ok && !state.errorMessage) state.status = copy.failure(String(result.code))
    state.running = false
    state.screen = state.ok ? "complete" : "error"
    app.redraw()
  }
  const choose = () => {
    const action = actions[state.index].id
    if (action === "install") void preflight()
    else if (requiresConfirmation(action)) { state.screen = "confirm"; app.redraw() }
    else void start()
  }
  app = runApp({ rows: 28, fps: 30, theme: { ...defaultTheme, primary: accent, muted, success: green, destructive: danger }, view: viewFor(state, () => currentLocale), keys: (key) => {
    // Keep the supervisor alive while the bundled installer holds the installation lock.
    if (state.running && !simulate) return true
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) { app.exit(0); return true }
    if (state.running) return true
    if (state.screen === "language") {
      if (matchesShortcut(key, "escape")) { state.screen = state.languageReturn; app.redraw(); return true }
      if (matchesShortcut(key, "up")) { state.languageIndex = (state.languageIndex + supportedLocales.length - 1) % supportedLocales.length; app.redraw(); return true }
      if (matchesShortcut(key, "down")) { state.languageIndex = (state.languageIndex + 1) % supportedLocales.length; app.redraw(); return true }
      if (matchesShortcut(key, "enter")) { currentLocale = supportedLocales[state.languageIndex] ?? "zh-CN"; state.screen = state.languageReturn; app.redraw(); return true }
      return true
    }
    if (matchesShortcut(key, "l")) { openLanguage(); return true }
    if (matchesShortcut(key, "escape")) { goHome(); return true }
    if (state.screen === "confirm") {
      if (matchesShortcut(key, "y")) void start()
      return true
    }
    if (state.screen === "complete") {
      if (matchesShortcut(key, "p") && state.initialInstall && state.credential) { state.copyRequested = true; app.redraw(); return true }
      if (matchesShortcut(key, "enter")) { goHome(); return true }
      return false
    }
    if (state.screen === "error") {
      if (matchesShortcut(key, "enter")) { choose(); return true }
      return false
    }
    if (state.screen === "preflight") {
      if (matchesShortcut(key, "c")) { state.edition = state.edition === "core" ? "full" : "core"; void preflight(); return true }
      if (matchesShortcut(key, "enter")) { void start(); return true }
      return false
    }
    if (matchesShortcut(key, "up")) { state.index = (state.index + actions.length - 1) % actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "down")) { state.index = (state.index + 1) % actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "c")) { state.edition = state.edition === "core" ? "full" : "core"; app.redraw(); return true }
    if (matchesShortcut(key, "enter")) { choose(); return true }
    return false
  } })
  await app.done()
}

function publicEvent(event: ManagerEvent): Record<string, unknown> {
  if (event.type === "credential") return { type: "credential", status: event.status, credential_present: Boolean(event.credential) }
  return event
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes("--help") || argv.includes("-h")) { printUsage(); return }
  const parsed = parseManagerArgs(argv)
  if (!parsed) { printUsage(); process.exitCode = 64; return }
  const locale = resolveLocale(parsed.lang ?? process.env.LINKSENSE_CLI_LANGUAGE ?? process.env.LC_ALL ?? process.env.LANG)
  if (!parsed.action && !parsed.json && !parsed.plain && isInteractive()) return runInteractive(parsed, locale)
  if (parsed.simulate) {
    const events: ManagerEvent[] = []
    const result = await runEngine({ action: parsed.action ?? "install", edition: parsed.edition, simulate: true, lang: locale }, (event) => events.push(event))
    if (parsed.json) console.log(JSON.stringify({ ok: result.code === 0, events: events.map(publicEvent) }))
    else for (const event of events) console.log(`[simulate] ${event.type}${event.type === "stage" ? ` ${event.name}` : ""}`)
    process.exitCode = result.code
    return
  }
  if (!parsed.action) { printUsage(); process.exitCode = 64; return }
  const started = Date.now()
  const report = (event: Record<string, unknown>) => {
    if (parsed.json) process.stdout.write(`${JSON.stringify({ ...event, action: parsed.action, elapsed_ms: Date.now() - started })}\n`)
  }
  report({ type: "start" })
  const result = await runEngine({ ...parsed, action: parsed.action }, event => {
    if (event.type !== "finish") report(publicEvent(event))
  })
  report({ type: "finish", ok: result.code === 0, exit_code: result.code })
  if (!parsed.json && (parsed.plain || result.output)) process.stdout.write(result.output + (result.output ? "\n" : ""))
  process.exitCode = result.code
}

await main()
