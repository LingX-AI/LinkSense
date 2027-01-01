import { parseManagerArgs, requiresConfirmation, type ManagerArgs } from "./arguments.js"
import { createSpring, defaultTheme, runApp, text, type Frame, type MouseOptions, type StyleInput, matchesShortcut, paint, truncate, widthOf, wrap } from "tui"
import { drawBrandMark } from "./branding.js"
import { confirmationChoices, errorChoices, moveChoice } from "./controls.js"
import { previewUninstall, runEngine, runInteractiveAction, type PurgeScope } from "./engine.js"
import { drawInstallProgress } from "./install-progress.js"
import { drawNetworkCheck } from "./network.js"
import { drawPreflightProgress, nextPreflightPhase } from "./preflight.js"
import { busyLabel, spinnerMark } from "./spinner.js"
import { copyFor, resolveLocale, screenCopy, supportedLocales, type ActionId, type Locale } from "./i18n.js"
import { actionsFor, sameHost, simulatedHost, simulationRelease, upgradeFor, type Host, type Upgrade } from "./home.js"
import { failureAdvice } from "./failures.js"
import { desktopSetup, dockerDownload, linuxEngine, prepareDocker, type DockerSetup } from "./setup.js"
import { approvedInstallation, failureDetails, type Edition, type ManagerEvent } from "./protocol.js"
import { accent, background, danger, green, muted, white } from "./theme.js"

const localeNames: Record<Locale, string> = {
  "zh-CN": "简体中文",
  "en-US": "English",
  "es-ES": "Español",
  "pt-BR": "Português (Brasil)",
  "fr-FR": "Français",
  "ja-JP": "日本語",
}

type Screen = "home" | "tools" | "uninstall" | "edition" | "preflight" | "confirm" | "running" | "complete" | "error" | "language"
type ReturnScreen = Exclude<Screen, "language">

