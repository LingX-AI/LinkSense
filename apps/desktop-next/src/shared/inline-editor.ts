import { localeSchema } from '@linksense/shared'
import { z } from 'zod'
import { canOpenLinkSenseEditor, linkSenseEditorPath, type LinkSenseWebEditor } from './linksense.ts'
import { viewBoundsSchema, type ViewBounds } from './view-bounds.ts'

export { fitViewBounds as editorBounds } from './view-bounds.ts'
const id = z.uuid()
export const editorCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('show'), id, target: z.unknown(), accountScope: z.string().min(1),
    locale: localeSchema, theme: z.enum(['light', 'dark', 'system']), bounds: viewBoundsSchema,
  }),
  z.strictObject({ type: z.literal('resize'), id, bounds: viewBoundsSchema }),
  z.strictObject({ type: z.literal('focus'), id }),
  z.strictObject({ type: z.literal('close'), id }),
])

type ParsedCommand = z.infer<typeof editorCommandSchema>
export type ShowEditor = Extract<ParsedCommand, { type: 'show' }>
export type EditorCommand = Exclude<ParsedCommand, ShowEditor> | (ShowEditor & { target: LinkSenseWebEditor })
export type EditorBounds = ViewBounds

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
