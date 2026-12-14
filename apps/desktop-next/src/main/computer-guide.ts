import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { computerGuideRequest, type ComputerGuideRequest } from '../shared/computer-permissions.ts'
import type { ComputerGuideResult, ComputerStatus } from '../shared/protocol'
import type { DeviceAvailability } from './computer-mcp'

type GuideProcess = Pick<ChildProcessByStdio<Writable, Readable, null>, 'stdin' | 'stdout' | 'kill' | 'once'>
type LaunchGuide = (permission: ComputerGuideRequest['permission'], locale: ComputerGuideRequest['locale']) => GuideProcess

/** One short-lived panel per app. The helper can signal readiness, never permission or approval. */
export class ComputerPermissionGuide {
  private readonly device: DeviceAvailability
  private readonly status: () => Promise<ComputerStatus>
  private readonly launch: LaunchGuide
  private active?: { id: string; finish: (result: ComputerGuideResult) => void }

  constructor(device: DeviceAvailability, status: () => Promise<ComputerStatus>, launch: LaunchGuide) {
    this.device = device
    this.status = status
    this.launch = launch
  }

  close(id: unknown): void {
    if (this.active && this.active.id === id) this.dismiss()
  }

  dismiss(): void {
    this.active?.finish('closed')
  }

  async open(input: unknown): Promise<ComputerGuideResult> {
    const parsed = computerGuideRequest.safeParse(input)
    if (!parsed.success) return 'failed'
    if (!this.device.available) return 'blocked'
    if (this.active) return 'busy'
    const { id, permission, locale } = parsed.data
    return new Promise(resolve => {
      let child: GuideProcess | undefined
      let ready = false
      let exited = false
      let timer: NodeJS.Timeout | undefined
      let poll: NodeJS.Timeout | undefined
      const finish = (result: ComputerGuideResult) => {
        if (this.active?.finish !== finish) return
        this.active = undefined
        unsubscribe()
        clearTimeout(timer)
        clearTimeout(poll)
        // EOF also closes the panel if Electron crashes. Never kill a process after exit.
        child?.stdin.end()
        if (child && !exited) {
          const fallback = setTimeout(() => child?.kill(), 800)
          fallback.unref?.()
          child.once('close', () => clearTimeout(fallback))
        }
        resolve(result)
      }
      this.active = { id, finish }
      const unsubscribe = this.device.onBlock(() => finish('blocked'))
      const check = async () => {
        const state = await this.status()
        if (this.active?.finish !== finish) return
        if (!state.available || state.platform !== 'darwin') return finish('failed')
        if (state.permissions[permission] === 'granted') return finish('granted')
        if (child) {
          schedule()
          return
        }
        child = this.launch(permission, locale)
        timer = setTimeout(() => finish('failed'), 8000)
        child.once('error', () => finish('failed'))
        child.once('close', code => {
          exited = true
          finish(ready && code === 0 ? 'closed' : 'failed')
        })
        child.stdin.once('error', () => finish('failed'))
        child.stdout.once('error', () => finish('failed'))
        let buffer = ''
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          if (this.active?.finish !== finish || ready) return
          buffer += chunk
          if (!'ready\n'.startsWith(buffer)) return finish('failed')
          if (buffer !== 'ready\n') return
          ready = true
          clearTimeout(timer)
          timer = setTimeout(() => finish('closed'), 300_000)
          schedule()
        })
      }
      const probe = () => { void check().catch(() => finish('failed')) }
      const schedule = () => { poll = setTimeout(probe, 2000) }
      probe()
    })
  }
}
