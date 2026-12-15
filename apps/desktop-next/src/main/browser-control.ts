import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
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
