import type { Frame } from "tui"
import type { ScreenCopy, UiCopy } from "./i18n.js"
import { drawProgress, type ProgressStep } from "./progress.js"
import type { ManagerEvent } from "./protocol.js"

export function nextPreflightPhase(current: number, event: ManagerEvent): number {
  if (event.type === "stage" && (event.step ?? 0) >= 2) return Math.max(current, 1)
  if (event.type === "release") return 2
  return current
}

export interface PreflightProgressView {
  running: boolean
  phase: number
  edition: string
  completeDetail: string
}

export function drawPreflightProgress(
  frame: Frame,
  body: { x: number; y: number; columns: number; rows: number },
  copy: UiCopy,
  screen: ScreenCopy,
  view: PreflightProgressView,
): number {
  const labels = [screen.installSteps[0], screen.installSteps[1], `${copy.edition}: ${view.edition}`]
  const active = Math.max(0, Math.min(labels.length - 1, Math.floor(view.phase)))
  const steps: ProgressStep[] = labels.map((label, index) => ({
    label,
    state: !view.running || index < active ? "done" : index === active ? "active" : "pending",
  }))
  return drawProgress(frame, body, {
    running: view.running,
    label: `${view.running ? copy.checking : screen.readyToInstall} · ${view.edition}`,
    progress: view.running ? (active + 0.5) / labels.length : 1,
    detail: view.running ? `${copy.stage} ${active + 1}/${labels.length} · ${labels[active]}` : view.completeDetail,
    steps,
  })
}
