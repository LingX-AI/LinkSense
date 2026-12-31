import type { MenuItemConstructorOptions } from 'electron'
import { resolveLocale, type SupportedLocale } from './locale.ts'

const trayQuitLabels: Record<SupportedLocale, string> = {
  'zh-CN': '退出 LinkSense',
  'en-US': 'Exit LinkSense',
}

export function trayQuitItem(platform: NodeJS.Platform, locale: string): MenuItemConstructorOptions | null {
  if (platform !== 'win32') return null
  return { role: 'quit', label: trayQuitLabels[resolveLocale(locale)] }
}

type QuitPrompt = { message: string; detail: string; cancel: string; quit: string }

const prompts: Record<SupportedLocale, QuitPrompt> = {
  'zh-CN': {
    message: '本机任务还在运行，确定退出 LinkSense？',
    detail: '退出会中断本机任务。云端任务将继续运行。',
    cancel: '继续运行', quit: '中断并退出',
  },
  'en-US': {
    message: 'Quit LinkSense while local tasks are running?',
    detail: 'Quitting will interrupt local tasks. Cloud tasks will keep running.',
    cancel: 'Keep running', quit: 'Stop and quit',
  },
}

export function quitPrompt(locale: string): QuitPrompt {
  return prompts[resolveLocale(locale)]
}

type QuitOptions = {
  isActive(): boolean
  confirm(): Promise<boolean>
  cleanup(): Array<() => void | Promise<void>>
  closeBrowserHost(): Promise<void>
  exit(): void
}

type DraftWindow = {
  isDestroyed(): boolean
  webContents: { session: { flushStorageData(): void } }
  once(event: 'closed', listener: () => void): void
  close(): void
}

/** Keep a closed desktop window alive so reopening it preserves the active session. */
export function hideWindowOnClose(hide: () => void) {
  let closing = false
  return {
    onClose(event: { preventDefault(): void }) {
      if (closing) return
      event.preventDefault()
      hide()
    },
    allowClose() { closing = true },
  }
}

/** Give the renderer its pagehide event before forcing an exit. */
export async function closeDraftWindow(window: DraftWindow | null): Promise<void> {
  if (!window || window.isDestroyed()) return
  const { session } = window.webContents
  await new Promise<void>(resolve => {
    window.once('closed', resolve)
    window.close()
  })
  session.flushStorageData()
}

/** Prevent every native quit while confirmation or shutdown is in progress. */
export function createQuitHandler(options: QuitOptions) {
  let pending = false
  return async (event: { preventDefault(): void }): Promise<void> => {
    event.preventDefault()
    if (pending) return
    pending = true
    if (options.isActive() && !(await options.confirm().catch(() => false))) {
      pending = false
      return
    }
    // The browser host owns computer tool processes with their own shutdown bounds.
    // Its shutdown must finish even when the other disposers reach their deadline.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.allSettled([
        (async () => options.closeBrowserHost())(),
        (async () => Promise.race([
          Promise.allSettled(options.cleanup().map(async dispose => dispose())),
          new Promise<void>(resolve => { timer = setTimeout(resolve, 3_000) }),
        ]))(),
      ])
    } finally {
      clearTimeout(timer)
      options.exit()
    }
  }
}
