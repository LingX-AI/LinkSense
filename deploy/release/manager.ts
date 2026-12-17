import { parseManagerArgs, requiresConfirmation, type ManagerArgs } from "./arguments.js"
import { clear, drawMeter, createSpring, defaultTheme, drawBox, runApp, text, type Frame, type StyleInput, matchesShortcut, truncate, widthOf, wrap } from "tui"
import { runEngine, runInteractiveAction } from "./engine.js"
import { drawNetworkCheck } from "./network.js"
import { copyFor, resolveLocale, screenCopy, supportedLocales, type ActionId, type Locale } from "./i18n.js"
import { actionsFor, sameHost, simulatedHost, simulationRelease, upgradeFor, type Host, type Upgrade } from "./home.js"
import { failureAdvice } from "./failures.js"
import { desktopSetup, dockerDownload, linuxEngine, prepareDocker, type DockerSetup } from "./setup.js"
import { approvedInstallation, failureDetails, type Edition, type ManagerEvent } from "./protocol.js"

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

type Screen = "home" | "edition" | "preflight" | "confirm" | "running" | "complete" | "error" | "language"
type ReturnScreen = Exclude<Screen, "language">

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
  issue: ReturnType<typeof failureDetails>
  preflightIssue?: boolean
  setup?: DockerSetup
  setupStatus?: Awaited<ReturnType<typeof prepareDocker>> | "dockerTimeout"
  measurement?: string
  stage: string
  progress: number
  imageCurrent: number
  imageTotal: number
  layerCurrent: number
  layerTotal: number
  rate: string
  eventCount: number
  networkStarted: number
  networkResults: ManagerEvent[]
  installStep: number
  host: Host
  actions: ActionId[]
  hostIssue?: ReturnType<typeof failureDetails>
  lookup?: "checking" | "current" | "failed"
  latest?: string
  upgrade?: Upgrade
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
  console.log("Actions: plan, install, status, doctor, network, diagnose, upgrade, repair, resume, start, restart, stop, uninstall, convert, check-convert, check-update")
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

function header(frame: Frame, width: number, copy: ReturnType<typeof copyFor>, title: string, simulate: boolean, elapsed = frame.time) {
  text(frame, 2, 0, "▲ linksense", accent)
  text(frame, 16, 0, "─".repeat(Math.max(8, width - 34)), { fg: "#475569" })
  text(frame, 2, 1, title, { fg: "#f8fafc", bold: true })
  const mode = simulate ? copy.simulation : copy.production
  text(frame, Math.max(2, width - widthOf(mode) - 12), 1, mode, muted)
  text(frame, Math.max(2, width - 11), 1, clockLabel(elapsed), muted)
}

function footer(frame: Frame, y: number, value: string) {
  text(frame, 2, Math.min(frame.rect.rows - 1, y), fit(value, Math.max(1, frame.rect.columns - 4)), muted)
}

// Sampled from apps/web/public/brand/linksense-icon.png at two by four dots per cell.
const mark = [
  " ⠑⠒⠦⠤⠤⠤⢴⣶⡶⢶⣦⣤⡶ ",
  "          ⠾⣖⣻⠆ ",
  "     ⣀⣠⣤⣤⣐⣛⣷⣖⡧ ",
  "  ⠠⢖⣒⣾⣛⣳⣶⠾⠭⠭⢷⣾⠗",
  " ⢀⣮⠽⠒⠚⠉⠁  ⠐⠉⠉⠁ ",
  "⠰⠋             ",
]

function hostLabel(host: Host, screen: ReturnType<typeof screenCopy>): string {
  return host.code === "fresh" ? screen.notInstalled : screen.states[host.code] ?? screen.states.unknown
}

