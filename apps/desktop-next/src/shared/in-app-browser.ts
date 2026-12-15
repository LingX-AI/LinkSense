import { z } from 'zod'
import type { supportedLocales } from '@linksense/shared'
import { viewBoundsSchema } from './view-bounds.ts'

export const desktopBrowserName: Readonly<Record<(typeof supportedLocales)[number], string>> = {
  'zh-CN': '内置浏览器',
  'en-US': 'In-app Browser',
  'es-ES': 'Navegador integrado',
  'pt-BR': 'Navegador integrado',
  'fr-FR': 'Navigateur intégré',
  'ja-JP': '内蔵ブラウザー',
}

export const desktopBrowserTabLimit = 8
export const desktopBrowserUrlLimit = 8_192

const address = z.string().max(desktopBrowserUrlLimit)
const id = z.uuid()
export const desktopBrowserCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), url: address }),
  z.strictObject({ type: z.literal('navigate'), id, url: address }),
  z.strictObject({ type: z.enum(['select', 'close']), id }),
  z.strictObject({ type: z.enum(['new-tab', 'hide', 'back', 'forward', 'reload', 'stop', 'external', 'focus-page']) }),
  z.strictObject({ type: z.literal('bounds'), bounds: viewBoundsSchema }),
])
export type DesktopBrowserCommand = z.infer<typeof desktopBrowserCommandSchema>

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
  addressFocus: number
  atTabLimit: boolean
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
