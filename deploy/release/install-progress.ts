import type { Frame } from "tui"
import type { ScreenCopy, UiCopy } from "./i18n.js"
import { drawProgress, type ProgressStep } from "./progress.js"

const steps = ["preflight", "download", "configure", "network", "start", "verify"] as const
const thresholds = [0.2, 0.48, 0.72, 0.8, 0.94, 1]

export interface InstallProgressView {
  running: boolean
  status: string
  progress: number
  stage: string
  installStep: number
  imageCurrent: number
  imageTotal: number
  edition: string
}

export function drawInstallProgress(
  frame: Frame,
  body: { x: number; y: number; columns: number; rows: number },
  copy: UiCopy,
  screen: ScreenCopy,
  view: InstallProgressView,
): void {
  const stepCount = view.installStep ? screen.installSteps.length : copy.checklist.length
  let detail = view.status || copy.preparing
  if (view.installStep) detail = `${copy.stage} ${view.installStep}/${stepCount} · ${detail}`
  if (view.installStep === 4 && view.imageTotal > 0) {
    detail += ` · ${copy.metricImages} ${view.imageCurrent}/${view.imageTotal}`
  }
  const progressSteps: ProgressStep[] = Array.from({ length: stepCount }, (_, index) => {
    const done = view.installStep
      ? index + 1 < view.installStep
      : view.progress >= (thresholds[index] ?? 1)
    const current = view.running && (view.installStep
      ? index + 1 === view.installStep
      : !done && view.stage === steps[index])
    return {
      label: view.installStep ? screen.installSteps[index] : copy.checklist[index],
      state: done ? "done" : current ? "active" : "pending",
    }
  })
  drawProgress(frame, body, {
    running: view.running,
    label: `${view.running ? copy.live : copy.ready} · ${view.edition}`,
    progress: view.progress,
    detail,
    steps: progressSteps,
  })
}
