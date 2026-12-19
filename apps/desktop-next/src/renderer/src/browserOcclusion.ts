export interface BrowserOcclusionRect {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserOcclusionOverlay {
  bounds: BrowserOcclusionRect
  modal: boolean
}

function intersects(a: BrowserOcclusionRect, b: BrowserOcclusionRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x &&
    a.y < b.y + b.height && a.y + a.height > b.y
}

export function shouldOccludeBrowser(
  viewport: BrowserOcclusionRect | null,
  overlays: readonly BrowserOcclusionOverlay[],
): boolean {
  if (!viewport || viewport.width <= 0 || viewport.height <= 0) return false
  return overlays.some(overlay => overlay.modal || intersects(viewport, overlay.bounds))
}

export interface TooltipPosition {
  left: number
  top: number
  side: 'top' | 'bottom'
}

export function buttonTooltipPosition(
  anchor: BrowserOcclusionRect,
  width: number,
  height: number,
  windowWidth: number,
  viewport: BrowserOcclusionRect | null,
): TooltipPosition {
  const gap = 9
  const edge = 8
  const centered = anchor.x + (anchor.width - width) / 2
  const left = Math.min(Math.max(centered, edge), windowWidth - width - edge)
  const above = anchor.y >= height + gap + edge
  const top = above ? anchor.y - height - gap : anchor.y + anchor.height + gap
  const side = above ? 'top' : 'bottom'
  if (!viewport || viewport.width <= 0 || viewport.height <= 0 ||
      !intersects(viewport, { x: left, y: top, width, height })) return { left, top, side }

  // Tooltips must never detach the native page. Use the chat column or stay in the toolbar.
  if (viewport.x >= width + 2 * edge) return { left: viewport.x - width - edge, top, side }
  const before = anchor.x - gap - width
  return {
    left: before >= edge ? before : Math.min(anchor.x + anchor.width + gap, windowWidth - width - edge),
    top: Math.max(0, Math.min(anchor.y + (anchor.height - height) / 2, viewport.y - height - edge)),
    side: 'top',
  }
}
