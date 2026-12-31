import type { Message } from '../../shared/protocol'

export interface ThreadPosition {
  firstId: string
  id: string
  /** Top of the first visible message relative to the scroller, including partial rows. */
  offset: number
}

export const threadPageSize = 40

interface ThreadRow {
  index: number
  gap?: { remaining: number; loadId: string }
}

/**
 * Retain the live page plus the preceding page while the current page is short.
 * Requested pages are independent: jumping far back must not mount the whole gap.
 */
export function buildThreadWindow(
  messages: readonly Pick<Message, 'id'>[],
  requested: ReadonlySet<string>,
): { rows: ThreadRow[] } {
  const rows: ThreadRow[] = []
  const recent = Math.max(0, messages.length - threadPageSize)
  let next = 0
  for (let start = 0; start < messages.length; start += threadPageSize) {
    const end = Math.min(start + threadPageSize, messages.length)
    let included = end > recent
    for (let index = start; !included && index < end; index++) included = requested.has(messages[index].id)
    for (let index = start; index < end; index++) {
      if (!included) continue
      const row: ThreadRow = { index }
      if (index > next) {
        // A leading gap grows toward the past. Between two open pages, continue reading forward.
        const loadIndex = next === 0 ? index - threadPageSize : next
        row.gap = { remaining: index - next, loadId: messages[loadIndex].id }
      }
      rows.push(row)
      next = index + 1
    }
  }
  return { rows }
}

/** Last message at or above the probe. Read only a logarithmic number of DOM positions. */
export function messageAtHeight(count: number, probe: number, top: (index: number) => number): number {
  if (count === 0) return -1
  let low = 0
  let high = count
  while (low < high) {
    const mid = (low + high) >>> 1
    if (top(mid) <= probe) low = mid + 1
    else high = mid
  }
  return Math.max(0, low - 1)
}
