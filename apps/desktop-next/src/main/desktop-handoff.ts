import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  DESKTOP_HANDOFF_KEY_HEADER,
  DESKTOP_HANDOFF_PATH,
  desktopHandoffCommandSchema,
  desktopHandoffDeviceSchema,
  desktopHandoffRegisterSchema,
  desktopHandoffTaskKeySchema,
  type DesktopHandoffCommand,
} from '@linksense/shared'
import { z } from 'zod'
import type { AgentId } from '../shared/protocol'
import type { DesktopHandoffState } from '../shared/linksense'
import { linkSenseAccountScope, LinkSenseSessionExpiredError, type LinkSenseAuthClient } from './linksense-auth.ts'
import { CORE_HANDOFF_TASK_CHANGED, CoreError } from './core-client.ts'
import { parseFrame } from './linksense-cloud.ts'
import { type HandoffAuthorization, type HandoffAuthorizationStore } from './handoff-authorization-store.ts'
import { boundedHandoffText, handoffHistorySchema, handoffSnapshot } from './handoff-history.ts'

const requestTimeoutMs = 10_000
const streamTimeoutMs = 30_000
const syncIntervalMs = 800
const maximumFrameLength = 256_000
const envelope = z.object({ data: z.unknown() })
const chatReceipt = z.object({ user_message_id: z.string(), assistant_message_id: z.string() })
const EMPTY_STATE: DesktopHandoffState = { enabled: false, connected: false, deviceName: null }

type Core = { request(method: string, params?: unknown): Promise<unknown> }
type Auth = Pick<LinkSenseAuthClient, 'status' | 'authorizedRequest'>
type Store = Pick<HandoffAuthorizationStore, 'load' | 'save' | 'remove'>
type ReceiptOutcome = 'accepted' | 'rejected' | 'unconfirmed'

interface Options {
  auth: Auth
  store: Store
  getCore(): Core | null
  waitingForApproval(taskId: string): boolean
  onState(state: DesktopHandoffState): void
  onAccepted(taskId: string): void
}

interface Connection {
  controller: AbortController
  ready: boolean
  syncTimer: NodeJS.Timeout | null
  sending: boolean
  receipts: Map<string, ReceiptOutcome>
}

class HandoffHttpError extends Error {
  readonly status: number

  constructor(status: number) {
    super('Handoff request failed')
    this.status = status
  }
}

export class DesktopHandoff {
  private scope: string | null = null
  private grant: HandoffAuthorization | null = null
  private reauthorizationRequired = false
  private connection: Connection | null = null
  private pending: Promise<unknown> = Promise.resolve()
  private readonly dirty = new Set<string>()
  private readonly digests = new Map<string, string>()
  private readonly commands = new Set<string>()
  private readonly busy = new Set<string>()
  private availableAgents = new Set<AgentId>()

  private readonly options: Options

  constructor(options: Options) {
    this.options = options
  }

  // A device grant allows history sync. Sending also requires an enabled runtime
  // on this device, including after restart while CLI discovery is still pending.
  setAvailableAgents(agents: AgentId[]): void {
    this.availableAgents = new Set(agents)
  }

  state(taskId?: unknown): DesktopHandoffState {
    const device = this.grant?.device
    const tracked = typeof taskId === 'string' && desktopHandoffTaskKeySchema.safeParse(taskId).success &&
      Object.hasOwn(this.grant?.tasks ?? {}, taskId)
    return device ? {
      ...(tracked && { task: this.digests.has(taskId) ? 'shared' : 'waiting' }),
      enabled: true, connected: this.connection?.ready === true, deviceName: device.name,
    } : this.reauthorizationRequired ? { ...EMPTY_STATE, reauthorizationRequired: true } : EMPTY_STATE
  }

