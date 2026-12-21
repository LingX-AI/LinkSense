import { drawMeter, text, truncate, widthOf, wrap, type Frame } from "tui"
import { spinnerMark } from "./spinner.js"
import { background, white } from "./theme.js"

const working = { ...background, fg: "#ffb86b" } as const

export interface ProgressStep {
  label: string
  state: "done" | "active" | "pending"
}

export interface ProgressView {
  running: boolean
  label: string
  progress: number
  detail: string
  steps: readonly ProgressStep[]
}

export function drawProgress(
  frame: Frame,
  body: { x: number; y: number; columns: number; rows: number },
  view: ProgressView,
): number {
  const reduced = process.env.REDUCE_MOTION === "1"
  const mark = view.running ? spinnerMark(frame, reduced) : "●"
  const label = `${mark} ${view.label}`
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
    { style: view.running ? working : frame.theme.success, track: { ...background, fg: "#334155" } },
  )
  text(frame, percentX, meterY, percent, frame.theme.muted)
  const detailLines = wrap(view.detail, room)
  detailLines.forEach((line, index) => text(frame, 2, meterY + 2 + index, line, frame.theme.muted))
  const stepsY = meterY + 3 + detailLines.length
  for (const [index, step] of view.steps.entries()) {
    const active = step.state === "active"
    const done = step.state === "done"
    const stepMark = done ? "✓" : active ? spinnerMark(frame, reduced) : "·"
    const style = active ? { ...working, bold: true } : done ? white : frame.theme.muted
    text(frame, 2, stepsY + index, stepMark, done ? frame.theme.success : style)
    text(frame, 4, stepsY + index, truncate(step.label, Math.max(1, room - 2)), style)
  }
  return stepsY + view.steps.length
}