function renderHome(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, locale: Locale) {
  const width = Math.min(90, frame.rect.columns)
  const compact = width < 51 || frame.rect.rows < 13 || widthOf(screen.welcome + "  ·  " + copy.simulation) > width - 21
  const x = compact ? 2 : 20
  const y = compact ? 0 : 1
  if (!compact) {
    const sweep = process.env.NO_COLOR || process.env.REDUCE_MOTION === "1" ? 20 : Math.floor(frame.time / 41) - 2
    if (sweep < 18) frame.animate()
    for (let row = 0; row < mark.length; row++) {
      text(frame, 2, row, mark[row], { fg: "#438cff" })
      for (let col = Math.max(0, sweep - 1); col <= Math.min(14, sweep + 1); col++) {
        text(frame, col + 2, row, mark[row][col], col === sweep ? white : accent)
      }
    }
  }
  const room = width - x - 1
  const title = state.simulate ? screen.welcome + "  ·  " + copy.simulation : screen.welcome
  text(frame, x, y, fit(title, room), { fg: "#f8fafc", bold: true })
  const host = state.host
  const edition = state.edition === "core" ? copy.core : copy.full
  const identity = host.version ? "  ·  " + edition + " " + host.version : ""
  text(frame, x, y + 1, fit("● " + hostLabel(host, screen) + identity, room),
    host.code === "ready" ? green : host.code === "unknown" ? danger : accent)
  const release = state.latest ? screen.latest + "  " + state.latest : state.lookup === "checking" ? screen.checking
    : state.lookup === "failed" ? screen.updateFailed : state.lookup === "current" ? screen.current : ""
  text(frame, x, y + 2, fit(release, room), state.upgrade ? green : muted)

  const top = compact ? 4 : 6
  const nav = widthOf(copy.navigation) <= width - 4 ? copy.navigation : "↑↓   enter   r   L   q"
  const space = Math.max(1, frame.rect.rows - top - 1)
  const first = Math.max(0, state.index - space + 1)
  const labels = state.actions.map(id => copy.actions[id].label)
  const column = Math.max(...labels.map(label => widthOf(label))) + 8
  const selected = state.actions[state.index]
  const detail = copy.actions[selected].detail
  const inline = column + widthOf(detail) < width - 1
  let line = top
  for (let i = first; i < Math.min(state.actions.length, first + space); i++) {
    const active = i === state.index
    if (active) text(frame, 2, line, "▸", accent)
    text(frame, 4, line, fit(labels[i], width - 5), active ? { fg: "#7dd3fc", bold: true } : white)
    if (active && inline) text(frame, column, line, detail, muted)
    line++
  }
  if (state.hostIssue) {
    const [cause, fix] = failureAdvice(locale, state.hostIssue.code, state.hostIssue.reason)
    for (const value of wrap(cause + "\n" + fix, width - 4)) text(frame, 2, ++line, value, danger)
  } else if (!inline && line + 1 < frame.rect.rows) {
    text(frame, 2, line++, fit(detail, width - 4), muted)
  }
  footer(frame, Math.min(frame.rect.rows - 1, line + 1), nav)
}

function renderEdition(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = Math.min(frame.rect.columns, 84)
  const room = Math.max(1, width - 7)
  text(frame, 2, 0, fit(screen.editionTitle, width - 4), { ...white, bold: true })
  const release = state.simulate ? copy.simulationMode : state.latest ?? screen.stable
  text(frame, 2, 1, fit(release, width - 4), muted)
  let y = 3
  for (const edition of ["core", "full"] as const) {
    const active = state.edition === edition
    if (active) text(frame, 2, y, "▸", accent)
    text(frame, 4, y, copy[edition], active ? { ...accent, bold: true } : white)
    text(frame, 14, y++, edition === "core" ? "Docker ≥ 8 GiB" : "Docker ≥ 10 GiB", muted)
    const detail = edition === "core" ? screen.coreDetail : screen.fullDetail
    for (const line of wrap(detail, room)) text(frame, 4, y++, line, active ? white : muted)
    y++
  }
  footer(frame, y, `↑↓   enter ${screen.preflightTitle} · esc ${screen.backHome} · L`)
}

