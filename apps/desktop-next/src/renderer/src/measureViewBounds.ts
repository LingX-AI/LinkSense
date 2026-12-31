import type { ViewBounds } from '../../shared/view-bounds'

export function measureViewBounds(element: HTMLElement): ViewBounds {
  const { left, top, right, bottom } = element.getBoundingClientRect()
  const x = Math.max(0, Math.round(left))
  const y = Math.max(0, Math.round(top))
  return {
    x, y,
    width: Math.max(0, Math.round(right) - x),
    height: Math.max(0, Math.round(bottom) - y),
  }
}
