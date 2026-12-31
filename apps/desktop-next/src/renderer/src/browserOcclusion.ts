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
