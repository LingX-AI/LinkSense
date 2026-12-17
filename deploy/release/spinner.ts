import type { Frame } from "tui"

const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"

export function spinnerMark(frame: Frame, reduced: boolean): string {
  if (!reduced) frame.animate()
  return reduced ? "•" : spinner[Math.floor(frame.time / 80) % spinner.length]
}

export function busyLabel(frame: Frame, label: string, reduced: boolean): string {
  return `${spinnerMark(frame, reduced)} ${label}`
}
