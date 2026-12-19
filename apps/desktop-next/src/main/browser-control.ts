import type { DeviceAvailability } from './computer-mcp.ts'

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
