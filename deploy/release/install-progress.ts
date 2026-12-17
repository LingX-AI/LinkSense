import { drawMeter, text, truncate, widthOf, type Frame } from "tui"
import type { ScreenCopy, UiCopy } from "./i18n.js"
import { spinnerMark } from "./spinner.js"

const steps = ["preflight", "download", "configure", "network", "start", "verify"] as const
const thresholds = [0.2, 0.48, 0.72, 0.8, 0.94, 1]
const working = { fg: "#ffb86b" } as const
const textColor = { fg: "#f8fafc" } as const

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
  const reduced = process.env.REDUCE_MOTION === "1"
  const mark = view.running ? spinnerMark(frame, reduced) : "●"
  const label = `${mark} ${view.running ? copy.live : copy.ready} · ${view.edition}`
  const percent = `${Math.round(view.progress * 100)}%`
  const room = Math.max(1, body.columns - 4)
  const percentX = body.columns - 2 - widthOf(percent)
  const stacked = percentX - widthOf(label) - 6 < 12
  const meterY = body.y + (stacked ? 2 : 1)
  const meterX = stacked ? 2 : 4 + widthOf(label)
  text(frame, 2, body.y + 1, truncate(label, stacked ? room : Math.max(1, meterX - 3)), view.running ? working : frame.theme.success)
  drawMeter(
    frame,
    { x: meterX, y: meterY, columns: Math.max(0, percentX - meterX - 2), rows: 1 },
    view.progress,
    { style: view.running ? working : frame.theme.success, track: { fg: "#334155" } },
  )
  text(frame, percentX, meterY, percent, frame.theme.muted)

  const stepCount = view.installStep ? screen.installSteps.length : copy.checklist.length
  let detail = view.status || copy.preparing
  if (view.installStep) detail = `${copy.stage} ${view.installStep}/${stepCount} · ${detail}`
  if (view.installStep === 4 && view.imageTotal > 0) {
    detail += ` · ${copy.metricImages} ${view.imageCurrent}/${view.imageTotal}`
  }
  text(frame, 2, meterY + 2, truncate(detail, room), frame.theme.muted)

  const stepsY = meterY + 4
  for (let index = 0; index < stepCount; index += 1) {
    const done = view.installStep
      ? index + 1 < view.installStep
      : view.progress >= (thresholds[index] ?? 1)
    const current = view.running && (view.installStep
      ? index + 1 === view.installStep
      : !done && view.stage === steps[index])
    const stepMark = done ? "✓" : current ? spinnerMark(frame, reduced) : "·"
    const style = current ? { ...working, bold: true } : done ? textColor : frame.theme.muted
    text(frame, 2, stepsY + index, stepMark, done ? frame.theme.success : style)
    text(frame, 4, stepsY + index, truncate(view.installStep ? screen.installSteps[index] : copy.checklist[index], Math.max(1, room - 2)), style)
  }
}
