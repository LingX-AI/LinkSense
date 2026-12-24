import { z } from 'zod'
import type { DesktopLocale } from './locale.ts'
import { viewBoundsSchema } from './view-bounds.ts'

export const desktopBrowserName: Readonly<Record<DesktopLocale, string>> = {
  'zh-CN': '内置浏览器',
  'en-US': 'In-app Browser',
}

export const globalDesktopBrowserScope = 'global'

export function localDesktopBrowserScope(taskId: string): string {
  return `local:${taskId}`
}

export function cloudDesktopBrowserScope(accountScope: string | null, conversationId: string | null): string {
  return `cloud:${accountScope ?? 'signed-out'}:${conversationId ?? 'new'}`
}

export const desktopBrowserTabLimit = 8
export const desktopBrowserUrlLimit = 8_192
export const desktopBrowserAnnotationLimit = 12
export const browserAnnotationNoteLimit = 1_200

const address = z.string().max(desktopBrowserUrlLimit)
const id = z.uuid()
export const desktopBrowserScopeIdSchema = z.string().min(1).max(4_096)
  .refine(value => !/[\u0000-\u001f\u007f]/u.test(value))
export const desktopBrowserCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('show') }),
  z.strictObject({ type: z.literal('open'), url: address }),
  z.strictObject({ type: z.literal('navigate'), id, url: address }),
  z.strictObject({ type: z.enum(['select', 'close']), id }),
  z.strictObject({ type: z.enum(['new-tab', 'hide', 'back', 'forward', 'reload', 'stop', 'external', 'focus-page']) }),
  z.strictObject({ type: z.literal('bounds'), bounds: viewBoundsSchema }),
  z.strictObject({ type: z.literal('occlude'), occluded: z.boolean() }),
])
export type DesktopBrowserCommand = z.infer<typeof desktopBrowserCommandSchema>
export const desktopBrowserRequestSchema = z.strictObject({
  scopeId: desktopBrowserScopeIdSchema,
  command: desktopBrowserCommandSchema,
})
export type DesktopBrowserRequest = z.infer<typeof desktopBrowserRequestSchema>

export interface DesktopBrowserTab {
  id: string
  url: string | null
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error: 'load' | 'blocked' | 'crashed' | null
}

export interface DesktopBrowserState {
  visible: boolean
  activeId: string | null
  tabs: DesktopBrowserTab[]
  activation: number
  addressFocus: number
  atTabLimit: boolean
  annotation: DesktopBrowserAnnotationState
}
export interface DesktopBrowserStateEvent {
  scopeId: string
  state: DesktopBrowserState
}

export const browserAnnotationTool = z.enum(['select', 'pen', 'line', 'arrow', 'rectangle', 'ellipse', 'text'])
export type BrowserAnnotationTool = z.infer<typeof browserAnnotationTool>
export const browserAnnotationColor = z.enum(['clay', 'red', 'blue', 'green', 'black', 'white'])
export type BrowserAnnotationColor = z.infer<typeof browserAnnotationColor>
export const browserAnnotationLineWidth = z.enum(['thin', 'medium', 'thick', 'extra-thick'])
export type BrowserAnnotationLineWidth = z.infer<typeof browserAnnotationLineWidth>
export const browserAnnotationShape = z.enum(['pen', 'line', 'arrow', 'rectangle', 'ellipse'])
export type BrowserAnnotationShape = z.infer<typeof browserAnnotationShape>

export interface DesktopBrowserAnnotationState {
  active: boolean
  toolsVisible: boolean
  tool: BrowserAnnotationTool
  count: number
  selectedId: string | null
}

export const defaultDesktopBrowserAnnotationState: DesktopBrowserAnnotationState = {
  active: false, toolsVisible: true, tool: 'select', count: 0, selectedId: null,
}

const finite = z.number().finite()
const annotationPoint = z.object({ x: finite, y: finite })
const annotationRect = z.object({
  x: finite, y: finite, width: finite.nonnegative(), height: finite.nonnegative(),
})
export type BrowserAnnotationRect = z.infer<typeof annotationRect>
const annotationViewport = z.object({ width: z.int().positive(), height: z.int().positive() })
const annotationImage = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg']),
  data: z.string().min(1).max(8_000_000),
})
const pageUrl = z.string().max(desktopBrowserUrlLimit).refine(value => browserUrl(value) !== null)

export const browserAnnotationContextSchema = z.strictObject({
  styles: z.record(z.string().max(60), z.string().max(160)).optional(),
  ancestors: z.array(z.string().max(320)).max(6).optional(),
  siblings: z.array(z.string().max(320)).max(6).optional(),
})
export type BrowserAnnotationContext = z.infer<typeof browserAnnotationContextSchema>

export const browserAnnotationSchema = z.strictObject({
  id: z.uuid(),
  number: z.int().positive().max(999),
  kind: z.enum(['element', 'drawing', 'text']),
  label: z.string().trim().min(1).max(180),
  note: z.string().max(browserAnnotationNoteLimit),
  url: pageUrl,
  pageTitle: z.string().max(256),
  selector: z.string().max(320).optional(),
  element: z.string().max(320).optional(),
  rect: annotationRect,
  viewport: annotationViewport,
  shape: browserAnnotationShape.optional(),
  points: z.array(annotationPoint).max(1_000).optional(),
  start: annotationPoint.optional(),
  end: annotationPoint.optional(),
  text: z.string().max(1_000).optional(),
  color: browserAnnotationColor.optional(),
  lineWidth: browserAnnotationLineWidth.optional(),
  context: browserAnnotationContextSchema.optional(),
  screenshot: annotationImage.optional(),
})
export type BrowserAnnotation = z.infer<typeof browserAnnotationSchema>
export const browserAnnotationDraftSchema = browserAnnotationSchema.extend({
  included: z.boolean().optional(),
})
export type BrowserAnnotationDraft = BrowserAnnotation & { included?: boolean }