function renderPreflight(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = frame.rect.columns
  const confirm = state.screen === "confirm"
  header(frame, width, copy, confirm ? screen.confirmAction : screen.preflightTitle, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: frame.rect.rows - 3 }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  const action = state.actions[state.index]
  const selected = copy.actions[action]
  text(frame, card.x + 2, card.y + 1, selected.label, { fg: "#f8fafc", bold: true })
  const edition = state.edition === "core" ? copy.core : copy.full
  if (confirm) {
    text(frame, card.x + 2, card.y + 3, fit(selected.detail, card.columns - 4), muted)
    if (action === "convert") text(frame, card.x + 2, card.y + 5, `${state.host.edition === "core" ? copy.core : copy.full} → ${edition}`, accent)
    if (action === "upgrade") text(frame, card.x + 2, card.y + 5, `${state.host.version} → ${state.latest}`, accent)
    text(frame, card.x + 2, card.y + 8, `y  ${screen.confirmAction}    esc  ${screen.backHome}`, white)
    return
  }
  text(frame, card.x + 2, card.y + 2, fit(screen.preflightDescription, card.columns - 4), muted)
  const checks = [
    screen.installSteps[0],
    screen.installSteps[1],
    `${copy.edition}: ${edition}`,
  ]
  checks.forEach((value, index) => {
    text(frame, card.x + 3, card.y + 5 + index, state.running ? "·" : "✓", state.running ? muted : green)
    text(frame, card.x + 6, card.y + 5 + index, value, white)
  })
  text(frame, card.x + 2, card.y + 9, state.running ? copy.stages.preflight : screen.readyToInstall, state.running ? muted : green)
  const target = state.plan ? `LinkSense ${state.plan.version}   ${state.address}` : state.simulate ? copy.simulationMode : copy.production
  text(frame, card.x + 2, card.y + 11, target, white)
  footer(frame, outer.y + outer.rows, state.running ? copy.preparing : `enter ${selected.label} · c ${copy.edition} · esc ${screen.backHome} · L`)
}

function renderRunning(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, spring: ReturnType<typeof createSpring>) {
  const width = frame.rect.columns
  const network = state.actions[state.index] === "network"
  header(frame, width, copy, state.title || copy.runningInstaller, state.simulate, network ? performance.now() - state.networkStarted : frame.time)
  const outer = { x: 1, y: 2, columns: width - 2, rows: frame.rect.rows - 3 }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  if (network) return drawNetworkCheck(frame, card, screen, state.networkResults, process.env.REDUCE_MOTION === "1")
  spring.to(state.progress)
  const progress = spring.update(frame)
  if (state.actions[state.index] !== "install") {
    text(frame, card.x + 2, card.y + 1, state.title, white)
    text(frame, card.x + 2, card.y + 3, state.status, accent)
    if (progress > 0) drawMeter(frame, { x: card.x + 2, y: card.y + 5, columns: card.columns - 4, rows: 1 }, progress, { style: green, track: { fg: "#334155" } })
    return
  }
  const right = card.x + Math.max(26, Math.floor(card.columns * 0.58))
  const stageProgress = Math.min(1, Math.max(0, progress))
  const imageValue = state.imageTotal ? `${state.imageCurrent}/${state.imageTotal}` : "—"
  const layerValue = !state.layerTotal ? "—" : state.simulate ? `${state.layerCurrent}/${state.layerTotal}` : `${Math.floor(state.layerCurrent / state.layerTotal * 100)}%`
  text(frame, card.x + 2, card.y + 1, state.running ? copy.live : copy.ready, state.running ? green : muted)
  const meterX = card.x + 4 + widthOf(copy.live)
  const meterWidth = Math.max(1, card.x + card.columns - 9 - meterX)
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
  footer(frame, outer.y + outer.rows, state.simulate ? copy.simulationMode : copy.runningInstaller)
}

