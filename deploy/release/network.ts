import { text, truncate, type Frame, type Rect } from "tui"
import type { ScreenCopy } from "./i18n.js"
import type { ManagerEvent } from "./protocol.js"

const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"

export function drawNetworkCheck(frame: Frame, card: Rect, copy: ScreenCopy, results: ManagerEvent[], reduced: boolean): void {
  // The optional tokenizer check and early exits make a fixed percentage misleading.
  if (!reduced) frame.animate()
  const mark = reduced ? "•" : spinner[Math.floor(frame.time / 80) % spinner.length]
  const room = Math.max(1, card.columns - 4)
  text(frame, card.x + 2, card.y + 1, truncate(mark + " " + copy.checkingNetwork, room), frame.theme.primary)
  let row = card.y + 3
  const labels: Record<string, string> = copy.probes
  for (const result of results) {
    if (row >= card.y + card.rows) break
    if (result.type !== "network" || !result.code || !result.source) continue
    const label = labels[result.code]
    if (typeof label !== "string") continue
    const ok = result.source === "pass"
    text(frame, card.x + 2, row++, truncate((ok ? "✓ " : "× ") + label, room), ok ? frame.theme.success : frame.theme.destructive)
  }
}
