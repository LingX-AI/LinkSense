import { z } from 'zod'
import type { WindowsSandboxStatus } from '../shared/protocol'

const readiness = z.object({ status: z.enum(['ready', 'notConfigured', 'updateRequired']) })
const started = z.object({ started: z.literal(true) })
const completed = z.object({ mode: z.literal('elevated'), success: z.boolean() })

/** The inventory app-server owns provisioning. No management requests go to a task worker. */
export class WindowsSandbox {
  private request: (method: string, params: unknown) => Promise<unknown>
  private refresh: () => void
  private pending?: Promise<WindowsSandboxStatus>
  private finish?: (success: boolean) => void

  constructor(request: WindowsSandbox['request'], refresh: () => void) {
    this.request = request
    this.refresh = refresh
  }

  read(): Promise<WindowsSandboxStatus> {
    return this.pending ?? this.check()
  }

  private async check(): Promise<WindowsSandboxStatus> {
    try {
      return readiness.parse(await this.request('windowsSandbox/readiness', null)).status
    } catch {
      return 'failed'
    }
  }

  setup(cwd: string): Promise<WindowsSandboxStatus> {
    this.pending ??= this.configure(cwd).finally(() => { this.pending = undefined })
    return this.pending
  }

  private async configure(cwd: string): Promise<WindowsSandboxStatus> {
    const status = await this.check()
    if (status === 'ready' || status === 'failed') return status
    // Register before sending. Completion is a notification, distinct from the started response.
    const result = new Promise<boolean>(resolve => { this.finish = resolve })
    const timer = setTimeout(() => this.disconnect(), 300_000)
    try {
      const response = await this.request('windowsSandbox/setupStart', { mode: 'elevated', cwd })
      if (!started.safeParse(response).success || !await result) return 'failed'
      // Readiness depends on the app-server's startup config. Leave ongoing tasks untouched.
      this.refresh()
      return await this.check()
    } catch {
      return 'failed'
    } finally {
      clearTimeout(timer)
      this.finish = undefined
    }
  }

  completed(value: unknown): void {
    const event = completed.safeParse(value)
    if (event.success) this.finish?.(event.data.success)
  }

  disconnect(): void {
    this.finish?.(false)
  }
}
