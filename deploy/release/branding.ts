import { text, type Frame } from "tui"

// Sampled from apps/web/public/brand/linksense-icon.png at two by four dots per cell.
const fullMark = [
  " ⠑⠒⠦⠤⠤⠤⢴⣶⡶⢶⣦⣤⡶ ",
  "          ⠾⣖⣻⠆ ",
  "     ⣀⣠⣤⣤⣐⣛⣷⣖⡧ ",
  "  ⠠⢖⣒⣾⣛⣳⣶⠾⠭⠭⢷⣾⠗",
  " ⢀⣮⠽⠒⠚⠉⠁  ⠐⠉⠉⠁ ",
  "⠰⠋             ",
]

const compactMark = [
  "  ⠒⠒⠒⠖⣦⡖ ",
  "  ⣄⣰⣶⣶⣿⣿⠄",
  "⠠⠒⠉⠁     ",
]

const brandBlue = { fg: "#438cff" as const }
const brandGlow = { fg: "#7dd3fc" as const }
const brandFlash = { fg: "#f8fafc" as const }

export function drawBrandMark(frame: Frame, x: number, y: number, compact = false, reduced = false): void {
  const rows = compact ? compactMark : fullMark
  if (reduced) {
    rows.forEach((cells, row) => text(frame, x, y + row, cells, brandBlue))
    return
  }
  const sweep = Math.floor(frame.time / 41) - 2
  if (sweep < rows[0].length) frame.animate()
  for (const [row, cells] of rows.entries()) {
    text(frame, x, y + row, cells, brandBlue)
    if (sweep < 0) continue
    for (let column = Math.max(0, sweep - 1); column <= Math.min(cells.length - 1, sweep + 1); column++) {
      if (cells[column] === " ") continue
      text(frame, x + column, y + row, cells[column], column === sweep ? brandFlash : brandGlow)
    }
  }
}