  async setAccount(scope: string | null): Promise<void> {
    if (scope === this.scope) {
      this.connect()
      return
    }
    this.disconnect()
    this.scope = scope
    this.grant = null
    this.reauthorizationRequired = false
    this.dirty.clear()
    this.digests.clear()
    this.publish()
    if (!scope) return
    await this.mutate(async () => {
      const grant = await this.options.store.load(scope)
      if (this.scope !== scope) return
      this.reauthorizationRequired = grant === 'reauthorize'
      this.grant = grant === 'reauthorize' ? null : grant
      this.publish()
      this.connect()
    })
  }

  async setEnabled(enabled: boolean, deviceName: string): Promise<DesktopHandoffState> {
    const scope = linkSenseAccountScope(this.options.auth.status())
    if (!scope || scope !== this.scope) throw new LinkSenseSessionExpiredError()
    return this.mutate(async () => {
      if (scope !== this.scope) throw new LinkSenseSessionExpiredError()
      if (enabled) {
        if (this.grant?.device) return this.state()
        const { origin } = this.options.auth.status()
        const url = new URL(origin ?? '')
        if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
          throw new Error('Handoff requires HTTPS')
        const grant = this.grant ?? { device: null, proof: randomBytes(32).toString('hex'), tasks: {}, deleted: [] }
        await this.options.store.save(scope, grant)
        if (scope !== this.scope) throw new LinkSenseSessionExpiredError()
        this.grant = grant
        const data = await this.api(scope, grant, '/devices', {
          method: 'POST',
          body: desktopHandoffRegisterSchema.parse({ name: deviceName }),
        })
        const registered = { ...grant, device: desktopHandoffDeviceSchema.parse(data) }
        await this.options.store.save(scope, registered)
        if (scope !== this.scope) throw new LinkSenseSessionExpiredError()
        this.grant = registered
        this.reauthorizationRequired = false
        this.connect()
      } else {
        const grant = this.grant
        if (!grant) return this.state()
        this.disconnect()
        try {
          if (grant.device) await this.api(scope, grant, this.devicePath(grant), { method: 'DELETE' })
          await this.options.store.remove(scope)
        } catch (error) {
          if (scope === this.scope) this.connect()
          throw error
        }
        if (scope === this.scope) {
          this.grant = null
          this.reauthorizationRequired = false
          this.dirty.clear()
          this.digests.clear()
        }
      }
      this.publish()
      return this.state()
    })
  }

  /** Anchor an eligible task to the account that authorized it before its first send. */
  async enroll(taskId: string, agent: AgentId): Promise<void> {
    const scope = this.scope
    const deviceId = this.grant?.device?.id
    if (!scope || !deviceId || !desktopHandoffTaskKeySchema.safeParse(taskId).success) return
    await this.mutate(async () => {
      const grant = this.grant
      if (this.scope !== scope || grant?.device?.id !== deviceId ||
          linkSenseAccountScope(this.options.auth.status()) !== scope) return
      // Core can reject the first send while the user can still change the draft agent.
      const previous = Object.hasOwn(grant.tasks, taskId) ? grant.tasks[taskId] : undefined
      if (previous && (previous.messages.length || previous.agent === agent)) return
      const task = { agent, title: previous?.title ?? '', messages: [] }
      const next = { ...grant, tasks: { ...grant.tasks, [taskId]: task } }
      await this.options.store.save(scope, next)
      if (this.scope === scope) {
        this.grant = next
        this.publish()
      }
    })
  }

  async recordMessages(scope: string | null, taskId: string, value: unknown): Promise<void> {
    if (scope === null || scope !== this.scope) return
    const parsed = z.object({
      user_message_id: desktopHandoffTaskKeySchema.optional(),
      assistant_message_id: desktopHandoffTaskKeySchema,
    }).safeParse(value)
    if (!parsed.success) return
    await this.updateTask(scope, taskId, task => ({
      ...task, messages: [...new Set([...task.messages, ...Object.values(parsed.data)])].slice(-120),
    }))
  }

  async renameTask(scope: string | null, taskId: string, title: string): Promise<void> {
    if (scope === null || scope !== this.scope) return
    await this.updateTask(scope, taskId, task => ({
      ...task, title: boundedHandoffText(title.trim(), 240),
    }))
  }