function renderComplete(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const width = frame.rect.columns
  const action = state.actions[state.index]
  const title = action === "install" ? screen.completeTitle : copy.actions[action].label
  header(frame, width, copy, title, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: frame.rect.rows - 3 }
  const card = drawBox(frame.cells, outer, { border: "rounded" })
  text(frame, card.x + 2, card.y + 1, "●", green)
  text(frame, card.x + 5, card.y + 1, state.simulate ? copy.simulationComplete : action === "install" ? copy.installationComplete : screen.operationComplete, { fg: "#f8fafc", bold: true })
  if (state.host.edition || action === "install") {
    const status = hostLabel(state.host, screen)
    const edition = state.edition === "core" ? copy.core : copy.full
    text(frame, card.x + 2, card.y + 3, fit(`${status}  ·  ${edition} ${state.host.version ?? ""}`, card.columns - 4), muted)
    if (["ready", "running"].includes(state.host.code) || action === "install") {
      text(frame, card.x + 2, card.y + 4, fit(`${screen.openAddress}: ${state.address}`, card.columns - 4), white)
    }
  }
  if (state.initialInstall) {
    text(frame, card.x + 2, card.y + 6, copy.actions.credential.label, { fg: "#f8fafc", bold: true })
    if (state.credential) {
      const credentialLines = lines(state.credential, Math.max(24, Math.min(48, card.columns - 5)))
      credentialLines.forEach((line, index) => text(frame, card.x + 3, card.y + 8 + index, line, { fg: "#fbbf24", bold: true }))
      wrap(state.simulate ? screen.credentialSimulation : screen.credentialHint, card.columns - 4).forEach((line, index) => text(frame, card.x + 2, card.y + 8 + credentialLines.length + index, line, muted))
      text(frame, card.x + 2, card.y + 10 + credentialLines.length, state.credentialCopied ? screen.copied : screen.copyCredential, accent)
      if (state.copyRequested) {
        frame.copy(state.credential)
        state.copyRequested = false
        state.credentialCopied = true
      }
    } else {
      text(frame, card.x + 3, card.y + 8, copy.actions.credential.detail, danger)
    }
  } else {
    text(frame, card.x + 2, card.y + 6, fit(copy.actions[action].detail, card.columns - 4), muted)
  }
  footer(frame, outer.y + outer.rows, state.initialInstall ? `p ${screen.copyCredential} · enter ${screen.backHome} · L` : `enter ${screen.backHome} · L`)
}

function renderError(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, locale: Locale) {
  const width = frame.rect.columns
  const action = state.actions[state.index]
  const [cause, fix] = failureAdvice(locale, state.issue.code, state.issue.reason)
  const title = state.preflightIssue ? screen.preflightTitle : action === "install" ? screen.errorTitle : screen.operationFailed
  const step = action === "install" && !state.preflightIssue && state.installStep ? screen.installSteps[state.installStep - 1] : ""
  const detail = action === "install" ? copy[state.edition] : copy.actions[action].label
  const room = Math.max(1, Math.min(80, width - 6))
  let y = 0
  const write = (value: string, style: StyleInput = white) => {
    for (const line of wrap(value, room)) text(frame, 2, y++, line, style)
  }
  write([title, detail, step].filter(Boolean).join("  ·  "), accent)
  y++
  const setup = state.setup
  const status = state.setupStatus
  if (status === "waiting") {
    if (setup?.kind === "download") write(screen.manualDocker)
    write(process.platform === "linux" ? screen.startingEngine : screen.dockerWait, green)
  } else {
    const problem = setup?.kind === "install" ? screen.engineMissing : setup?.kind === "start" ? screen.engineStopped : cause
    write("× " + (status ? screen[status] : problem), danger)
    if (state.measurement) write(screen.resources + "  " + state.measurement)
    y++
    if (status === "openFailed") write(setup?.kind === "download" ? dockerDownload() : "Docker.app")
    if (status === "engineFailed" || (status === "dockerTimeout" && process.platform === "linux")) {
      write("journalctl -u docker.service -n 30", muted)
      write("https://docs.docker.com/engine/install/", muted)
    } else if (setup?.kind === "install") write("Y  " + screen.installDocker, green)
    else if (setup?.kind === "start") {
      write("Y  " + screen.startEngine, green)
      write("   systemctl start docker.service", muted)
    } else if (setup?.kind === "open") write("O  " + screen.openDocker, green)
    else if (setup?.kind === "download") {
      write("O  " + screen.downloadDocker, green)
      write(screen.manualDocker, muted)
    } else {
      write("→ " + fix)
      if (process.platform === "linux" && ["docker_missing", "docker_unreachable", "docker_api", "tools"].includes(state.issue.code)) {
        write("https://docs.docker.com/engine/install/", muted)
      }
    }
  }
  const back = "esc " + screen.backHome + " · L"
  const nav = state.preflightIssue ? (status === "waiting" ? "" : "R " + screen.recheck + " · ") + "C " + copy.edition + " · " + back
    : requiresConfirmation(action) ? "enter " + screen.backHome + " · L" : "enter " + screen.retry + " · " + back
  footer(frame, y + 1, nav)
}

