import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { approvalDeliverySchema, type ApprovalDelivery, type LocalApprovalKind } from '../shared/local-approval.ts'

type JsonRpcId = number | string

interface JsonRpcMessage {
  jsonrpc?: '2.0'
  id?: JsonRpcId | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

interface Pending {
  taskId?: string
  previousMessageId?: string
  resolve: (value: unknown) => void
  reject: (err: unknown) => void
}

export const CORE_HANDOFF_TASK_CHANGED = -32009

export class CoreError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'CoreError'
    this.code = code
    this.data = data
  }
}

/**
 * NDJSON JSON-RPC 2.0 client over a child process's stdin/stdout.
 *
 * Events:
 *   'notification' (method, params)        — core → app notification
 *   'request'      (id, method, params)    — core → app request; answer with respond()
 *   'exit'         (code, signal)          — core process ended
 */
export class CoreClient extends EventEmitter {
  private child: ChildProcess
  private nextId = 1
  private pending = new Map<JsonRpcId, Pending>()
  private exited = false
  private closing = false

  constructor(binary: string, args: string[], environment?: NodeJS.ProcessEnv) {
    super()
    // Worker processes receive explicit provider credentials through their private RPC only.
    const env: NodeJS.ProcessEnv = args.includes('--managed-clis') ? {} : { ...process.env }
    for (const key of ['PATH', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ', 'TMPDIR', 'TMP', 'TEMP',
      'SystemRoot', 'WINDIR', 'PATHEXT', 'ComSpec', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)',
      'USERNAME', 'USER', 'LOGNAME', 'SSH_AUTH_SOCK', 'GIT_CONFIG_GLOBAL', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
      'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    Object.assign(env, environment)
    this.child = spawn(binary, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    // A simultaneous exit can close the pipe before stdin.end() is flushed.
    this.child.stdin?.on('error', () => this.kill())

    this.child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(`[core] ${chunk.toString()}`)
    })

    const lines = createInterface({ input: this.child.stdout! })
    lines.on('line', (line) => this.onLine(line))

    this.child.on('error', (err) => {
      process.stderr.write(`[core] spawn error: ${err.message}\n`)
    })
    this.child.on('close', (code, signal) => {
      this.exited = true
      const err = new Error(`core exited (code ${code}, signal ${signal})`)
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
      this.emit('exit', code, signal)
    })
  }

  request(method: string, params: unknown = {}, signal?: AbortSignal): Promise<unknown> {
    if (this.exited || this.closing) return Promise.reject(new Error('core is not running'))
    const stdin = this.child.stdin
    if (!stdin?.writable) return Promise.reject(new Error('core input is not writable'))
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const abort = () => pending.reject(signal?.reason)
      const cleanup = () => {
        this.pending.delete(id)
        signal?.removeEventListener('abort', abort)
      }
      const pending: Pending = {
        resolve: value => { cleanup(); resolve(value) },
        reject: error => { cleanup(); reject(error) },
      }
      if ((method === 'chat.send' || method === 'chat.edit' || method === 'chat.retry') &&
          params && typeof params === 'object' && 'task_id' in params && typeof params.task_id === 'string') {
        pending.taskId = params.task_id
        if ('handoff' in params && params.handoff && typeof params.handoff === 'object' &&
            'last_message_id' in params.handoff && typeof params.handoff.last_message_id === 'string') {
          pending.previousMessageId = params.handoff.last_message_id
        }
      }
      this.pending.set(id, pending)
      signal?.addEventListener('abort', abort, { once: true })
      try {
        stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', error => {
          if (error) pending.reject(error)
        })
      } catch (error) {
        pending.reject(error)
      }
    })
  }

  async respondApproval(kind: LocalApprovalKind, requestId: string, result: unknown): Promise<ApprovalDelivery> {
    try {
      const receipt = await this.request('approval.respond', { kind, request_id: requestId, result }, AbortSignal.timeout(5_000))
      return approvalDeliverySchema.parse(receipt)
    } catch {
      return { ok: false, reason: 'unavailable' }
    }
  }

  respond(id: JsonRpcId, result: unknown): void {
    this.write({ jsonrpc: '2.0', id, result })
  }

  respondError(id: JsonRpcId, code: number, message: string): void {
    this.write({ jsonrpc: '2.0', id, error: { code, message } })
  }

  kill(): void {
    if (!this.exited) this.child.kill()
  }

  get startingTurn(): boolean {
    return [...this.pending.values()].some(request => request.taskId !== undefined)
  }

  /** Core owns the adapters and shuts them down on EOF. Bound a stalled child. */
  close(): Promise<void> {
    if (this.exited) return Promise.resolve()
    this.closing = true
    return new Promise(resolve => {
      const timer = setTimeout(() => this.kill(), 1_000)
      this.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      this.child.stdin?.end()
    })
  }

  private write(msg: JsonRpcMessage): void {
    if (this.exited || !this.child.stdin?.writable) return
    this.child.stdin.write(JSON.stringify(msg) + '\n')
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let msg: JsonRpcMessage
    try {
      msg = JSON.parse(line) as JsonRpcMessage
    } catch {
      process.stderr.write(`[core] non-JSON stdout line: ${line}\n`)
      return
    }
    if (typeof msg !== 'object' || msg === null) return

    if (msg.method !== undefined) {
      if (msg.id === undefined || msg.id === null) {
        // Completion may race the reply for a very short turn.
        if (msg.method === 'chat.done' && msg.params && typeof msg.params === 'object' && 'task_id' in msg.params) {
          for (const pending of this.pending.values()) {
            if (pending.taskId === msg.params.task_id) delete pending.taskId
          }
        }
        this.emit('notification', msg.method, msg.params)
      } else {
        this.emit('request', msg.id, msg.method, msg.params)
      }
      return
    }

    if (msg.id === undefined || msg.id === null) return
    const p = this.pending.get(msg.id)
    if (!p) return
    if (msg.error) {
      p.reject(new CoreError(msg.error.code, msg.error.message, msg.error.data))
      return
    }
    p.resolve(msg.result)
    if (p.taskId && msg.result && typeof msg.result === 'object' && 'assistant_message_id' in msg.result &&
        typeof msg.result.assistant_message_id === 'string' && msg.result.assistant_message_id !== p.previousMessageId) {
      this.emit('turn-accepted', p.taskId)
    }
  }
}
