import { z } from 'zod'

const coordinate = z.number().int().nonnegative().max(2 ** 31 - 1)
export const viewBoundsSchema = z.strictObject({
  x: coordinate, y: coordinate, width: coordinate, height: coordinate,
})
export type ViewBounds = z.infer<typeof viewBoundsSchema>

export function fitViewBounds(bounds: ViewBounds, width: number, height: number, zoom: number): ViewBounds {
  const x = Math.min(width, Math.round(bounds.x * zoom))
  const y = Math.min(height, Math.round(bounds.y * zoom))
  return {
    x, y,
    width: Math.min(width - x, Math.round(bounds.width * zoom)),
    height: Math.min(height - y, Math.round(bounds.height * zoom)),
  }
}
