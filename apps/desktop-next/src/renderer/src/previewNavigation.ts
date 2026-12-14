interface TabCommand {
  type: 'focus' | 'select' | 'close'
  index: number
}

/** Cloud previews fetch on activation. Arrow keys only move focus there. */
export function previewTabKey(
  key: string, index: number, count: number, manual: boolean, closeDisabled: boolean,
): TabCommand | null {
  if (index < 0 || index >= count) return null
  const type = manual ? 'focus' : 'select'
  switch (key) {
    case 'ArrowLeft': return { type, index: (index + count - 1) % count }
    case 'ArrowRight': return { type, index: (index + 1) % count }
    case 'Home': return { type, index: 0 }
    case 'End': return { type, index: count - 1 }
    case 'Delete': return closeDisabled ? null : { type: 'close', index }
    default: return null
  }
}

/** Mouse-wheel fallback only. Native horizontal trackpad scrolling and pinch zoom take priority. */
export function tabWheelOffset(
  event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey'>,
  width: number,
): number {
  if (event.ctrlKey || event.deltaX) return 0
  const unit = event.deltaMode === 2 ? width : event.deltaMode === 1 ? 16 : 1
  return event.deltaY * unit
}

type HorizontalBounds = Pick<DOMRect, 'left' | 'right'>

export function tabRevealOffset(strip: HorizontalBounds, tab: HorizontalBounds, closing: boolean): number {
  // Pointer focus arrives before click. Moving the strip here can cancel a close on another tab.
  if (closing) return 0
  const left = tab.left - strip.left - 8
  return left < 0 ? left : Math.max(0, tab.right - strip.right + 8)
}