  private async updateTask(
    scope: string,
    taskId: string,
    update: (task: HandoffAuthorization['tasks'][string]) => HandoffAuthorization['tasks'][string],
  ): Promise<void> {
    await this.mutate(async () => {
      const grant = this.grant
      if (this.scope !== scope || !grant || !Object.hasOwn(grant.tasks, taskId)) return
      const next = { ...grant, tasks: { ...grant.tasks, [taskId]: update(grant.tasks[taskId]) } }
      await this.options.store.save(scope, next)
      if (scope === this.scope) {
        this.grant = next
        this.changed(taskId)
      }
    })
  }

  async removeTask(taskId: string): Promise<void> {
    const scope = this.scope
    if (!scope) return
    await this.mutate(async () => {
      const grant = this.grant
      if (this.scope !== scope || !grant || !Object.hasOwn(grant.tasks, taskId)) return
      const tasks = { ...grant.tasks }
      delete tasks[taskId]
      const next = { ...grant, tasks, deleted: [...grant.deleted, taskId] }
      await this.options.store.save(scope, next)
      if (scope === this.scope) {
        this.grant = next
        this.dirty.delete(taskId)
        this.digests.delete(taskId)
        this.schedule()
      }
    })
  }

  changed(taskId: string): void {
    if (!this.grant || !Object.hasOwn(this.grant.tasks, taskId)) return
    this.dirty.add(taskId)
    this.schedule()
  }

  coreChanged(): void {
    if (!this.options.getCore()) this.disconnect()
    else this.connect()
  }

  disconnect(): void {
    const connection = this.connection
    this.connection = null
    if (!connection) return
    connection.controller.abort()
    if (connection.syncTimer) clearTimeout(connection.syncTimer)
    this.publish()
  }

  private mutate<T>(run: () => Promise<T>): Promise<T> {
    const operation = this.pending.then(run)
    this.pending = operation.catch(() => undefined)
    return operation
  }

  private publish(): void {
    this.options.onState(this.state())
  }

  private connect(): void {
    const scope = this.scope
    const grant = this.grant
    if (this.connection || !scope || !grant?.device || !this.options.getCore()) return
    const connection: Connection = {
      controller: new AbortController(), ready: false, syncTimer: null, sending: false, receipts: new Map(),
    }
    this.connection = connection
    const cleanup = () => {
      if (this.connection === connection) this.disconnect()
    }
    void this.listen(scope, grant, connection).then(cleanup, cleanup)
  }

  private devicePath(grant: HandoffAuthorization): string {
    if (!grant.device) throw new Error('Handoff device is not registered')
    return '/devices/' + grant.device.id
  }

