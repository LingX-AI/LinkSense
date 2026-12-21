import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { WindowsSandbox } from './windows-sandbox.ts'

const nodeRequire = createRequire(import.meta.url)

type RequestId = number

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface JsonRpcMessage {
  id?: RequestId
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

/**
 * Inventory-only client for public Codex host APIs. It never owns a conversation;
 * the per-session native worker (or optional ACP adapter) owns that connection.
 */
export class CodexHostClient {
  readonly windowsSandbox = new WindowsSandbox((method, params) => this.request(method, params), () => this.kill())
  private child: ChildProcessWithoutNullStreams | null = null
  private generation = 0
  private nextId = 1
  private pending = new Map<RequestId, PendingRequest>()
  private ready: Promise<void> | null = null
  private env: NodeJS.ProcessEnv = process.env

  setEnvironment(env: NodeJS.ProcessEnv): void {
    if (this.child) this.kill()
    this.env = env
  }

  get available(): boolean {
    return Boolean(this.env.LINKSENSE_CODEX_BIN) || this.env.LINKSENSE_MANAGED_CLIS !== '1'
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready
    if (!this.available) return Promise.reject(new Error('RUNTIME_UNAVAILABLE'))
    const nativeBinary = this.env.LINKSENSE_CODEX_BIN
    const generation = ++this.generation
    this.ready = new Promise<void>((resolve, reject) => {
      const codexBin = nativeBinary
        ? nativeBinary
        : nodeRequire.resolve('@openai/codex/bin/codex.js')
      const child = nativeBinary
        ? spawn(nativeBinary, ['app-server'], {
            windowsHide: true,
            env: this.env,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        : spawn(process.execPath, [codexBin, 'app-server'], {
            windowsHide: true,
            env: { ...this.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
          })
      this.child = child
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (generation === this.generation) this.receive(line)
      })
      child.stderr.on('data', (chunk) => {
        if (process.env.NODE_ENV !== 'production') {
          console.error(`[codex app-server] ${String(chunk).trimEnd()}`)
        }
      })
      child.once('error', (error) => {
        if (generation !== this.generation) return
        this.failAll(error)
        reject(error)
      })
      child.once('exit', (code, signal) => {
        if (generation !== this.generation) return
        const error = new Error(`Codex App Server exited (code ${code ?? '-'}, signal ${signal ?? '-'})`)
        this.failAll(error)
        this.child = null
        this.ready = null
      })
      this.send('initialize', {
        clientInfo: { name: 'linksense', title: 'LinkSense', version: '0.1.0' },
        capabilities: { requestAttestation: false },
      })
        .then(() => {
          child.stdin.write('{"method":"initialized"}\n')
          resolve()
        })
        .catch((error) => {
          reject(error)
          child.kill()
        })
    })
    return this.ready
  }

  async request<T>(method: string, params: unknown = {}): Promise<T> {
    await this.start()
    return (await this.send(method, params)) as T
  }

  private send(method: string, params: unknown): Promise<unknown> {
    const child = this.child
    if (!child?.stdin.writable) return Promise.reject(new Error('Codex App Server is not running'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex App Server timed out while calling ${method}`))
      }, 30_000)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  private receive(line: string): void {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(line) as JsonRpcMessage
    } catch {
      return
    }
    if (message.id == null) {
      if (message.method === 'windowsSandbox/setupCompleted') this.windowsSandbox.completed(message.params)
      return
    }
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) {
      pending.reject(new Error(message.error.message ?? `Codex App Server error ${message.error.code ?? ''}`))
    } else {
      pending.resolve(message.result)
    }
  }

  private failAll(error: Error): void {
    this.windowsSandbox.disconnect()
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  kill(): void {
    this.generation += 1
    this.failAll(new Error('Codex App Server stopped'))
    this.child?.kill()
    this.child = null
    this.ready = null
  }
}
