import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { aiHarnessKindSchema } from '@linksense/shared'
import { HarnessDriver, openProviderTurn } from './harness-driver'
import { mcpConfigForSession } from '../local-mcp'
import {
  array,
  object,
  string,
  type RuntimeSink,
  type OpenParams,
} from './protocol'

const provider = aiHarnessKindSchema.parse(process.argv[2])
const sideChat = process.argv[3] === '--side-chat'
const bashPath = process.env.LINKSENSE_HARNESS_BASH_BIN
if (process.platform === 'win32') {
  for (const key of ['LINKSENSE_CODEX_BIN', 'LINKSENSE_CLAUDE_BIN'] as const) {
    if (process.env[key]) process.env[key] = process.env[key].replaceAll('\\', '/')
  }
}
if (provider === 'codex' && process.env.LINKSENSE_CODEX_BIN) process.env.CODEX_BIN = process.env.LINKSENSE_CODEX_BIN
const epoch = randomUUID()
// Never pass the host-wide registration secret into agent subprocesses/tools.
const browserHostOrigin = process.env.LINKSENSE_BROWSER_HOST
const browserHostSecret = process.env.LINKSENSE_BROWSER_SECRET
delete process.env.LINKSENSE_BROWSER_HOST
delete process.env.LINKSENSE_BROWSER_SECRET
delete process.env.LINKSENSE_COMPUTER_BIN
delete process.env.LINKSENSE_COMPUTER_HOME
const {
  LINKSENSE_SOURCE_HOME: home, LINKSENSE_SOURCE_CODEX: codex, LINKSENSE_SOURCE_CLAUDE: claude,
  LINKSENSE_DATA_DIR: dataDir,
} = process.env
delete process.env.LINKSENSE_SOURCE_HOME
delete process.env.LINKSENSE_SOURCE_CODEX
delete process.env.LINKSENSE_SOURCE_CLAUDE
if (!dataDir) throw new Error('HARNESS_DATA_DIR_REQUIRED')
const sources = home && codex && claude ? { home, codex, claude } : undefined
const linked = sources && !sideChat ? () => mcpConfigForSession({ home: sources.home, codex: sources.codex, dataDir }, provider) : undefined
const environment = Object.fromEntries(
  ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot', 'SYSTEMROOT', 'COMSPEC', 'TEMP', 'TMP', 'PATHEXT']
    .flatMap(key => {
      const value = process.env[key]
      return value === undefined ? [] : [[key, value]]
    }),
)
let sequence = 0
const pending = new Map<
  string,
  { resolve: (v: unknown) => void; cleanup: () => void }
>()
const send = (value: unknown) => {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}
const sink: RuntimeSink = {
  part: (key, part) => send({ method: 'runtime.part', params: { key, part } }),
  event: (type, data, sourceSessionId) =>
    send({
      method: 'runtime.event',
      params: {
        schemaVersion: 1,
        type,
        data,
        provider,
        epoch,
        sequence: ++sequence,
        sourceSessionId,
      },
    }),
  config: (options) => send({ method: 'runtime.config', params: { options } }),
  request: (method, params, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve({ action: 'cancel', option_id: null })
        return
      }
      const id = randomUUID()
      const abort = () => {
        pending.delete(id)
        signal?.removeEventListener('abort', abort)
        send({ method: 'runtime.request.cancelled', params: { id } })
        resolve({ action: 'cancel', option_id: null })
      }
      pending.set(id, {
        resolve,
        cleanup: () => signal?.removeEventListener('abort', abort),
      })
      signal?.addEventListener('abort', abort, { once: true })
      send({ id, method, params })
    }),
}
const driver = new HarnessDriver(provider, sink, {
  dataDir, environment, sideChat, bashPath, sources, openProviderTurn,
  bootstrapDir: process.env.LINKSENSE_DSH_BOOTSTRAP_DIR,
  mcp: { linked, sideChatUrl: sideChat ? process.env.LINKSENSE_SIDE_CHAT_MCP_URL : undefined },
})
delete process.env.LINKSENSE_SIDE_CHAT_MCP_URL
let configuration = Promise.resolve()
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  let m: Record<string, unknown>
  try {
    m = object(JSON.parse(line))
  } catch {
    return
  }
  if (!m.method) {
    const p = pending.get(string(m.id))
    if (p) {
      pending.delete(string(m.id))
      p.cleanup()
      p.resolve(m.result ?? { action: 'cancel', option_id: null })
    }
    return
  }
  const run = async () => {
    const p = object(m.params)
    switch (m.method) {
      case 'session.open': {
        const host = browserHostOrigin
        if (!sideChat && host && p.taskId) {
          const response = await fetch(`${host}/session`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${browserHostSecret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId: p.taskId }),
            signal: AbortSignal.timeout(10_000),
          })
          if (!response.ok) throw new Error('Cannot connect the task browser host')
          const { url, computerUrl } = object(await response.json())
          if (typeof url !== 'string' || !url.startsWith(`${host}/mcp/`)) throw new Error('BROWSER_SESSION_INVALID')
          p.browserMcpUrl = url
          p.computerMcpUrl = typeof computerUrl === 'string' && computerUrl.startsWith(`${host}/computer/`)
            ? computerUrl
            : undefined
        }
        return driver.open(p as unknown as OpenParams)
      }
      case 'session.commit': {
        const update = configuration.then(() => driver.commit(string(p.checkpointId)))
        configuration = update.catch(() => undefined)
        await update
        return {}
      }
      case 'session.configure': {
        // Keep settings in RPC order while the current prompt can keep streaming.
        const update = configuration.then(() => driver.configure(string(p.id), p.value))
        configuration = update.catch(() => undefined)
        await update
        return {}
      }
      case 'turn.start':
        await configuration
        return driver.prompt(array(p.input))
      case 'turn.command':
        await configuration
        if (!driver.command) throw new Error('COMMAND_UNAVAILABLE')
        return driver.command(string(p.command), string(p.arguments))
      case 'turn.steer':
        await configuration
        await driver.steer(string(p.text))
        return { accepted: true }
      case 'turn.cancel':
        await driver.cancel()
        return {}
      default:
        throw new Error(`Unknown runtime method: ${String(m.method)}`)
    }
  }
  void run()
    .then((result) => {
      if (m.id !== undefined) send({ id: m.id, result })
    })
    .catch((error) => {
      if (m.id !== undefined)
        send({
          id: m.id,
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        })
      else sink.event('runtime.error', { message: String(error) })
    })
})
let closing = false
function close() {
  if (closing) return
  closing = true
  driver.close()
  for (const p of pending.values()) {
    p.cleanup()
    p.resolve({ action: 'cancel', option_id: null })
  }
  pending.clear()
  setTimeout(() => process.exit(0), 2000).unref()
}
lines.on('close', close)
process.on('SIGTERM', close)
process.on('SIGINT', close)