function renderLanguage(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, currentLocale: Locale) {
  const width = frame.rect.columns
  header(frame, width, copy, screen.languageTitle, state.simulate)
  const outer = { x: 1, y: 2, columns: width - 2, rows: frame.rect.rows - 3 }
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
  footer(frame, outer.y + outer.rows, `${screen.applyLanguage} enter · ${screen.cancelLanguage} esc`)
}

function viewFor(state: State, getLocale: () => Locale) {
  const spring = createSpring(0)
  return (frame: Frame) => {
    const locale = getLocale()
    const copy = copyFor(locale)
    const screen = screenCopy(locale)
    clear(frame.cells)
    if (state.screen === "home") renderHome(frame, state, copy, screen, locale)
    else if (state.screen === "edition") renderEdition(frame, state, copy, screen)
    else if (state.screen === "preflight" || state.screen === "confirm") renderPreflight(frame, state, copy, screen)
    else if (state.screen === "running") renderRunning(frame, state, copy, screen, spring)
    else if (state.screen === "complete") renderComplete(frame, state, copy, screen)
    else if (state.screen === "error") renderError(frame, state, copy, screen, locale)
    else renderLanguage(frame, state, copy, screen, locale)
  }
}

async function runInteractive(options: ManagerArgs, locale: Locale) {
  const { simulate, edition: initialEdition, port, version } = options
  let currentLocale = locale
  const state: State = {
    screen: "home", languageReturn: "home", languageIndex: supportedLocales.indexOf(locale), index: 0, simulate, edition: initialEdition,
    host: { type: "status", code: simulate ? "fresh" : "unknown" }, actions: [], issue: { code: "unknown" },
    running: false, ok: true, initialInstall: false, title: "", status: "", stage: "", progress: 0,
    networkStarted: 0, networkResults: [],
    imageCurrent: 0, imageTotal: 0, layerCurrent: 0, layerTotal: 0, rate: "", eventCount: 0, installStep: 0, credentialCopied: false,
    copyRequested: false, address: `http://localhost:${port ?? 18081}`,
  }
  const readOverview = async (): Promise<Host> => {
    if (simulate) return state.host
    const unknown: Host = { type: "status", code: "unknown" }
    if (process.platform === "linux" && process.getuid?.() !== 0) {
      state.hostIssue = { code: "permissions" }
      return unknown
    }
    const result = await runEngine({ action: "status", args: ["status", "--overview"], lang: currentLocale }, () => {})
    const status = result.events[0]
    if (result.code === 0 && result.events.length === 1 && status.type === "status") {
      state.hostIssue = undefined
      return status
    }
    state.hostIssue = failureDetails(result.events)
    return unknown
  }
  const setHost = (host: Host) => {
    state.host = host
    state.edition = host.edition ?? initialEdition
    state.address = host.address ?? `http://localhost:${host.port ?? port ?? 18081}`
  }
  const setActions = () => {
    const selected = state.actions[state.index]
    state.actions = actionsFor(state.host, !!state.upgrade)
    state.index = Math.max(0, state.actions.indexOf(selected))
  }
  let app: ReturnType<typeof runApp>
  let revision = 0
  let closed = false
  let refreshing = false
  let lookup: { cancel?: () => void } | undefined
  let readiness: ReturnType<typeof setTimeout> | undefined
  let engineAction: DockerSetup | undefined
  const cancelLookup = () => {
    revision++
    clearTimeout(readiness)
    lookup?.cancel?.()
  }
  const checkRelease = async () => {
    const host = state.host
    const fresh = host.code === "fresh"
    const stamp = ++revision
    state.latest = undefined
    state.upgrade = undefined
    state.lookup = undefined
    setActions()
    if (!fresh && !actionsFor(host, true).includes("upgrade")) return
    if (simulate) {
      state.latest = simulationRelease(host)
      if (!fresh && state.latest) state.upgrade = { version: state.latest, manifest: "" }
      if (!state.latest) state.lookup = "current"
    } else {
      state.lookup = "checking"
      app.redraw()
      lookup = {}
      const result = await runEngine(fresh
        ? { action: "status", args: ["status", "--latest"], lang: currentLocale, lookup }
        : { action: "check-update", lang: currentLocale, lookup }, () => {})
      if (closed || stamp !== revision || (state.screen !== "home" && state.screen !== "language")) return
      const fact = result.events[0]
      state.lookup = "failed"
      if (result.code === 0) {
        if (fresh && fact?.type === "release" && result.events.length === 1) state.latest = fact.version
        if (!fresh) {
          if (!result.events.length) state.lookup = "current"
          const target = upgradeFor(host, result.events)
          if (target) {
            state.latest = target.version
            if (!version || version === target.version) state.upgrade = target
          }
        }
      }
    }
    setActions()
    app.redraw()
  }
  const refresh = async (force: boolean) => {
    if (refreshing) return
    refreshing = true
    const stamp = ++revision
    const host = await readOverview()
    refreshing = false
    if (closed || stamp !== revision || state.screen !== "home") return
    const changed = !sameHost(host, state.host)
    if (changed) setHost(host)
    if (changed || force || state.lookup === "checking") await checkRelease()
    app.redraw()
  }
  const goHome = () => {
    cancelLookup()
    const refreshHost = state.screen === "error" || state.screen === "confirm"
    state.credential = undefined
    state.initialInstall = false
    state.screen = "home"
    state.title = ""
    state.plan = undefined
    setHost(state.host)
    state.index = 0
    state.actions = actionsFor(state.host)
    if (refreshHost) { state.upgrade = undefined; state.latest = undefined; state.lookup = undefined; void refresh(true) }
    else void checkRelease()
    app.redraw()
  }
  const showError = (events: ManagerEvent[], fallback?: string) => {
    state.issue = failureDetails(events, fallback)
    state.preflightIssue = state.screen === "preflight"
    if (!state.preflightIssue) state.setup = undefined
    state.setupStatus = undefined
    state.measurement = undefined
    for (const event of events) {
      if ((event.type === "storage" && state.issue.code === "storage") ||
        ((event.type === "memory" || event.type === "startup") && state.issue.code === "memory")) {
        state.measurement = `${event.available} MiB / ${event.required} MiB`
      }
    }
    state.running = false
    state.screen = "error"
    app.redraw()
  }
  const preflight = async () => {
    cancelLookup()
    state.screen = "preflight"
    state.plan = undefined
    state.running = !simulate
    app.redraw()
    if (simulate) return
    state.setup = undefined
    if (process.platform === "linux") {
      const action = await linuxEngine("probe")
      if (action === "install" || action === "start") {
        state.setup = { kind: action }
        return showError([], action === "install" ? "docker_missing" : "docker_unreachable")
      }
    }
    const plan = await runEngine({ action: "plan", edition: state.edition, lang: currentLocale, port, version }, () => {})
    state.running = false
    state.plan = approvedInstallation(plan.events, port, version)
    if (plan.code !== 0 || !state.plan) {
      const issue = failureDetails(plan.events, plan.code ? "unknown" : "invalid_plan")
      if (process.platform === "darwin") state.setup = desktopSetup(issue.reason ?? issue.code)
      return showError(plan.events, issue.code)
    }
    state.address = `http://localhost:${state.plan.port}`
    app.redraw()
  }

  const selectEdition = () => {
    cancelLookup()
    state.screen = "edition"
    state.plan = undefined
    app.redraw()
  }
  const waitForDocker = () => {
    const stamp = ++revision
    const deadline = Date.now() + 180000
    const check = async () => {
      if (closed || stamp !== revision) return
      if (state.screen === "language") { readiness = setTimeout(check, 2500); return }
      if (Date.now() >= deadline) {
        state.setupStatus = "dockerTimeout"
        app.redraw()
        return
      }
      lookup = {}
      const result = await runEngine({ action: "status", args: ["status", "--docker-ready"], lookup }, () => {})
      if (closed || stamp !== revision) return
      if (state.screen === "error" && result.code === 0) return preflight()
      readiness = setTimeout(check, 2500)
    }
    void check()
  }
  const runSetup = async (setup: DockerSetup) => {
    state.setup = setup
    state.running = true
    state.setupStatus = await prepareDocker(setup)
    state.running = false
    if (state.setupStatus === "waiting") waitForDocker()
    if (setup.kind === "open" || setup.kind === "download") app.redraw()
  }

  const openLanguage = () => {
    if (state.running) return
    state.languageReturn = state.screen === "language" ? "home" : state.screen
    state.languageIndex = supportedLocales.indexOf(currentLocale)
    state.screen = "language"
    app.redraw()
  }
  const resetRunState = (selected: ActionId) => {
    const copy = copyFor(currentLocale)
    state.running = true
    state.screen = "running"
    state.ok = true
    state.initialInstall = false
    state.title = copy.actions[selected].label
    state.status = simulate ? copy.simulationMode : selected === "install" ? copy.runningInstaller : copy.preparing
    state.stage = ""
    state.progress = 0
    state.imageCurrent = 0
    state.imageTotal = 0
    state.layerCurrent = 0
    state.layerTotal = 0
    state.rate = ""
    state.eventCount = 0
    if (selected === "network") {
      state.networkStarted = performance.now()
      state.networkResults = []
    }
    state.installStep = 0
    state.credential = undefined
    state.credentialCopied = false
    state.copyRequested = false
  }
  const start = async () => {
    const selected = state.actions[state.index]
    if (!selected || state.running) return
    if (!simulate && requiresConfirmation(selected)) {
      state.running = true
      const host = await readOverview()
      if (!sameHost(state.host, host)) {
        setHost(host)
        return showError([], "host_changed")
      }
    }
    resetRunState(selected)
    app.redraw()
    const copy = copyFor(currentLocale)
    const events: ManagerEvent[] = []
    const handleEvent = (event: ManagerEvent) => {
      events.push(event)
      state.eventCount += 1
      if (event.type === "network" && selected === "network") state.networkResults.push(event)
      if (event.type === "stage" && (!simulate || selected === "install")) {
        state.installStep = selected === "install" && event.total === 7 ? event.step ?? 0 : 0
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
      if (event.type === "network" && selected === "install") { state.stage = "network"; state.status = event.status ?? state.status; state.progress = Math.max(state.progress, 0.76) }
      if (event.type === "credential" && selected === "install" && event.credential) {
        state.initialInstall = true
        state.credential = event.credential
      }
      if (event.type === "finish") { state.ok = state.ok && event.ok; state.status = event.message ?? (event.ok ? (simulate ? copy.simulationComplete : copy.installationComplete) : state.status); state.progress = event.ok ? 1 : state.progress }
      if (event.type === "failure") state.ok = false
      app.redraw()
    }
    const target = selected === "install" ? state.plan : selected === "upgrade" ? state.upgrade : undefined
    if (selected === "upgrade" && !target) return showError([], "host_changed")
    const result = await runInteractiveAction({ action: selected, edition: state.edition, simulate, lang: currentLocale, ...target }, handleEvent)
    if (result.code !== 0 || !state.ok) return showError(events)
    setHost(simulate ? simulatedHost(state.host, selected, state.edition, port) : await readOverview())
    state.running = false
    state.screen = "complete"
    app.redraw()
  }
  const choose = () => {
    const action = state.actions[state.index]
    if (action === "install") return selectEdition()
    cancelLookup()
    if (action === "convert") state.edition = state.host.edition === "core" ? "full" : "core"
    if (requiresConfirmation(action)) { state.screen = "confirm"; app.redraw() }
    else void start()
  }
  setHost(await readOverview())
  setActions()
  const launch = () => runApp({ rows: 19, theme: { ...defaultTheme, primary: accent, muted, success: green, destructive: danger }, view: viewFor(state, () => currentLocale), keys: (key) => {
    // Keep the supervisor alive while the bundled installer holds the installation lock.
    if (state.running && !simulate) return true
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      closed = true
      cancelLookup()
      state.credential = undefined
      state.initialInstall = false
      app.stop()
      return true
    }
    if (state.running) return true
    if (state.screen === "language") {
      if (matchesShortcut(key, "escape")) { state.screen = state.languageReturn; app.redraw(); return true }
      if (matchesShortcut(key, "up")) { state.languageIndex = (state.languageIndex + supportedLocales.length - 1) % supportedLocales.length; app.redraw(); return true }
      if (matchesShortcut(key, "down")) { state.languageIndex = (state.languageIndex + 1) % supportedLocales.length; app.redraw(); return true }
      if (matchesShortcut(key, "enter")) { currentLocale = supportedLocales[state.languageIndex] ?? "zh-CN"; state.screen = state.languageReturn; app.redraw(); return true }
      return true
    }
    if (matchesShortcut(key, "l")) { openLanguage(); return true }
    if (matchesShortcut(key, "escape")) { if (state.screen !== "home") goHome(); return true }
    if (state.screen === "edition") {
      if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
        state.edition = state.edition === "core" ? "full" : "core"
        app.redraw()
      } else if (matchesShortcut(key, "enter")) void preflight()
      return true
    }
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
      if (state.preflightIssue) {
        if (matchesShortcut(key, "c")) { selectEdition(); return true }
        if (state.setupStatus === "waiting") return true
        if (matchesShortcut(key, "r")) void preflight()
        else if (matchesShortcut(key, "y") && (state.setup?.kind === "install" || state.setup?.kind === "start") && !state.setupStatus) {
          // Give the package manager the foreground terminal, including its own prompts.
          engineAction = state.setup
          app.stop()
        } else if (matchesShortcut(key, "o") && (state.setup?.kind === "open" || state.setup?.kind === "download")) {
          void runSetup(state.setup)
        }
      } else if (matchesShortcut(key, "enter")) {
        if (requiresConfirmation(state.actions[state.index])) goHome()
        else choose()
      }
      return true
    }
    if (state.screen === "preflight") {
      if (matchesShortcut(key, "c")) { selectEdition(); return true }
      if (matchesShortcut(key, "enter")) { void start(); return true }
      return false
    }
    if (matchesShortcut(key, "up")) { state.index = (state.index + state.actions.length - 1) % state.actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "down")) { state.index = (state.index + 1) % state.actions.length; app.redraw(); return true }
    if (matchesShortcut(key, "r")) { if (state.lookup !== "checking") void refresh(true); return true }
    if (matchesShortcut(key, "c") && state.host.code === "fresh") { state.index = state.actions.indexOf("install"); selectEdition(); return true }
    if (matchesShortcut(key, "enter")) { choose(); return true }
    return false
  } })
  const poll = setInterval(() => {
    if (!simulate && state.screen === "home" && state.lookup !== "checking" && !state.running) void refresh(false)
  }, 15000)
  while (!closed) {
    process.stdout.write("\n\n")
    app = launch()
    if (state.screen === "home") void checkRelease()
    await app.done()
    if (!engineAction) break
    await runSetup(engineAction)
    engineAction = undefined
  }
  clearInterval(poll)
}

