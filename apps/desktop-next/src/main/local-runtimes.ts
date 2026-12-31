import {
  localAgentIdSchema, localRuntimeVersions, requiresCli, type CliAgent, type AgentId, type RuntimeProgress, type RuntimeResult, type RuntimeSummary,
} from '../shared/local-agents.ts'

interface RuntimeTools {
  discover(id: CliAgent): Promise<Omit<RuntimeSummary, 'downloadBytes'> & { path: string | null }>
  downloadSize(id: CliAgent): number | null
  install(id: CliAgent, signal: AbortSignal, progress: (received: number, total: number) => void): Promise<string>
}

interface Snapshot {
  paths: Partial<Record<AgentId, string>>
  summary: Map<AgentId, RuntimeSummary>
}

// The main process owns executable paths. Only the display metadata goes to React.
export class LocalRuntimes {
  private readonly tools: RuntimeTools
  private scan?: Promise<Snapshot>
  private transfers = new Map<AgentId, AbortController>()

  constructor(tools: RuntimeTools) { this.tools = tools }

  snapshot(refresh = false): Promise<Snapshot> {
    if (!this.scan || refresh) this.scan = this.discover()
    return this.scan
  }

  private async discover(): Promise<Snapshot> {
    const summary = new Map<AgentId, RuntimeSummary>()
    const paths: Snapshot['paths'] = {}
    await Promise.all(localAgentIdSchema.options.map(async agent => {
      if (!requiresCli(agent)) {
        summary.set(agent, { source: 'builtin', version: localRuntimeVersions[agent], downloadBytes: null })
        return
      }
      const { path, version, source } = await this.tools.discover(agent)
      if (path && (source === 'system' || source === 'managed')) paths[agent] = path
      summary.set(agent, { source, version, downloadBytes: this.tools.downloadSize(agent) })
    }))
    return { paths, summary }
  }

  async install(agent: AgentId, report: (progress: RuntimeProgress) => void): Promise<RuntimeResult> {
    if (!requiresCli(agent) || !this.tools.downloadSize(agent)) return { ok: false, reason: 'unsupported' }
    if (this.transfers.has(agent)) return { ok: false, reason: 'busy' }
    const controller = new AbortController()
    this.transfers.set(agent, controller)
    try {
      if ((await this.snapshot()).paths[agent]) return { ok: true }
      controller.signal.throwIfAborted()
      let last = -1
      await this.tools.install(agent, controller.signal, (received, total) => {
        const percent = Math.floor(received * 100 / total)
        if (percent === last || controller.signal.aborted) return
        last = percent
        report({ agent, received, total })
      })
      return (await this.snapshot(true)).paths[agent] ? { ok: true } : { ok: false, reason: 'integrity' }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, reason: 'cancelled' }
      switch (error instanceof Error ? error.message : '') {
        case 'RUNTIME_STORAGE': return { ok: false, reason: 'storage' }
        case 'RUNTIME_INTEGRITY': return { ok: false, reason: 'integrity' }
        case 'RUNTIME_UNSUPPORTED': return { ok: false, reason: 'unsupported' }
        default: return { ok: false, reason: 'network' }
      }
    } finally {
      this.transfers.delete(agent)
    }
  }

  cancel(agent?: AgentId) {
    if (agent) this.transfers.get(agent)?.abort()
    else for (const controller of this.transfers.values()) controller.abort()
  }
}
