import type { ViewBounds } from './view-bounds.ts'
import { fitViewBounds } from './view-bounds.ts'

export interface BrowserViewPlacementInput {
  selected: boolean
  visible: boolean
  occluded: boolean
  hasView: boolean
  hasError: boolean
  bounds: ViewBounds | null
  lastBounds: ViewBounds | null
  width: number
  height: number
  zoom: number
}

export interface BrowserViewPlacement {
  attached: boolean
  visible: boolean
  bounds: ViewBounds | null
}

const backgroundBounds = (lastBounds: ViewBounds | null, width: number, height: number, zoom: number): ViewBounds => {
  if (lastBounds && lastBounds.width > 0 && lastBounds.height > 0) {
    const fitted = fitViewBounds(lastBounds, width, height, zoom)
    if (fitted.width > 0 && fitted.height > 0) return fitted
  }
  return {
    x: 0,
    y: 0,
    width: Math.min(Math.max(1, width), 1280),
    height: Math.min(Math.max(1, height), 900),
  }
}

/**
 * The active page stays attached to the window even when the browser panel is
 * collapsed, but is kept invisible so background automation can drive it while
 * only the user can reveal the panel.
 */
export function browserViewPlacement(input: BrowserViewPlacementInput): BrowserViewPlacement {
  if (!input.hasView || input.hasError) return { attached: false, visible: false, bounds: null }
  const panel = input.selected && input.visible && !input.occluded ? input.bounds : null
  if (panel && panel.width > 0 && panel.height > 0) {
    const fitted = fitViewBounds(panel, input.width, input.height, input.zoom)
    if (fitted.width > 0 && fitted.height > 0) return { attached: true, visible: true, bounds: fitted }
  }
  return {
    attached: true,
    visible: false,
    bounds: backgroundBounds(input.lastBounds, input.width, input.height, input.zoom),
  }
}