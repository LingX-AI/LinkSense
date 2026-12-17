import { drawMeter, text, truncate, widthOf, type Frame, type StyleInput } from "tui"
import type { ManagerEvent } from "./protocol.js"

const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"

export function nextPreflightPhase(current: number, event: ManagerEvent): number {
  if (event.type === "stage" && (event.step ?? 0) >= 2) return Math.max(current, 1)
  if (event.type === "release") return 2
  return current
}

export function drawPreflightChecks(
  frame: Frame,
  x: number,
  y: number,
  width: number,
  labels: readonly string[],
  running: boolean,
  phase: number,
  reduced: boolean,
): number {
  if (labels.length === 0) return y
  if (running && !reduced) frame.animate()
  const active = Math.max(0, Math.min(labels.length - 1, Math.floor(phase)))
  const mark = reduced ? "•" : spinner[Math.floor(frame.time / 80) % spinner.length]
  let row = y
  for (const [index, label] of labels.entries()) {
    const done = !running || index < active
    const current = running && index === active
    const progressMark = done ? "✓" : current ? mark : "·"
    const style: StyleInput = done ? frame.theme.success : current ? frame.theme.primary : frame.theme.muted
    text(frame, x, row++, truncate(`${progressMark} ${label}`, Math.max(1, width)), style)
  }
  if (running) {
    const value = (active + 0.5) / labels.length
    const percent = `${Math.round(value * 100)}%`
    const meterColumns = Math.max(0, width - widthOf(percent) - 2)
    if (meterColumns > 1) {
      drawMeter(frame, { x, y: row, columns: meterColumns, rows: 1 }, value, {
        style: frame.theme.primary,
        track: frame.theme.muted,
      })
      text(frame, x + width - widthOf(percent), row, percent, frame.theme.muted)
      row++
    }
  }
  return row
}