export function browserAnnotationBounds(
  annotation: Pick<BrowserAnnotation, 'kind' | 'rect' | 'points' | 'start' | 'end'>,
): BrowserAnnotationRect {
  if (annotation.kind !== 'drawing') return annotation.rect
  const points = annotation.points?.length
    ? annotation.points
    : annotation.start && annotation.end ? [annotation.start, annotation.end] : []
  if (!points.length) return annotation.rect
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return {
    x, y, width: Math.max(1, Math.max(...xs) - x), height: Math.max(1, Math.max(...ys) - y),
  }
}

export const desktopBrowserAnnotationStateSchema = z.strictObject({
  active: z.boolean(),
  toolsVisible: z.boolean(),
  tool: browserAnnotationTool,
  count: z.int().nonnegative().max(desktopBrowserAnnotationLimit),
  selectedId: z.uuid().nullable(),
})

export const desktopBrowserAnnotationCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set-mode'), active: z.boolean() }),
  z.strictObject({ type: z.literal('set-tool'), tool: browserAnnotationTool }),
  z.strictObject({
    type: z.literal('set-style'), color: browserAnnotationColor, lineWidth: browserAnnotationLineWidth,
  }),
  z.strictObject({ type: z.literal('set-tools-visible'), visible: z.boolean() }),
  z.strictObject({ type: z.literal('remove'), id: z.uuid() }),
  z.strictObject({ type: z.literal('clear') }),
  z.strictObject({
    type: z.literal('restore'),
    annotations: z.array(browserAnnotationSchema).max(desktopBrowserAnnotationLimit),
  }),
  z.strictObject({ type: z.literal('update-note'), id: z.uuid(), note: z.string().max(browserAnnotationNoteLimit) }),
  z.strictObject({
    type: z.literal('configure'),
    locale: z.string().max(24),
    theme: z.enum(['light', 'dark']),
    labels: z.record(z.string(), z.string().max(160)),
  }),
])
export type DesktopBrowserAnnotationCommand = z.infer<typeof desktopBrowserAnnotationCommandSchema>
export const desktopBrowserAnnotationRequestSchema = z.strictObject({
  scopeId: desktopBrowserScopeIdSchema,
  command: desktopBrowserAnnotationCommandSchema,
})
export type DesktopBrowserAnnotationRequest = z.infer<typeof desktopBrowserAnnotationRequestSchema>

export const desktopBrowserAnnotationPageEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state'), state: desktopBrowserAnnotationStateSchema }),
  z.strictObject({ type: z.literal('created'), annotation: browserAnnotationSchema }),
  z.strictObject({ type: z.literal('updated'), annotation: browserAnnotationSchema }),
  z.strictObject({ type: z.literal('removed'), id: z.uuid() }),
  z.strictObject({ type: z.literal('cleared') }),
  z.strictObject({ type: z.literal('commit') }),
  z.strictObject({ type: z.literal('notice'), kind: z.enum(['limit']) }),
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({ type: z.literal('capture-ready'), requestId: z.uuid() }),
])
export type DesktopBrowserAnnotationPageEvent = z.infer<typeof desktopBrowserAnnotationPageEventSchema>
export interface DesktopBrowserAnnotationEvent {
  scopeId: string
  event: DesktopBrowserAnnotationPageEvent
}

/** The LinkSense desktop renderer itself is not a browser page and cannot run in the in-app browser. */
export function isDesktopRendererUrl(value: string, rendererUrl: string | undefined): boolean {
  if (!rendererUrl) return false
  const target = URL.parse(value)
  const renderer = URL.parse(rendererUrl)
  if (!target || !renderer || target.protocol !== renderer.protocol || target.port !== renderer.port) return false
  if (target.hostname === renderer.hostname) return true
  const loopback = (hostname: string) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  return loopback(target.hostname) && loopback(renderer.hostname)
}

/** Only normal web destinations are sent to Chromium or the system browser. */
export function browserUrl(value: string): string | null {
  if (value.length > desktopBrowserUrlLimit || !/^https?:\/\/[^/?#]/iu.test(value) ||
      /[\u0000-\u0020\u007f\\]/u.test(value)) return null
  const url = URL.parse(value)
  return url?.hostname && !url.username && !url.password && url.href.length <= desktopBrowserUrlLimit ? url.href : null
}

const localAddress = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/iu
const hostAddress = /^(?:\[[0-9a-f:]+\]|[^\s@:/?#]+\.[^\s@:/?#]+)(?::\d+)?(?=[/?#]|$)/iu

export function browserAddress(value: string): string | null {
  const input = value.trim()
  if (localAddress.test(input)) return browserUrl(`http://${input}`)
  if (hostAddress.test(input)) return browserUrl(`https://${input}`)
  return browserUrl(input)
}

const shortcuts = { l: 'address', t: 'new-tab', w: 'close', r: 'reload' } as const
export function browserShortcut(input: Pick<Electron.Input,
  'type' | 'key' | 'meta' | 'control' | 'shift' | 'alt' | 'isComposing' | 'isAutoRepeat'>) {
  if (input.type !== 'keyDown' || input.isComposing || input.isAutoRepeat || input.meta === input.control ||
      input.alt || input.shift) return null
  const key = input.key.toLowerCase()
  return Object.hasOwn(shortcuts, key) ? shortcuts[key as keyof typeof shortcuts] : null
}