  private async api(
    scope: string,
    grant: HandoffAuthorization,
    pathname: string,
    options: { method: string; body?: unknown; signal?: AbortSignal },
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(requestTimeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    const response = await this.options.auth.authorizedRequest(DESKTOP_HANDOFF_PATH + pathname, {
      method: options.method,
      headers: {
        [DESKTOP_HANDOFF_KEY_HEADER]: grant.proof,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal,
    }, scope)
    if (!response.ok) {
      await response.body?.cancel()
      throw new HandoffHttpError(response.status)
    }
    if (response.status === 204) return undefined
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > 64_000) throw new Error('Handoff response too large')
    return envelope.parse(JSON.parse(text)).data
  }

  private async listen(scope: string, grant: HandoffAuthorization, connection: Connection): Promise<void> {
    const { signal } = connection.controller
    let reconnectDelay = 1_000
    while (!signal.aborted) {
      const stream = new AbortController()
      const streamSignal = AbortSignal.any([signal, stream.signal])
      let watchdog = setTimeout(() => stream.abort(), streamTimeoutMs)
      try {
        const response = await this.options.auth.authorizedRequest(
          DESKTOP_HANDOFF_PATH + this.devicePath(grant) + '/commands',
          {
            headers: { accept: 'text/event-stream', [DESKTOP_HANDOFF_KEY_HEADER]: grant.proof },
            signal: streamSignal,
          },
          scope,
        )
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          await response.body?.cancel()
          return
        }
        if (!response.ok || !response.body) throw new Error('Handoff stream unavailable')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffered = ''
        try {
          while (!streamSignal.aborted) {
            const chunk = await reader.read()
            if (chunk.done) break
            clearTimeout(watchdog)
            watchdog = setTimeout(() => stream.abort(), streamTimeoutMs)
            buffered += decoder.decode(chunk.value, { stream: true })
            const frames = buffered.split(/\r?\n\r?\n/u)
            buffered = frames.pop() ?? ''
            if (buffered.length > maximumFrameLength) throw new Error('Handoff event too large')
            for (const frame of frames) {
              if (frame.length > maximumFrameLength) throw new Error('Handoff event too large')
              const parsed = parseFrame(frame)
              if (parsed?.event === 'ready' && !connection.ready && !streamSignal.aborted) {
                connection.ready = true
                reconnectDelay = 1_000
                this.publish()
                for (const taskId of Object.keys(this.grant?.tasks ?? {})) this.dirty.add(taskId)
                this.schedule(0)
              } else if (parsed?.event === 'command' && parsed.data && connection.ready && !streamSignal.aborted) {
                const command = desktopHandoffCommandSchema.safeParse(JSON.parse(parsed.data))
                if (command.success) void this.handleCommand(scope, grant, connection, streamSignal, command.data)
              }
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined)
        }
      } catch (error) {
        if (error instanceof LinkSenseSessionExpiredError || signal.aborted) break
      } finally {
        clearTimeout(watchdog)
        stream.abort()
        if (this.connection === connection && connection.ready) {
          connection.ready = false
          this.publish()
        }
      }
      try {
        await delay(reconnectDelay, undefined, { signal, ref: false })
      } catch {
        break
      }
      reconnectDelay = Math.min(reconnectDelay * 2, 15_000)
    }
  }

  private schedule(ms = syncIntervalMs): void {
    const connection = this.connection
    const scope = this.scope
    if (!scope || !connection?.ready || connection.sending || connection.syncTimer) return
    if (!this.dirty.size && !this.grant?.deleted.length) return
    connection.syncTimer = setTimeout(() => {
      connection.syncTimer = null
      void this.flush(scope, connection)
    }, ms)
    connection.syncTimer.unref()
  }

  private async flush(scope: string, connection: Connection): Promise<void> {
    const grant = this.grant
    const core = this.options.getCore()
    if (!grant?.device || !core || !connection.ready || this.connection !== connection) return
    connection.sending = true
    const taskId = this.dirty.values().next().value
    if (taskId) this.dirty.delete(taskId)
    const { signal } = connection.controller
    const deleted = grant.deleted[0]
    let retryAfter = syncIntervalMs
    try {
      if (deleted) {
        await this.api(scope, grant, this.devicePath(grant) + '/tasks/' + deleted, { method: 'DELETE', signal })
        await this.mutate(async () => {
          if (scope !== this.scope || !this.grant) return
          const next = { ...this.grant, deleted: this.grant.deleted.filter(id => id !== deleted) }
          await this.options.store.save(scope, next)
          if (scope === this.scope) this.grant = next
        })
        if (taskId && !signal.aborted) this.dirty.add(taskId)
      } else if (taskId && Object.hasOwn(this.grant?.tasks ?? {}, taskId)) {
        const history = handoffHistorySchema.parse(await core.request('handoff.history', { task_id: taskId }))
        const current = this.grant
        if (!connection.ready || signal.aborted || !current || !Object.hasOwn(current.tasks, taskId)) return
        const task = current.tasks[taskId]
        if (task.messages.length === 0) return
        const allowed = new Set(task.messages)
        const messages = history.messages.filter(message => allowed.has(message.id))
        const last = history.messages.at(-1)
        const snapshot = handoffSnapshot({
          ...history,
          title: task.title,
          messages,
        }, !!last && allowed.has(last.id) && this.options.waitingForApproval(taskId))
        const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
        if (this.digests.get(taskId) !== digest) {
          await this.api(scope, grant, this.devicePath(grant) + '/tasks/' + taskId, {
            method: 'PUT', body: snapshot, signal,
          })
          if (!signal.aborted && Object.hasOwn(this.grant?.tasks ?? {}, taskId)) {
            const firstSnapshot = !this.digests.has(taskId)
            this.digests.set(taskId, digest)
            if (firstSnapshot) this.publish()
          }
        }
      }
    } catch (error) {
      if (!signal.aborted && taskId && error instanceof Error && error.name === 'CoreError' && error.message === 'unknown task_id') {
        await this.removeTask(taskId).catch(() => this.dirty.add(taskId))
      } else if (!signal.aborted && taskId && !(error instanceof LinkSenseSessionExpiredError)) {
        this.dirty.add(taskId)
      }
      retryAfter = 5_000
    } finally {
      connection.sending = false
      this.schedule(retryAfter)
    }
  }

  private async handleCommand(
    scope: string,
    grant: HandoffAuthorization,
    connection: Connection,
    signal: AbortSignal,
    command: DesktopHandoffCommand,
  ): Promise<void> {
    const { request_id: id, task_id: taskId, text } = command
    const previousOutcome = connection.receipts.get(id)
    if (previousOutcome) {
      await this.sendReceipt(scope, grant, signal, id, previousOutcome)
      return
    }
    if (this.commands.has(id)) return
    this.commands.add(id)
    let outcome: ReceiptOutcome = 'rejected'
    const core = this.options.getCore()
    const task = this.grant && Object.hasOwn(this.grant.tasks, taskId) ? this.grant.tasks[taskId] : null
    const stillCurrent = () =>
      !signal.aborted && this.connection === connection && this.options.getCore() === core &&
      linkSenseAccountScope(this.options.auth.status()) === scope &&
      !!task && this.availableAgents.has(task.agent) && Object.hasOwn(this.grant?.tasks ?? {}, taskId) &&
      this.grant?.tasks[taskId].agent === task.agent && !this.options.waitingForApproval(taskId)
    try {
      if (core && task && !this.busy.has(taskId) && stillCurrent()) {
        this.busy.add(taskId)
        try {
          const history = handoffHistorySchema.parse(await core.request('handoff.history', { task_id: taskId }))
          const last = history.messages.at(-1)
          const recordedAgent = history.messages.findLast(message => message.agent !== null)?.agent
          if (last && (!recordedAgent || recordedAgent === task.agent) &&
              task.messages.includes(last.id) && last.status !== 'streaming' && stillCurrent()) {
            outcome = 'unconfirmed'
            const result = chatReceipt.parse(await core.request('chat.send', {
              task_id: taskId, agent: task.agent, text,
              handoff: { request_id: id, last_message_id: last.id },
            }))
            outcome = 'accepted'
            this.options.onAccepted(taskId)
            await this.recordMessages(scope, taskId, result)
          }
        } finally {
          this.busy.delete(taskId)
        }
      }
    } catch (error) {
      if (error instanceof CoreError && error.code === CORE_HANDOFF_TASK_CHANGED) outcome = 'rejected'
      // A process exit after delivery to Core cannot prove the message was not applied.
    } finally {
      connection.receipts.set(id, outcome)
      if (connection.receipts.size > 128) {
        const oldest = connection.receipts.keys().next().value
        if (oldest) connection.receipts.delete(oldest)
      }
      await this.sendReceipt(scope, grant, signal, id, outcome)
      this.commands.delete(id)
    }
  }

  private async sendReceipt(
    scope: string,
    grant: HandoffAuthorization,
    signal: AbortSignal,
    id: string,
    outcome: ReceiptOutcome,
  ): Promise<void> {
    if (signal.aborted) return
    const path = this.devicePath(grant) + '/commands/' + id + '/receipt'
    const request = { method: 'POST', body: { outcome }, signal }
    try {
      await this.api(scope, grant, path, request)
    } catch (error) {
      if (!signal.aborted && !(error instanceof HandoffHttpError))
        await this.api(scope, grant, path, request).catch(() => undefined)
    }
  }
}
