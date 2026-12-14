import { localeSchema } from '@linksense/shared'
import { z } from 'zod'
import { canOpenLinkSenseEditor, linkSenseEditorPath, type LinkSenseWebEditor } from './linksense.ts'

const coordinate = z.number().int().nonnegative().max(2 ** 31 - 1)
const boundsSchema = z.strictObject({
  x: coordinate, y: coordinate, width: coordinate, height: coordinate,
})
const id = z.uuid()
export const editorCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('show'), id, target: z.unknown(), accountScope: z.string().min(1),
    locale: localeSchema, theme: z.enum(['light', 'dark', 'system']), bounds: boundsSchema,
  }),
  z.strictObject({ type: z.literal('resize'), id, bounds: boundsSchema }),
  z.strictObject({ type: z.literal('focus'), id }),
  z.strictObject({ type: z.literal('close'), id }),
])

type ParsedCommand = z.infer<typeof editorCommandSchema>
export type ShowEditor = Extract<ParsedCommand, { type: 'show' }>
export type EditorCommand = Exclude<ParsedCommand, ShowEditor> | (ShowEditor & { target: LinkSenseWebEditor })
export type EditorBounds = z.infer<typeof boundsSchema>

/** Resolve only known product routes. No URL or credential is accepted from the renderer. */
export function editorDestination(input: ShowEditor, origin: string, scope: string): string {
  if (input.accountScope !== scope || !canOpenLinkSenseEditor(origin)) throw new Error('Invalid editor session')
  return new URL(linkSenseEditorPath(input.target, scope), origin).href
}

export function inEditorOrigin(value: string, origin: string): boolean {
  const url = URL.parse(value)
  return url !== null && (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin
}

export function settingsSearchShortcut(input: Pick<Electron.Input,
  'type' | 'key' | 'meta' | 'control' | 'shift' | 'alt' | 'isAutoRepeat' | 'isComposing'>): boolean {
  return input.type === 'keyDown' && !input.isAutoRepeat && !input.isComposing &&
    (input.meta || input.control) && !input.alt && !input.shift && input.key.toLowerCase() === 'k'
}

export function editorBounds(bounds: EditorBounds, width: number, height: number, zoom: number): EditorBounds {
  const x = Math.min(width, Math.round(bounds.x * zoom))
  const y = Math.min(height, Math.round(bounds.y * zoom))
  return {
    x, y,
    width: Math.min(width - x, Math.round(bounds.width * zoom)),
    height: Math.min(height - y, Math.round(bounds.height * zoom)),
  }
}