interface State {
  screen: Screen
  languageReturn: ReturnScreen
  languageIndex: number
  choice: number
  purge?: PurgeScope
  purged: boolean
  page: number
  pages: number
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
  preflightPhase: number
  cancelling: boolean
  notice?: string
  imageCurrent: number
  imageTotal: number
  networkResults: ManagerEvent[]
  installStep: number
  host: Host
  actions: ActionId[]
  hostIssue?: ReturnType<typeof failureDetails>
  lookup?: "checking" | "current" | "failed"
  latest?: string
  upgrade?: Upgrade
  plan?: ReturnType<typeof approvedInstallation>
  diagnosticArchive?: string
  updateChecksUnsupported?: boolean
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

function fit(value: string, width: number): string {
  return width <= 0 ? "" : truncate(value, width)
}

function lines(value: string, width: number): string[] {
  if (width < 1) return [value]
  const result: string[] = []
  for (let offset = 0; offset < value.length; offset += width) result.push(value.slice(offset, offset + width))
  return result.length ? result : [""]
}

function footer(frame: Frame, y: number, value: string) {
  const hints = wrap(value, Math.max(1, Math.min(90, frame.rect.columns) - 4))
  const start = Math.max(0, Math.min(y, frame.rect.rows - hints.length))
  hints.forEach((hint, index) => text(frame, 2, start + index, hint, muted))
}

function topPadding(frame: Frame): number {
  return frame.rect.rows > 13 ? 1 : 0
}

function header(frame: Frame, copy: ReturnType<typeof copyFor>, title: string, simulate: boolean) {
  const columns = Math.min(90, frame.rect.columns)
  const padding = topPadding(frame)
  const fullLogo = frame.rect.columns >= 64 && frame.rect.rows - padding >= 18
  const nameX = fullLogo ? 20 : 13
  const brandY = padding + (fullLogo ? 1 : 0)
  const right = columns - nameX - 2
  const brand = "LinkSense"
  const mode = " · " + copy.simulation
  const inline = widthOf(brand + mode) <= right
  const reduced = process.env.REDUCE_MOTION === "1" || Boolean(process.env.NO_COLOR)
  drawBrandMark(frame, 2, padding, !fullLogo, reduced)
  text(frame, nameX, brandY, fit(brand, right), { ...white, bold: true })
  if (simulate) {
    if (inline) text(frame, nameX + widthOf(brand), brandY, mode, muted)
    else text(frame, nameX, brandY + 1, fit(copy.simulation, right), muted)
  }
  const titleInline = widthOf(title) <= right
  const titleY = titleInline ? brandY + 2 : padding + 3
  const titleX = fullLogo || titleInline ? nameX : 2
  const titleWidth = titleX === nameX ? right : columns - titleX - 2
  const titleLines = wrap(title, Math.max(1, titleWidth))
  titleLines.forEach((line, index) => text(frame, titleX, titleY + index, line, { ...white, bold: true }))
  const y = Math.max(padding + (fullLogo ? 6 : 3), titleY + titleLines.length)
  return { x: 0, y, columns, rows: Math.max(0, frame.rect.rows - y - 1) }
}

function hostLabel(host: Host, screen: ReturnType<typeof screenCopy>): string {
  return host.code === "fresh" ? screen.notInstalled : screen.states[host.code] ?? screen.states.unknown
}

function hostHelp(state: State, locale: Locale, screen: ReturnType<typeof screenCopy>): string {
  const code = state.host.code
  if (code.startsWith("project-conflict")) return screen.conflictHelp
  if (code === "unknown" && state.hostIssue) return failureAdvice(locale, state.hostIssue.code, state.hostIssue.reason).join("\n")
  if (code === "docker-context") return failureAdvice(locale, "docker_context")[1]
  if (code === "compose-unavailable") return failureAdvice(locale, "compose_missing")[1]
  if (code === "invalid-runtime") return failureAdvice(locale, "invalid_config", "compose")[1]
  if (code === "docker-unavailable" || code === "inventory-unavailable") return failureAdvice(locale, "docker")[1]
  return ""
}

function renderHome(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, locale: Locale) {
  const width = Math.min(90, frame.rect.columns)
  const reduced = process.env.REDUCE_MOTION === "1"
  const padding = topPadding(frame)
  const compact = width < 51 || frame.rect.rows - padding < 13 || widthOf(screen.welcome + "  ·  " + copy.simulation) > width - 21
  const x = compact ? 2 : 20
  const y = padding + (compact ? 0 : 1)
  if (!compact) {
    drawBrandMark(frame, 2, padding, false, reduced || Boolean(process.env.NO_COLOR))
  }
  const room = width - x - 1
  const title = state.simulate ? screen.welcome + "  ·  " + copy.simulation : screen.welcome
  text(frame, x, y, fit(title, room), { ...white, bold: true })
  const host = state.host
  const edition = state.edition === "core" ? copy.core : copy.full
  const identity = host.version ? "  ·  " + edition + " " + host.version : ""
  const help = hostHelp(state, locale, screen)
  const label = state.hostIssue && host.code === "unknown" ? screen.operationFailed : hostLabel(host, screen)
  const separate = !!identity && widthOf("● " + label + identity) > room
  text(frame, x, y + 1, fit("● " + label + (separate ? "" : identity), room),
    host.code === "ready" ? green : help ? danger : accent)
  const release = state.notice ? state.notice : state.latest ? screen.latest + "  " + state.latest : state.lookup === "checking" ? busyLabel(frame, screen.checking, reduced)
    : state.lookup === "failed" ? screen.updateFailed : state.lookup === "current" ? screen.current : ""
  text(frame, x, y + 2, fit(separate ? identity.slice(5) : release, room), state.notice ? accent : state.upgrade ? green : muted)

  const top = padding + (compact ? 4 : 6)
  const nav = widthOf(copy.navigation) <= width - 4 ? copy.navigation : "↑↓   enter   esc   L"
  const space = Math.max(1, frame.rect.rows - top - 1)
  const first = Math.max(0, state.index - space + 1)
  const labels = [...state.actions.map(id => copy.actions[id].label), screen.tools]
  const column = Math.max(...labels.map(label => widthOf(label))) + 8
  const selected = state.actions[state.index]
  const detail = selected ? copy.actions[selected].detail : [screen.languageTitle, screen.refresh, screen.exit].join(" · ")
  const inline = column + widthOf(detail) < width - 1
  let line = top
  for (let i = first; i < Math.min(labels.length, first + space); i++) {
    const active = i === state.index
    if (active) text(frame, 2, line, "▸", accent)
    text(frame, 4, line, fit(labels[i], width - 5), active ? { ...accent, bold: true } : white)
    if (active && inline) text(frame, column, line, detail, muted)
    line++
  }
  if (help) {
    for (const value of wrap(help, width - 4)) text(frame, 2, ++line, value, danger)
  } else if (!inline && line + 1 < frame.rect.rows) {
    text(frame, 2, line++, fit(detail, width - 4), muted)
  }
  footer(frame, Math.min(frame.rect.rows - 1, line + 1), nav)
}

function renderEdition(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const body = header(frame, copy, screen.editionTitle, state.simulate)
  const room = Math.max(1, body.columns - 6)
  const release = state.simulate ? copy.simulationMode : state.latest ?? screen.stable
  text(frame, 2, body.y + 1, fit(release, body.columns - 4), muted)
  let y = body.y + 3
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
  const body = header(frame, copy, screen.preflightTitle, state.simulate)
  const selected = copy.actions[state.actions[state.index]]
  const completeDetail = state.plan ? `LinkSense ${state.plan.version}   ${state.address}` : state.simulate ? copy.simulationMode : copy.production
  const next = drawPreflightProgress(frame, body, copy, screen, {
    running: state.running, phase: state.preflightPhase, edition: copy[state.edition], completeDetail,
  })
  if (state.running) {
    const reduced = process.env.REDUCE_MOTION === "1"
    footer(frame, frame.rect.rows - 1, state.cancelling ? busyLabel(frame, screen.cancelling, reduced) : `esc ${screen.cancel}`)
    return
  }
  const y = menu(frame, Math.min(next + 1, frame.rect.rows - 4), state.choice, [selected.label, copy.edition])
  footer(frame, y + 1, `↑↓   enter   esc ${screen.backHome} · L`)
}

function renderRunning(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, spring: ReturnType<typeof createSpring>) {
  const action = state.actions[state.index]
  const body = header(frame, copy, state.title || copy.runningInstaller, state.simulate)
  const reduced = process.env.REDUCE_MOTION === "1"
  if (action === "network") return drawNetworkCheck(frame, body, screen, state.networkResults, reduced)
  const room = body.columns - 4
  if (action !== "install") {
    const label = state.running ? busyLabel(frame, state.status, reduced) : `● ${state.status}`
    text(frame, 2, body.y + 1, fit(label, room), accent)
    return
  }
  spring.to(state.progress)
  const stageProgress = Math.min(1, Math.max(0, spring.update(frame)))
  drawInstallProgress(frame, body, copy, screen, {
    running: state.running, status: state.status, progress: stageProgress, stage: state.stage,
    installStep: state.installStep, imageCurrent: state.imageCurrent, imageTotal: state.imageTotal,
    edition: copy[state.edition],
  })
  footer(frame, frame.rect.rows - 1, state.cancelling ? busyLabel(frame, screen.cancelling, reduced) : `esc ${screen.cancel}`)
}

function renderComplete(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, locale: Locale) {
  const action = state.actions[state.index]
  const title = action === "install" ? screen.completeTitle : copy.actions[action].label
  const body = header(frame, copy, title, state.simulate)
  const room = Math.max(1, body.columns - 4)
  const archive = state.diagnosticArchive
  const credential = state.initialInstall ? state.credential : undefined
  const nav = credential ? "↑↓   enter   esc" : `enter ${screen.backHome} · esc · L`
  const bodyEnd = frame.rect.rows - wrap(nav, room).length - (credential ? 2 : 0)
  let y = body.y + 1
  const write = (value: string, style: StyleInput) => {
    if (y < bodyEnd) text(frame, 2, y++, value, style)
  }
  const help = action === "status" ? hostHelp(state, locale, screen) : ""
  const result = archive ? screen.diagnosticsSaved : help ? screen.host :
    state.simulate ? copy.simulationComplete : action === "install" ? copy.installationComplete : screen.operationComplete
  const resultLines = wrap(result, Math.max(1, room - 2))
  const installed = Boolean(state.host.edition || action === "install")
  const showAddress = installed && (["ready", "running"].includes(state.host.code) || action === "install")
  const identity = `${copy[state.edition]} ${state.host.version ?? ""}`
  const status = `${hostLabel(state.host, screen)}  ·  ${identity}`
  const statusLines = installed ? wrap(status, room) : []
  const address = `${screen.openAddress}: ${state.address}`
  const addressLines = showAddress ? wrap(address, room) : []
  const credentialLines = credential ? lines(credential, room) : []
  const credentialRows = credential ? credentialLines.length + 1 : 0
  const summaryRows = credentialRows + statusLines.length + addressLines.length
  if (state.updateChecksUnsupported) {
    if (credential) y = body.y
    for (const line of wrap(screen.updateChecksUnsupported, room)) {
      if (y + credentialRows < bodyEnd) write(line, danger)
    }
  }
  if (!credential || y + resultLines.length + Math.min(summaryRows, credentialRows + Number(installed) + addressLines.length) <= bodyEnd) {
    if (y < bodyEnd) text(frame, 2, y, "●", help ? danger : green)
    for (const line of resultLines) if (y < bodyEnd) text(frame, 4, y++, line, { ...white, bold: true })
  }
  if (archive) {
    for (const line of lines(archive, room)) write(line, white)
  }
  if (installed) {
    const identityLines = credential && y + summaryRows > bodyEnd ? wrap(identity, room) : statusLines
    for (const line of identityLines) if (y + credentialRows < bodyEnd) write(line, muted)
    if (showAddress) {
      const available = Math.max(0, bodyEnd - y - credentialRows)
      const target = credential && addressLines.length > available ? wrap(state.address, room) : addressLines
      for (const line of target.slice(0, available)) write(line, white)
    }
  }
  if (state.initialInstall) {
    if (y + credentialLines.length + 1 < bodyEnd) y++
    write(fit(copy.actions.credential.label, room), { ...white, bold: true })
    if (credential) {
      if (y + credentialLines.length <= bodyEnd) {
        for (const line of credentialLines) write(line, { ...background, fg: "#fbbf24", bold: true })
      }
      const hint = state.simulate ? screen.credentialSimulation : screen.credentialHint
      for (const line of wrap(hint, room)) write(line, muted)
      if (state.copyRequested) {
        frame.copy(credential)
        state.copyRequested = false
        state.credentialCopied = true
      }
      y = menu(frame, Math.min(y + 1, bodyEnd), state.choice, [screen.backHome, state.credentialCopied ? screen.copied : screen.copyCredential])
    } else {
      for (const line of wrap(copy.actions.credential.detail, room)) write(line, danger)
    }
  } else if (!archive) {
    const message = action === "uninstall" ? state.purged ? screen.purged : screen.kept : help || copy.actions[action].detail
    if (y + 1 < bodyEnd) y++
    for (const line of wrap(message, room)) write(line, help ? danger : muted)
  }
  footer(frame, y + 1, nav)
}

function renderError(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, locale: Locale) {
  const action = state.actions[state.index]
  const [cause, fix] = failureAdvice(locale, state.issue.code, state.issue.reason)
  const title = state.preflightIssue ? screen.preflightTitle : action === "install" ? screen.errorTitle : screen.operationFailed
  const body = header(frame, copy, title, state.simulate)
  const step = action === "install" && !state.preflightIssue && state.installStep ? screen.installSteps[state.installStep - 1] : ""
  const detail = action === "install" ? copy[state.edition] : copy.actions[action].label
  const room = Math.max(1, Math.min(80, body.columns - 4))
  let y = body.y + 1
  const write = (value: string, style: StyleInput = white) => {
    for (const line of wrap(value, room)) text(frame, 2, y++, line, style)
  }
  write(step ? `${detail} · ${step}` : detail, accent)
  y++
  const setup = state.setup
  const status = state.setupStatus
  if (status === "waiting") {
    if (setup?.kind === "download") write(screen.manualDocker)
    write(busyLabel(frame, process.platform === "linux" ? screen.startingEngine : screen.dockerWait, process.env.REDUCE_MOTION === "1"), green)
  } else {
    const problem = setup?.kind === "install" ? screen.engineMissing : setup?.kind === "start" ? screen.engineStopped : cause
    write("× " + (status ? screen[status] : problem), danger)
    if (state.measurement) write(screen.resources + "  " + state.measurement)
    y++
    if (status === "openFailed") write(setup?.kind === "download" ? dockerDownload() : "Docker.app")
    if (status === "engineFailed" || (status === "dockerTimeout" && process.platform === "linux")) {
      write("journalctl -u docker.service -n 30", muted)
      write("https://docs.docker.com/engine/install/", muted)
    } else if (setup?.kind === "start") write("systemctl start docker.service", muted)
    else if (setup?.kind === "download") write(screen.manualDocker, muted)
    else if (!setup) {
      write("→ " + fix)
      if (process.platform === "linux" && ["docker_missing", "docker_unreachable", "docker_api", "tools"].includes(state.issue.code)) {
        write("https://docs.docker.com/engine/install/", muted)
      }
    }
  }
  if (state.preflightIssue) {
    const setupLabel = setup?.kind === "open" ? screen.openDocker : setup?.kind === "download" ? screen.downloadDocker
      : setup?.kind === "start" ? screen.startEngine : screen.installDocker
    const choices = errorChoices(setup?.kind, status)
    const labels = choices.map(choice => choice === "setup" ? setupLabel : choice === "edition" ? copy.edition : screen.recheck)
    y = menu(frame, y + 1, state.choice, labels)
    footer(frame, y + 1, "↑↓   enter   esc " + screen.back)
    return
  }
  footer(frame, y + 1, requiresConfirmation(action) ? "enter " + screen.backHome + " · L" : "enter " + screen.retry + " · esc " + screen.backHome + " · L")
}

function renderLanguage(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>, currentLocale: Locale) {
  const body = header(frame, copy, screen.languageTitle, state.simulate)
  const nav = `enter ${screen.applyLanguage} · esc ${screen.cancel}`
  const room = Math.max(1, body.columns - 4)
  const space = Math.max(1, frame.rect.rows - body.y - wrap(nav, room).length - 2)
  const first = Math.max(0, state.languageIndex - space + 1)
  let y = body.y + 1
  for (let index = first; index < Math.min(supportedLocales.length, first + space); index++) {
    const locale = supportedLocales[index]
    const selected = index === state.languageIndex
    const label = localeNames[locale] + (locale === currentLocale ? "  ●" : "")
    if (selected) text(frame, 2, y, "▸", accent)
    text(frame, 4, y++, fit(label, room - 2), selected ? { ...white, bold: true } : white)
  }
  footer(frame, y + 1, nav)
}

function menu(frame: Frame, row: number, selected: number, labels: string[], destructive = -1) {
  const room = Math.max(1, Math.min(frame.rect.columns, 90) - 6)
  for (const [index, label] of labels.entries()) {
    const active = index === selected
    const style = index === destructive ? danger : active ? accent : white
    const parts = wrap(label, room)
    if (active) text(frame, 2, row, "▸", style)
    for (const part of parts) text(frame, 4, row++, part, { ...style, bold: active })
  }
  return row
}

function renderChoices(frame: Frame, state: State, copy: ReturnType<typeof copyFor>, screen: ReturnType<typeof screenCopy>) {
  const action = state.actions[state.index]
  const tools = state.screen === "tools"
  const uninstall = state.screen === "uninstall"
  const title = tools ? screen.tools : uninstall ? copy.actions.uninstall.label : screen.confirmAction
  const body = header(frame, copy, title, state.simulate)
  const room = Math.max(1, body.columns - 4)
  let row = body.y + 1
  if (tools) {
    row = menu(frame, row, state.choice, [screen.languageTitle, screen.refresh, screen.exit])
  } else if (uninstall) {
    text(frame, 2, row++, fit(state.running ? copy.preparing : copy.actions.uninstall.detail, room), muted)
    row = menu(frame, row + 1, state.choice, [screen.keep, screen.purge], 1)
  } else {
    const scope = state.purge
    const selected = copy.actions[action]
    const edition = state.host.edition === "full" ? copy.full : copy.core
    const detail = action === "convert" ? edition + " → " + (state.edition === "full" ? copy.full : copy.core)
      : action === "upgrade" ? state.host.version + " → " + state.latest : ""
    if (scope) {
      const summary = [edition + " " + scope.version, scope.installDir, scope.volumes.join("  "), scope.networks.join("  ")]
      const content = summary.flatMap(line => wrap(line, room))
      const warning = wrap(screen.purgeWarning, room)
      const available = frame.rect.rows - row - warning.length - 5
      if (available < 1 || widthOf(screen.purge) > room - 2) {
        state.pages = 0
        state.choice = 0
        footer(frame, row, screen.enlarge)
        return
      }
      const pages = Math.ceil(content.length / available)
      if (state.pages !== pages) {
        state.page = 0
        state.choice = 0
        state.pages = pages
      }
      for (const line of warning) text(frame, 2, row++, line, danger)
      for (const line of content.slice(state.page * available, (state.page + 1) * available)) text(frame, 2, row++, line, white)
    } else {
      text(frame, 2, row++, fit(selected.label, room), { ...white, bold: true })
      for (const line of wrap(action === "uninstall" ? screen.keep : selected.detail, room)) text(frame, 2, row++, line, muted)
      if (detail) text(frame, 2, row++, fit(detail, room), accent)
    }
    const more = scope && state.page + 1 < state.pages
    const labels = confirmationChoices(action, !!scope).map(id =>
      id === "cancel" ? screen.cancel : id === "execute" ? selected.label : more ? screen.next : screen[id])
    row = menu(frame, row + 1, state.choice, labels, scope && !more ? 1 : -1)
  }
  const page = state.purge && state.pages > 1 ? "  " + (state.page + 1) + "/" + state.pages : ""
  footer(frame, row + 1, "↑↓   enter   esc " + screen.back + page)
}

function viewFor(state: State, getLocale: () => Locale) {
  const spring = createSpring(0)
  return (frame: Frame) => {
    const locale = getLocale()
    const copy = copyFor(locale)
    const screen = screenCopy(locale)
    paint(frame, frame.rect, background)
    if (state.screen === "home") renderHome(frame, state, copy, screen, locale)
    else if (state.screen === "tools" || state.screen === "uninstall" || state.screen === "confirm") renderChoices(frame, state, copy, screen)
    else if (state.screen === "edition") renderEdition(frame, state, copy, screen)
    else if (state.screen === "preflight") renderPreflight(frame, state, copy, screen)
    else if (state.screen === "running") renderRunning(frame, state, copy, screen, spring)
    else if (state.screen === "complete") renderComplete(frame, state, copy, screen, locale)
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
    preflightPhase: 0, cancelling: false,
    networkResults: [],
    choice: 0, purged: false, page: 0, pages: 1,
    imageCurrent: 0, imageTotal: 0, installStep: 0, credentialCopied: false,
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
    const tools = state.actions.length > 0 && state.index === state.actions.length
    const selected = state.actions[state.index]
    state.actions = actionsFor(state.host, !!state.upgrade)
    state.index = tools ? state.actions.length : Math.max(0, state.actions.indexOf(selected))
  }
  let app: ReturnType<typeof runApp>
  let revision = 0
  let closed = false
  let refreshing = false
  let lookup: { cancel?: () => void } | undefined
  let readiness: ReturnType<typeof setTimeout> | undefined
  let engineAction: DockerSetup | undefined
  let activeAbort: AbortController | undefined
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
  const goHome = (force = false) => {
    cancelLookup()
    const refreshHost = force || state.screen === "error" || state.screen === "confirm" || state.screen === "uninstall"
    state.purge = undefined
    state.choice = 0
    state.diagnosticArchive = undefined
    state.credential = undefined
    state.initialInstall = false
    state.screen = "home"
    state.title = ""
    state.plan = undefined
    state.cancelling = false
    state.notice = undefined
    setHost(state.host)
    state.index = 0
    state.actions = actionsFor(state.host)
    if (refreshHost) { state.upgrade = undefined; state.latest = undefined; state.lookup = undefined; void refresh(true) }
    else void checkRelease()
    app.redraw()
  }
  const showError = (events: ManagerEvent[], fallback?: string) => {
    state.purge = undefined
    state.choice = 0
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
    state.cancelling = false
    state.screen = "error"
    app.redraw()
  }
  const preflight = async () => {
    cancelLookup()
    state.choice = 0
    state.screen = "preflight"
    state.plan = undefined
    state.running = !simulate
    state.preflightPhase = 0
    state.cancelling = false
    app.redraw()
    if (simulate) return
    const controller = new AbortController()
    activeAbort = controller
    state.setup = undefined
    if (process.platform === "linux") {
      const action = await linuxEngine("probe")
      if (controller.signal.aborted) {
        if (activeAbort === controller) activeAbort = undefined
        state.running = false
        state.cancelling = false
        state.screen = "edition"
        app.redraw()
        return
      }
      if (action === "install" || action === "start") {
        if (activeAbort === controller) activeAbort = undefined
        state.setup = { kind: action }
        return showError([], action === "install" ? "docker_missing" : "docker_unreachable")
      }
    }
    const plan = await runEngine({ action: "plan", edition: state.edition, lang: currentLocale, port, version }, (event) => {
      const phase = nextPreflightPhase(state.preflightPhase, event)
      if (phase !== state.preflightPhase) {
        state.preflightPhase = phase
        if (state.screen === "preflight") app.redraw()
      }
    }, { signal: controller.signal })
    if (activeAbort === controller) activeAbort = undefined
    if (controller.signal.aborted) {
      state.running = false
      state.cancelling = false
      state.screen = "edition"
      state.plan = undefined
      app.redraw()
      return
    }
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
    state.choice = 0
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
        state.choice = 0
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
    state.choice = 0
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
    state.cancelling = false
    state.notice = undefined
    state.screen = "running"
    state.ok = true
    state.initialInstall = false
    state.title = copy.actions[selected].label
    state.status = simulate ? copy.simulationMode : selected === "install" ? copy.runningInstaller : copy.preparing
    state.stage = ""
    state.progress = 0
    state.imageCurrent = 0
    state.imageTotal = 0
    if (selected === "network") state.networkResults = []
    state.installStep = 0
    state.credential = undefined
    state.credentialCopied = false
    state.copyRequested = false
  }
  const selectUninstall = () => {
    state.purge = undefined
    state.page = 0
    state.choice = 0
    state.screen = "uninstall"
    app.redraw()
  }
  const previewRemoval = async () => {
    const { edition, version } = state.host
    if (!edition || !version) return showError([], "host_changed")
    state.running = true
    app.redraw()
    const result = await previewUninstall({ edition, version, simulate, lang: currentLocale })
    if (result.code !== 0 || !result.scope) return showError(result.events, "host_changed")
    state.pages = 0
    state.purge = result.scope
    state.screen = "confirm"
    state.running = false
    state.choice = 0
    state.page = 0
    app.redraw()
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
    const purge = selected === "uninstall" ? state.purge : undefined
    state.purge = undefined
    state.choice = 0
    state.purged = false
    resetRunState(selected)
    app.redraw()
    const copy = copyFor(currentLocale)
    const events: ManagerEvent[] = []
    const handleEvent = (event: ManagerEvent) => {
      events.push(event)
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
    const controller = selected === "install" ? new AbortController() : undefined
    activeAbort = controller
    const result = await runInteractiveAction({
      action: selected, edition: state.edition, simulate, lang: currentLocale, ...target,
      args: selected === "status" ? ["status", "--overview"] : undefined,
      ...(purge ? { purge, version: purge.version } : {}),
    }, handleEvent, controller ? { signal: controller.signal } : undefined)
    if (activeAbort === controller) activeAbort = undefined
    if (result.code === 130 && state.cancelling) {
      state.cancelling = false
      state.running = false
      state.title = ""
      state.plan = undefined
      state.credential = undefined
      state.initialInstall = false
      setHost(simulate ? state.host : await readOverview())
      state.screen = "home"
      state.index = 0
      setActions()
      state.notice = screenCopy(currentLocale).cancelled
      app.redraw()
      if (!simulate) void checkRelease()
      return
    }
    if (result.code !== 0 || !state.ok) return showError(events)
    state.diagnosticArchive = events.find(event => event.type === "archive")?.archive
    state.updateChecksUnsupported = events.some(event => event.type === "warning")
    state.purged = !!purge
    const overview = selected === "status" && events.length === 1 && events[0].type === "status" ? events[0] : undefined
    setHost(simulate ? simulatedHost(state.host, selected, state.edition, port, !!purge) : overview ?? await readOverview())
    state.running = false
    state.screen = "complete"
    app.redraw()
  }
  const choose = () => {
    const action = state.actions[state.index]
    if (action === "install") return selectEdition()
    cancelLookup()
    state.choice = 0
    if (action === "uninstall") return selectUninstall()
    if (action === "convert") state.edition = state.host.edition === "core" ? "full" : "core"
    if (requiresConfirmation(action)) { state.screen = "confirm"; app.redraw() }
    else void start()
  }
  setHost(await readOverview())
  setActions()
  // Terminal.app uses a profile setting for alternate-screen scrolling.
  const mouse: MouseOptions | false = process.env.TERM_PROGRAM === "Apple_Terminal" ? { motion: false } : false
  const launch = () => runApp({ mouse, theme: { ...defaultTheme, primary: accent, muted, success: green, destructive: danger }, view: viewFor(state, () => currentLocale), keys: (key) => {
    if (state.running) {
      if (matchesShortcut(key, "escape") && !state.cancelling && activeAbort) {
        state.cancelling = true
        activeAbort.abort()
        app.redraw()
      }
      return true
    }
    if (matchesShortcut(key, "q") || matchesShortcut(key, "ctrl+c")) {
      closed = true
      cancelLookup()
      state.credential = undefined
      state.initialInstall = false
      app.stop()
      return true
    }
    if (state.notice) {
      state.notice = undefined
      app.redraw()
    }
    const wheel = key.mouse?.action
    const direction = matchesShortcut(key, "up") || wheel === "scroll-up" ? -1
      : matchesShortcut(key, "down") || wheel === "scroll-down" ? 1 : 0
    const enter = matchesShortcut(key, "enter")
    const escape = matchesShortcut(key, "escape")
    const move = (count: number) => {
      state.choice = moveChoice(state.choice, direction, count)
      app.redraw()
    }
    if (state.screen === "language") {
      if (escape || enter) {
        if (enter) currentLocale = supportedLocales[state.languageIndex] ?? "zh-CN"
        state.screen = state.languageReturn
        if (state.purge) { state.choice = 0; state.page = 0 }
      } else if (direction) state.languageIndex = moveChoice(state.languageIndex, direction, supportedLocales.length)
      app.redraw()
      return true
    }
    if (matchesShortcut(key, "l")) { openLanguage(); return true }
    if (escape) {
      if (state.screen === "home") {
        closed = true
        cancelLookup()
        app.stop()
      } else if (state.screen === "preflight" || (state.screen === "error" && state.preflightIssue)) selectEdition()
      else if (state.screen === "confirm" && state.actions[state.index] === "uninstall") selectUninstall()
      else goHome()
      return true
    }
    if (state.screen === "tools") {
      if (direction) move(3)
      else if (enter) {
        if (state.choice === 0) openLanguage()
        else if (state.choice === 1) goHome(true)
        else { closed = true; cancelLookup(); app.stop() }
      }
      return true
    }
    if (state.screen === "edition") {
      if (direction) {
        state.edition = state.edition === "core" ? "full" : "core"
        app.redraw()
      } else if (enter) void preflight()
      return true
    }
    if (state.screen === "uninstall") {
      if (direction) move(2)
      else if (enter) {
        if (state.choice === 1) void previewRemoval()
        else { state.screen = "confirm"; state.choice = 0; app.redraw() }
      }
      return true
    }
    if (state.screen === "confirm") {
      if (state.purge && !state.pages) return true
      const choices = confirmationChoices(state.actions[state.index], !!state.purge)
      if (direction) move(choices.length)
      else if (enter) {
        if (!choices[state.choice]) return true
        if (choices[state.choice] === "cancel") goHome()
        else if (state.purge && state.page + 1 < state.pages) {
          state.page++
          state.choice = 0
          app.redraw()
        } else void start()
      }
      return true
    }
    if (state.screen === "complete") {
      const canCopy = state.initialInstall && state.credential
      if (direction && canCopy) move(2)
      else if (canCopy && (matchesShortcut(key, "p") || (enter && state.choice === 1))) {
        state.copyRequested = true
        app.redraw()
      } else if (enter) goHome()
      return true
    }
    if (state.screen === "error") {
      if (state.preflightIssue) {
        const options = errorChoices(state.setup?.kind, state.setupStatus)
        if (direction) move(options.length)
        const choice = enter ? options[state.choice] : undefined
        if (matchesShortcut(key, "c") || choice === "edition") { selectEdition(); return true }
        if (state.setupStatus === "waiting") return true
        if (matchesShortcut(key, "r") || choice === "recheck") void preflight()
        else if (choice === "setup" && (state.setup?.kind === "install" || state.setup?.kind === "start") && !state.setupStatus) {
          // Give the package manager the foreground terminal, including its own prompts.
          engineAction = state.setup
          app.stop()
        } else if ((choice === "setup" || matchesShortcut(key, "o")) && (state.setup?.kind === "open" || state.setup?.kind === "download")) {
          void runSetup(state.setup)
        }
      } else if (enter) {
        if (requiresConfirmation(state.actions[state.index])) goHome()
        else choose()
      }
      return true
    }
    if (state.screen === "preflight") {
      if (direction) move(2)
      else if (matchesShortcut(key, "c") || (enter && state.choice === 1)) selectEdition()
      else if (enter) void start()
      return true
    }
    if (direction) { state.index = moveChoice(state.index, direction, state.actions.length + 1); app.redraw(); return true }
    if (matchesShortcut(key, "r")) { if (state.lookup !== "checking") void refresh(true); return true }
    if (matchesShortcut(key, "c") && state.host.code === "fresh") { state.index = state.actions.indexOf("install"); selectEdition(); return true }
    if (enter) {
      if (state.index === state.actions.length) { cancelLookup(); state.screen = "tools"; state.choice = 0; app.redraw() }
      else choose()
      return true
    }
    return false
  } })
  const poll = setInterval(() => {
    if (!simulate && state.screen === "home" && state.lookup !== "checking" && !state.running) void refresh(false)
  }, 15000)
  while (!closed) {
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
    else if (event.type === "warning" && !parsed.json) console.error(screenCopy(locale).updateChecksUnsupported)
    else if (event.type !== "finish") report(publicEvent(event))
  })
  if (result.code !== 0 && !failed) reportFailure(failureDetails(result.events).code)
  report({ type: "finish", ok: result.code === 0, exit_code: result.code })
  process.exitCode = result.code
}

await main()