function publicEvent(event: ManagerEvent): Record<string, unknown> {
  if (event.type === "credential") return { type: "credential", status: event.status, credential_present: Boolean(event.credential) }
  return event
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes("--help") || argv.includes("-h")) { printUsage(); return }
  const environmentLocale = process.env.LINKSENSE_CLI_LANGUAGE || process.env.LINKSENSE_MANAGER_LOCALE || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG
  let reported = false
  const parsed = parseManagerArgs(argv, (reason, lang) => {
    const [cause, remedy] = failureAdvice(resolveLocale(lang || environmentLocale), "invalid_config", reason)
    if (argv.includes("--json")) console.log(JSON.stringify({ type: "failure", message: "invalid_config", reason, cause, remedy }))
    else console.error(cause + "\n" + remedy)
    reported = true
  })
  if (!parsed) { if (!reported) printUsage(); process.exitCode = 64; return }
  const locale = resolveLocale(parsed.lang || environmentLocale)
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
  let reason: string | undefined
  let failed = false
  const reportFailure = (code: string) => {
    const [cause, remedy] = failureAdvice(locale, code, reason)
    if (parsed.json) report({ type: "failure", message: code, reason, cause, remedy })
    else console.error(cause + "\n" + remedy)
    failed = true
  }
  const result = await runEngine({ ...parsed, action: parsed.action }, event => {
    if (event.type === "reason") reason = event.reason
    else if (event.type === "failure") { reportFailure(event.message); reason = undefined }
    else if (event.type !== "finish") report(publicEvent(event))
  })
  if (result.code !== 0 && !failed) reportFailure(failureDetails(result.events).code)
  report({ type: "finish", ok: result.code === 0, exit_code: result.code })
  process.exitCode = result.code
}

await main()
