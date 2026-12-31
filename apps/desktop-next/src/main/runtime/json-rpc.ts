import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { object, string, type ObjectValue } from './protocol.ts'

/** Full-duplex provider transport. Method-bearing messages are never RPC responses. */
export class JsonRpcProcess {
  private child: ChildProcessWithoutNullStreams
  private counter = 0
  private pending = new Map<
    number,
    {
      resolve: (v: ObjectValue) => void
      reject: (e: Error) => void
    }
  >()
  private failure: Error | null = null
  private receive: (message: ObjectValue) => void
  private onExit: (error: Error) => void
  constructor(
    command: string,
    args: string[],
    receive: (message: ObjectValue) => void,
    onExit: (error: Error) => void,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.receive = receive
    this.onExit = onExit
    this.child = spawn(command, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    })
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      let message: ObjectValue
      try {
        message = object(JSON.parse(line))
      } catch {
        return
      }
      if (typeof message.method === 'string') {
        this.receive(message)
        return
      }
      const pending = this.pending.get(message.id as number)
      if (!pending) return
      if (message.error)
        pending.reject(
          new Error(
            string(object(message.error).message) || 'Provider request failed',
          ),
        )
      else pending.resolve(object(message.result))
    })
    this.child.stderr.on('data', (chunk) => process.stderr.write(chunk))
    const fail = (error: Error) => {
      if (this.failure) return
      this.failure = error
      for (const p of this.pending.values()) p.reject(error)
      this.onExit(error)
    }
    this.child.on('error', fail)
    this.child.on('exit', (code, signal) =>
      fail(new Error(`Provider exited (${code ?? signal})`)),
    )
  }
  send(value: unknown) {
    if (!this.failure && this.child.stdin.writable)
      this.child.stdin.write(`${JSON.stringify(value)}\n`)
  }
  async request(method: string, params: unknown = {}, signal = AbortSignal.timeout(60_000)): Promise<ObjectValue> {
    if (this.failure) throw this.failure
    signal.throwIfAborted()
    const id = ++this.counter
    const abort = () => this.pending.get(id)?.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await new Promise<ObjectValue>((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        this.send({ id, method, params })
      })
    } finally {
      this.pending.delete(id)
      signal.removeEventListener('abort', abort)
    }
  }
  close() {
    this.child.stdin.end()
    setTimeout(() => this.child.kill(), 1500).unref()
  }
}
