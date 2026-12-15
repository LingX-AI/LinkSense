import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import type { Rectangle } from 'electron'
import type { DeviceAvailability } from './computer-mcp.ts'

/** Use Playwright's stable channel in an isolated profile, without requiring another browser install. */
export function taskBrowserTarget(platform = process.platform, env = process.env, exists = existsSync) {
  if (env.LINKSENSE_BROWSER_EXECUTABLE) return { executablePath: env.LINKSENSE_BROWSER_EXECUTABLE }
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)']]
    if (roots.some(root => root && exists(win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))))
      return { channel: 'msedge' }
  }
  return { channel: 'chrome' }
}

export function taskBrowserWindowArgs(workArea?: Rectangle): string[] {
  const aspectWidth = 16
  const aspectHeight = 9
  const defaultWidth = 1120
  const defaultScale = defaultWidth / aspectWidth
  // Leave room around the window on short or narrow displays without changing its ratio.
  const scale = workArea ? Math.max(1, Math.floor(Math.min(
    defaultScale,
    workArea.width * 0.9 / aspectWidth,
    workArea.height * 0.9 / aspectHeight,
  ))) : defaultScale
  const width = aspectWidth * scale
  const height = aspectHeight * scale
  const args = [`--window-size=${width},${height}`]
  if (workArea) {
    const x = workArea.x + Math.floor((workArea.width - width) / 2)
    const y = workArea.y + Math.floor((workArea.height - height) / 2)
    args.push(`--window-position=${x},${y}`)
  }
  return args
}

/** Only one tool can address a task window at a time. A lock invalidates
 * even queued calls that would otherwise execute after an unlock. */
export class BrowserControl {
  private tail: Promise<void> = Promise.resolve()
  private lifetime = new AbortController()
  private readonly device: DeviceAvailability
  private readonly unsubscribe: () => void

  constructor(device: DeviceAvailability) {
    this.device = device
    this.unsubscribe = device.onBlock(() => {
      this.lifetime.abort()
      this.lifetime = new AbortController()
    })
  }

  async run<T>(operation: (signal: AbortSignal) => Promise<T>, request: AbortSignal): Promise<T> {
    if (!this.device.available) throw new Error('The device is unavailable')
    const signal = AbortSignal.any([request, this.lifetime.signal])
    const result = this.tail.then(async () => {
      signal.throwIfAborted()
      const value = await operation(signal)
      signal.throwIfAborted()
      return value
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }

  close(): void {
    this.unsubscribe()
    this.lifetime.abort()
  }
}

export function browserUrl(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Only HTTP and HTTPS browser URLs are allowed.')
  return url.href
}
