import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  aiHarnessCapabilities,
  genericReasoningEffortValues,
  isSensitiveFileChangePath,
  type AiHarnessKind,
} from '@linksense/shared'
import type {
  HarnessPrompt, HarnessToolApproval, HarnessTurn, HarnessTurnEvent, SessionInput,
} from '@linksense/ai-adapter'
import { z } from 'zod'
import { harnessCheckpointDirectory } from '../harness-checkpoints.ts'
import { agentSkillFolders, enabledLinkedSkillFolders } from '../local-skills.ts'
import { DesktopCredentialStore, isMissingFile, writePrivateFile } from '../local-credentials.ts'
import { sharedModelConfigSchema, type SharedModelConfig } from '../model-providers.ts'
import { runtimeModelFailureSchema, type ModelProviderModel } from '../../shared/model-providers.ts'
import { outputTokenCountSchema, turnOutputEvent, turnUsageEvent } from '../../shared/output-sample.ts'
import { contextBreakdownSchema, contextUsageEvent } from '../../shared/context-usage.ts'
import { toolOutputText } from '../../shared/tool-output.ts'
import { localToolKind, turnSteeringEvent, turnPermissionModeEvent, type LocalPermissionMode, type Part, type PermissionDetails } from '../../shared/protocol.ts'
import { devServerToolData, type DevServerPartData } from '../../shared/dev-server.ts'
import { describeFailureCause, failureWithDetail } from '../../shared/failure-message.ts'
import type { DetachedDevServer } from '@linksense/ai-adapter'
import { openSessionMcp, sessionMcpSources, type SessionMcpOptions } from './harness-mcp.ts'
import { expandSkillPrompt } from '../skill-prompt.ts'
import { array, object, selectOption, string, type NativeDriver, type ObjectValue, type OpenParams, type RuntimeSink } from './protocol.ts'

const persistedSession = z.strictObject({
  sessionId: z.uuid(),
  provider: z.string(),
  resume: z.json(),
  native: z.string(),
})
type Agent = AiHarnessKind
type EffortLevel = NonNullable<SessionInput['reasoningEffort']>
type ActiveTurn = Pick<HarnessTurn, 'stream' | 'steer' | 'close'> & {
  exportCheckpoint(): PromiseLike<unknown>
}
const steering = (agent: Agent) => aiHarnessCapabilities(agent).steer === 'native'

function sensitiveEditMetadata(value: unknown) {
  const input = object(value)
  for (const key of ['file_path', 'filePath', 'path']) {
    const path = string(input[key])
    if (isSensitiveFileChangePath(path)) return { [key]: path }
  }
  // Codex apply_patch supplies a list of changes, including the destination of a rename.
  const changes = array(input.changes).flatMap(change => {
    if (typeof change.path !== 'string') return []
    const { type, move_path } = object(change.kind)
    const kind = {
      ...(type === 'add' || type === 'update' || type === 'delete' ? { type } : {}),
      ...(typeof move_path === 'string' ? { move_path } : {}),
    }
    return [{ path: change.path, kind }]
  })
  if (changes.some(({ path, kind }) =>
    isSensitiveFileChangePath(path) || isSensitiveFileChangePath(kind.move_path ?? ''))) return { changes }
  return undefined
}

function permissionModeFor(agent: Agent, value: unknown): LocalPermissionMode | undefined {
  if (value === 'read-only' || value === 'auto') return value
  if (value === 'full-access') return value
  if (agent === 'codex' && (value === 'agent' || value === 'provider-default')) return 'auto'
  if (agent === 'claude') {
    if (value === 'bypassPermissions' || value === 'bypass-permissions') return 'full-access'
    if (value === 'plan') return 'read-only'
    if (value === 'default' || value === 'manual') return 'auto'
  }
}

const effortOrder = ['none', 'minimal', ...genericReasoningEffortValues, 'ultra'] as const

/** Keep the model's declared effort levels (including `none`), intersected with what the harness dispatches. */
export function modelEfforts(agent: Agent, model: ModelProviderModel | undefined) {
  const allowed = (value: string): value is EffortLevel => value === 'none'
    || ((genericReasoningEffortValues as readonly string[]).includes(value) || value === 'minimal') &&
      value !== 'ultra' && !(agent === 'claude' && value === 'minimal')
  const levels: readonly string[] = model?.reasoning?.levels ?? genericReasoningEffortValues
  const declared = levels.filter(allowed)
  const supported: EffortLevel[] = effortOrder.filter(value => allowed(value) && declared.includes(value))
  if (!supported.length) return null
  const defaultLevel = model?.reasoning?.defaultLevel
  return {
    supported_reasoning_efforts: supported,
    default_reasoning_effort: defaultLevel && allowed(defaultLevel) && supported.includes(defaultLevel)
      ? defaultLevel
      : model?.reasoning ? supported[supported.length - 1] : 'medium',
  }
}

function userPrompt(blocks: ObjectValue[], allowImages: boolean) {
  const text: string[] = []
  const attachments: string[] = []
  const images = blocks.flatMap(block => {
    if (block.type === 'text') text.push(string(block.text))
    if (block.type === 'resource_link') {
      const uri = string(block.uri)
      if (!uri.startsWith('file://')) throw new Error('HARNESS_ATTACHMENT_INVALID')
      attachments.push(fileURLToPath(uri))
      text.push(`Attached file: ${uri}`)
    }
    if (block.type !== 'image') return []
    if (!allowImages) throw new Error('HARNESS_IMAGE_INPUT_UNAVAILABLE')
    const mediaType = string(block.mimeType)
    const image = string(block.data)
    if (!/^image\/[a-z0-9.+-]+$/i.test(mediaType) || !image) throw new Error('HARNESS_ATTACHMENT_INVALID')
    return [{ type: 'image' as const, image, mediaType }]
  })
  const content = text.join('\n').trim()
  if (!content && !images.length) throw new Error('HARNESS_EMPTY_PROMPT')
  if (!images.length) return { prompt: content, attachments }
  const prompt: HarnessPrompt = [{
    role: 'user', content: [...(content ? [{ type: 'text' as const, text: content }] : []), ...images],
  }]
  return { prompt, attachments }
}

export async function openDesktopHarness(agent: Agent, options: SessionInput, args: {
  sideChat: boolean
  bootstrapDir?: string
  approve: NonNullable<SessionInput['host']>['approve']
  servers: Awaited<ReturnType<typeof sessionMcpSources>>
}): Promise<ActiveTurn> {
  switch (agent) {
    case 'codex': {
      const { openCodexSession } = await import('@linksense/ai-adapter/codex-session')
      return (await openCodexSession({
        ...options, inheritProcessEnvironment: false,
        ...(args.sideChat && { disableBuiltinTools: true }),
      })).session
    }
    case 'claude':
      return (await (await import('@linksense/ai-adapter/claude-session')).openClaudeSession(options)).session
    case 'pi':
      return (await (await import('@linksense/ai-adapter/pi-session')).openPiSession(options)).session
    case 'ai-sdk':
      return (await (await import('@linksense/ai-adapter/ai-sdk-session')).openAiSdkSession(options)).session
    case 'dsh': {
      if (!args.bootstrapDir || !options.runtimeHome) throw new Error('HARNESS_DSH_RUNTIME_MISSING')
      const { openDshTurn } = await import('@linksense/ai-adapter/dsh-session')
      const { host: _host, readableAttachmentPaths, ...input } = options
      const adapted = await openDshTurn({
        ...input, runtimeHome: options.runtimeHome, bootstrapDir: args.bootstrapDir,
        readableAttachmentPaths: readableAttachmentPaths?.slice(),
        toolEnvironment: { PATH: [
          ...(options.host?.bashPath ? [dirname(options.host.bashPath)] : []),
          options.host?.environment.PATH ?? '/usr/bin:/bin',
        ].join(delimiter) },
        approveTool: args.approve,
        mcpServers: Object.fromEntries(args.servers.flatMap<[string,
          { url: string; headers: Record<string, string> }
          | { command: string; args: string[]; env: Record<string, string> }
        ]>(([name, server]) => {
          // ACP stdio accepts an absolute executable and the task workspace only.
          // Skip imports with filters rather than exposing extra tools.
          if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || server.enabledTools || server.disabledTools) return []
          if ('url' in server) return [[name, { url: server.url, headers: server.headers ?? {} }]]
          return !server.cwd && isAbsolute(server.command)
            ? [[name, { command: server.command, args: server.args, env: server.env }]] : []
        })),
      })
      return adapted.session
    }
  }
}

type DriverOptions = {
  dataDir: string
  sources?: { home: string; codex: string; claude: string }
  bootstrapDir?: string
  bashPath?: string
  mcp: SessionMcpOptions
  environment: Readonly<Record<string, string>>
  sideChat?: boolean
}

export class HarnessDriver implements NativeDriver {
  private controller = new AbortController()
  private running?: AbortController
  private turn?: ActiveTurn
  private params?: OpenParams
  private sessionId = ''
  private values: ObjectValue = {}
  private catalog: Pick<SharedModelConfig, 'models' | 'providerId'> | undefined
  private persisted?: { id: string; data: z.infer<typeof persistedSession> }
  private staged?: typeof this.persisted
  private receiptDirectory?: string
  private readonly credentials: DesktopCredentialStore
  private readonly agent: Agent
  private readonly sink: RuntimeSink
  private readonly options: DriverOptions
  private readonly openTurn: typeof openDesktopHarness
  private readonly devServers = new Map<string, DevServerPartData>()
  private readonly devServerStops = new Map<string, () => Promise<void>>()
  private readonly devServerAliases = new Map<string, string>()
  private readonly devServerStopping = new Set<string>()
  private readonly devServerPendingOutput = new Map<string, string>()
  private activeMode?: LocalPermissionMode
  // Approvals waived by Full access that may be waiting on the user, so Full access can release them mid-turn.
  private readonly pendingFullAccessApprovals = new Set<() => void>()

  constructor(agent: Agent, sink: RuntimeSink, options: DriverOptions, openTurn = openDesktopHarness) {
    this.agent = agent
    this.sink = sink
    this.options = options
    this.openTurn = openTurn
    this.credentials = new DesktopCredentialStore(options.dataDir)
  }

  async open(params: OpenParams) {
    if (this.params) throw new Error('HARNESS_SESSION_ALREADY_OPEN')
    if (process.platform === 'win32' && !this.options.bashPath) {
      throw new Error('HARNESS_WINDOWS_BASH_REQUIRED')
    }
    if (!isAbsolute(params.cwd) || (!this.options.sideChat && !params.taskId)) throw new Error('HARNESS_WORKSPACE_REQUIRED')
    this.params = { ...params, cwd: await realpath(params.cwd) }
    const provider = await this.resolveProvider(this.controller.signal)
    const mode = this.options.sideChat ? 'read-only' : permissionModeFor(this.agent, params.config?.mode) ?? 'auto'
    this.values = { ...params.config, mode }
    this.applyProvider(provider)
    if (params.taskId && !this.options.sideChat) {
      this.receiptDirectory = join(harnessCheckpointDirectory(this.options.dataDir, params.taskId), this.agent)
      await mkdir(this.receiptDirectory, { recursive: true, mode: 0o700 })
    }
    if (params.sessionId && z.uuid().safeParse(params.sessionId).success && this.receiptDirectory) {
      const id = params.sessionId
      try {
        const file = await readFile(this.checkpointPath(id), 'utf8')
        const saved = persistedSession.parse(JSON.parse(await this.credentials.open(file, this.checkpointContext(id))))
        if (saved.provider === provider.providerId) this.persisted = { id, data: saved }
      } catch (error) {
        if (!isMissingFile(error)) this.sink.event('runtime.history_unavailable', {})
      }
    }
    this.sessionId = this.persisted?.data.sessionId ?? randomUUID()
    if (!this.options.sideChat) {
      if (this.agent === 'dsh') this.emitSkills([])
      else {
        const advertised = await this.openSkills(this.params.cwd, this.controller.signal)
        this.emitSkills(advertised)
      }
    }
    this.sink.event('session.capabilities', {
      transport: this.agent === 'dsh' ? 'linksense-dsh' : 'vercel-harness-v2',
      steering: mode !== 'read-only' && steering(this.agent),
    }, this.sessionId)
    return { sessionId: this.persisted?.id ?? this.sessionId }
  }

  async configure(id: string, value: unknown) {
    if (id === 'model') {
      if (!this.catalog?.models.some(model => model.id === value)) throw new Error('MODEL_PROVIDER_MODEL_MISSING')
    } else if (id === 'thought_level') {
      if (!this.efforts()?.supported_reasoning_efforts.some(effort => effort === value)) throw new Error('HARNESS_REASONING_UNAVAILABLE')
    } else if (id === 'mode') {
      const mode = permissionModeFor(this.agent, value)
      if (!mode || this.options.sideChat) throw new Error('HARNESS_CONFIG_UNAVAILABLE')
      this.values.mode = mode
      // Moving into or out of read only requires a new tool set.
      if (this.activeMode && this.activeMode !== 'read-only' && mode !== 'read-only' && mode !== this.activeMode) {
        this.setActiveMode(mode)
        if (mode === 'full-access') for (const allow of [...this.pendingFullAccessApprovals]) allow()
      }
      this.emitConfig()
      return
    } else throw new Error('HARNESS_CONFIG_UNAVAILABLE')
    this.values[id] = value
    this.emitConfig()
  }

  async prompt(input: ObjectValue[]) {
    const params = this.params
    if (!params || !this.catalog) throw new Error('HARNESS_SESSION_REQUIRED')
    if (this.running) throw new Error('HARNESS_TURN_RUNNING')
    if (this.staged) throw new Error('HARNESS_CHECKPOINT_AWAITING_COMMIT')
    const running = new AbortController()
    this.running = running
    const signal = AbortSignal.any([running.signal, this.controller.signal])
    const mode = permissionModeFor(this.agent, this.values.mode) ?? 'auto'
    const readOnly = mode === 'read-only'
    let runtimeHome: string | undefined
    let mcp: Awaited<ReturnType<typeof openSessionMcp>> | undefined
    let providerSecret: string | undefined
    try {
      this.setActiveMode(mode)
      // A signed-out or revoked route must be checked again by Electron before every turn.
      const provider = await this.resolveProvider(signal)
      providerSecret = provider.apiKey
      if (this.catalog.providerId !== provider.providerId) throw new Error('MODEL_PROVIDER_SELECTION_REQUIRED')
      this.applyProvider(provider)
      const model = provider.models.find(item => item.id === provider.defaultModel)
      const imageInput = this.agent !== 'dsh' && model?.supportsImageInput !== false
      const rawPrompt = userPrompt(input, imageInput)
      const scratch = join(this.options.dataDir, 'harness-v2', 'active')
      await mkdir(scratch, { recursive: true, mode: 0o700 })
      runtimeHome = await mkdtemp(join(scratch, this.agent + '-'))
      const nativeHistoryPath = join(runtimeHome, 'history')
      if (this.persisted) await writePrivateFile(nativeHistoryPath, this.persisted.data.native)

      const approve = (tool: HarnessToolApproval, approvalSignal: AbortSignal) => {
        const input = z.json().safeParse(tool.input ?? {})
        if (!input.success || JSON.stringify(input.data).includes(provider.apiKey)) return Promise.resolve(false)
        return this.approve(tool, params.cwd, approvalSignal)
      }
      const servers = await sessionMcpSources({ ...this.options.mcp, params, restrict: readOnly })
      const environment = { ...this.options.environment, HOME: runtimeHome }
      let skills: NonNullable<SessionInput['host']>['skills']
      if (this.agent !== 'dsh') {
        mcp = await openSessionMcp({ sources: servers, params, sessionId: this.sessionId, signal, approve })
        if (!this.options.sideChat) {
          skills = await this.openSkills(params.cwd, signal, runtimeHome)
          this.emitSkills(skills)
        }
      }
      const prompt = this.expandPrompt(rawPrompt, skills ?? [])
      const attachments = rawPrompt.attachments
      const turn = await this.openTurn(this.agent, {
        sessionId: this.sessionId, workspace: params.cwd, runtimeHome, nativeHistoryPath,
        gatewayBaseUrl: provider.baseUrl, gatewayToken: provider.apiKey,
        model: provider.defaultModel, contextWindow: model?.contextWindow,
        reasoningEffort: this.effort(), signal, readableAttachmentPaths: attachments,
        collaborationMode: readOnly ? 'plan' : 'default',
        ...(this.persisted && { resumeFrom: this.persisted.data.resume }),
        host: {
          tools: mcp?.tools ?? {}, skills, approve, imageInput, bashPath: this.options.bashPath,
          // Writable turns evaluate the current permission on each approval.
          policy: this.options.sideChat ? { status: 'denied' } : readOnly ? undefined : { status: 'user-approval' },
          environment,
          devServer: this.options.sideChat ? undefined : {
            started: server => this.onDevServerStarted(server),
            output: (id, chunk) => this.onDevServerOutput(id, chunk),
            exited: (id, exitCode) => this.onDevServerExited(id, exitCode),
          },
        },
      }, { sideChat: this.options.sideChat === true, bootstrapDir: this.options.bootstrapDir, approve, servers })
      this.turn = turn
      const parts = new Map<string, Part>()
      const sensitiveEditIds = new Set<string>()
      let finishReason: string | undefined
      let outputTokens = 0
      let inputTokens = 0
      let cachedInputTokens = 0
      let cacheWriteTokens = 0
      let hasInputTokens = false
      let hasOutputTokens = false
      let hasCachedInputTokens = false
      let hasCacheWriteTokens = false
      await turn.stream({ prompt, emit: event => {
        if (event.type === 'stream-start') {
          // A mode change applies to the next prompt. Only the open turn can grant steering.
          if (turn.steer && steering(this.agent)) this.sink.event(turnSteeringEvent, true)
        } else if (event.type === 'finish') finishReason = event.finishReason
        else if (event.type === 'context-usage') {
          // DSH measures its live context with a provider baseline and heuristic deltas.
          this.sink.event(contextUsageEvent, {
            usedTokens: event.usedTokens, modelContextWindow: event.modelContextWindow,
            model: provider.defaultModel, measurementMethod: 'estimated',
          })
        } else if (event.type === 'usage') {
          const output = outputTokenCountSchema.safeParse(event.outputTokens)
          const input = outputTokenCountSchema.safeParse(event.inputTokens)
          const cached = outputTokenCountSchema.safeParse(event.cachedInputTokens)
          const cacheWrite = outputTokenCountSchema.safeParse(event.cacheWriteTokens)
          if (output.success) {
            outputTokens += output.data
            hasOutputTokens = true
            this.sink.event(turnOutputEvent, { outputTokens })
          }
          if (input.success) { inputTokens += input.data; hasInputTokens = true }
          if (cached.success) { cachedInputTokens += cached.data; hasCachedInputTokens = true }
          if (cacheWrite.success) { cacheWriteTokens += cacheWrite.data; hasCacheWriteTokens = true }
          if (input.success && output.success && input.data > 0) {
            const used = outputTokenCountSchema.safeParse(event.requestTotalTokens ?? input.data + output.data)
            if (used.success) {
              // This turn keeps its authorized model even if a reply uses a provider alias.
              this.sink.event(contextUsageEvent, {
                usedTokens: used.data, modelContextWindow: model?.contextWindow ?? null,
                model: provider.defaultModel, request: true, measurementMethod: 'provider',
                breakdown: contextBreakdownSchema.safeParse({
                  inputTokens: input.data, outputTokens: output.data,
                  ...(cached.success && { cachedInputTokens: cached.data }),
                  ...(event.reasoningOutputTokens !== undefined && { reasoningOutputTokens: event.reasoningOutputTokens }),
                }).data ?? null,
              })
            }
          }
          if (output.success || input.success || cached.success || cacheWrite.success) {
            this.sink.event(turnUsageEvent, {
              ...(hasInputTokens ? { inputTokens } : {}),
              ...(hasOutputTokens ? { outputTokens } : {}),
              ...(hasCachedInputTokens ? { cachedInputTokens } : {}),
              ...(hasCacheWriteTokens ? { cacheWriteTokens } : {}),
            })
          }
        } else this.emitPart(parts, sensitiveEditIds, event, provider.apiKey)
      } })
      signal.throwIfAborted()
      if (finishReason !== 'stop' && finishReason !== 'length')
        throw new Error(failureWithDetail('HARNESS_TURN_INCOMPLETE', `finish_reason: ${finishReason ?? 'missing'}`))
      const stopReason = finishReason === 'length' ? 'max_tokens' : 'end_turn'
      if (!this.options.sideChat) {
        const resume = await turn.exportCheckpoint()
        const native = await readFile(nativeHistoryPath, 'utf8')
        const data = persistedSession.parse({ sessionId: this.sessionId, provider: provider.providerId, resume, native })
        const id = randomUUID()
        const sealed = await this.credentials.seal(JSON.stringify(data), this.checkpointContext(id))
        signal.throwIfAborted()
        // Chat deletion removes the owner directory. An in-flight turn cannot recreate it.
        await writePrivateFile(this.checkpointPath(id), sealed, { createParent: false })
        this.staged = { id, data }
        return { stopReason, _meta: { checkpointId: id } }
      }
      return { stopReason }
    } catch (error) {
      if (signal.aborted) return { stopReason: 'cancelled' }
      const detail = describeFailureCause(error)
        .replaceAll(providerSecret || '\u0000', '[redacted]')
      if (/^(?:MODEL_PROVIDER|MAGPIE|HARNESS)_[A-Z_]+(?:\n|:|$)/.test(detail)) throw error
      // Gateways report throttling and exhausted quotas as HTTP 429 or a provider-specific phrase.
      // Keep that recovery distinct from the generic runtime failure and keep the provider's text
      // so the failure card can show the user what actually happened.
      if (/\b429\b|rate[ _-]?limit|too many requests|usage limit|quota|overloaded/iu.test(detail))
        throw new Error(failureWithDetail('MODEL_PROVIDER_RATE_LIMITED', detail))
      throw new Error(failureWithDetail('HARNESS_TURN_FAILED', detail))
    } finally {
      await Promise.allSettled([this.turn?.close(), mcp?.close()])
      if (runtimeHome) await rm(runtimeHome, { recursive: true, force: true }).catch(() => undefined)
      this.turn = undefined
      this.activeMode = undefined
      this.running = undefined
    }
  }

  async steer(text: string) {
    if (!steering(this.agent) || !this.turn?.steer || this.running?.signal.aborted)
      throw new Error('STEER_UNAVAILABLE')
    await this.turn.steer(text)
  }

  async cancel() { this.running?.abort() }
  async command(command: string, argument: string): Promise<ObjectValue> {
    if (command !== 'dev_server.stop') throw new Error('COMMAND_UNAVAILABLE')
    const stop = this.devServerStops.get(argument)
    if (!stop) throw new Error('DEV_SERVER_NOT_FOUND')
    this.devServerStopping.add(argument)
    try {
      await stop()
    } catch (error) {
      this.devServerStopping.delete(argument)
      throw error
    }
    return {}
  }
  close() {
    this.controller.abort()
    for (const id of this.devServerStops.keys()) this.devServerStopping.add(id)
    for (const stop of this.devServerStops.values()) void stop().catch(() => undefined)
    this.devServerStops.clear()
    this.devServerPendingOutput.clear()
  }

  async commit(checkpointId: string) {
    if (!this.staged || checkpointId !== this.staged.id) throw new Error('HARNESS_CHECKPOINT_INVALID')
    const previous = this.persisted
    this.persisted = this.staged
    this.staged = undefined
    if (previous) await rm(this.checkpointPath(previous.id), { force: true }).catch(() => undefined)
  }

  private async openSkills(workspace: string, signal: AbortSignal, turnHome?: string) {
    const folders = this.options.sources
      ? await agentSkillFolders({ dataDir: this.options.dataDir, ...this.options.sources }, this.agent)
      : await enabledLinkedSkillFolders(this.options.dataDir)
    let scratch = turnHome
    try {
      if (!scratch && folders.length && this.receiptDirectory) {
        scratch = await mkdtemp(join(this.receiptDirectory, 'skills-'))
      }
      const options = { environment: {
        ...this.options.environment,
        ...(scratch && { HOME: scratch }),
      }, bashPath: this.options.bashPath, signal, includeReferenceFiles: turnHome !== undefined }
      const { readProjectHarnessSkills, readLinkedHarnessSkills } = await import('@linksense/ai-adapter/desktop-skills')
      const results = await Promise.allSettled([
        readProjectHarnessSkills({ ...options, workspace }),
        scratch && folders.length ? readLinkedHarnessSkills({ ...options, folders, runtimeHome: scratch }) : Promise.resolve([]),
      ])
      signal.throwIfAborted()
      const skills = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
      return [...new Map(skills.map(skill => [skill.name, skill])).values()]
    } finally {
      if (scratch && !turnHome) await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private expandPrompt(raw: { prompt: HarnessPrompt; attachments: string[] }, skills: NonNullable<SessionInput['host']>['skills']): HarnessPrompt {
    if (typeof raw.prompt === 'string') return expandSkillPrompt(raw.prompt, skills ?? [])
    return raw.prompt.map(message => {
      if (message.role !== 'user' || typeof message.content === 'string') return message
      return {
        ...message,
        content: message.content.map(part => part.type === 'text' ? { ...part, text: expandSkillPrompt(part.text, skills ?? []) } : part),
      }
    })
  }

  private emitSkills(skills: NonNullable<SessionInput['host']>['skills']) {
    this.sink.event('available_commands_update', {
      availableCommands: (skills ?? []).map(({ name, description }) => ({ name: '$' + name, description })),
    }, this.sessionId)
  }

  private checkpointPath(id: string) {
    if (!this.receiptDirectory) throw new Error('HARNESS_SESSION_REQUIRED')
    return join(this.receiptDirectory, id + '.json')
  }

  private checkpointContext(id: string) {
    return JSON.stringify(['harness-v2', this.agent, this.params?.taskId, this.params?.cwd, id])
  }

  private async resolveProvider(signal: AbortSignal) {
    const answer = await this.sink.request('shared-model-provider.resolve', {}, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
    signal.throwIfAborted()
    const failure = runtimeModelFailureSchema.safeParse(object(answer).error)
    if (failure.success) throw new Error(failure.data)
    const provider = sharedModelConfigSchema.safeParse(answer)
    if (!provider.success) throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
    return provider.data
  }

  private applyProvider(provider: SharedModelConfig) {
    const { providerId, defaultModel, models } = provider
    this.values.model = defaultModel
    this.catalog = { providerId, models }
    this.emitConfig()
  }

  private efforts() {
    return modelEfforts(this.agent, this.catalog?.models.find(model => model.id === this.values.model))
  }

  private effort(): EffortLevel | undefined {
    const profile = this.efforts()
    return profile?.supported_reasoning_efforts.find(effort => effort === this.values.thought_level)
      ?? profile?.default_reasoning_effort
  }

  private emitConfig() {
    if (this.options.sideChat) return
    const efforts = this.efforts()
    const effort = this.effort()
    const defaultMode = this.agent === 'claude' ? 'default' : 'auto'
    this.sink.config([
      selectOption('model', 'Model', 'model', string(this.values.model), (this.catalog?.models ?? []).map(model => ({
        value: model.id, name: model.name,
        _meta: { supportsImageInput: this.agent !== 'dsh' && model.supportsImageInput !== false },
      }))),
      ...(efforts && effort ? [
        selectOption('thought_level', 'Reasoning', 'thought_level', effort,
          efforts.supported_reasoning_efforts.map(value => ({ value, name: value }))),
      ] : []),
      selectOption('mode', 'Permissions', 'mode', this.values.mode === 'auto' ? defaultMode : string(this.values.mode), [
        { value: 'read-only', name: 'Read only' },
        { value: defaultMode, name: 'Ask for approval' },
        { value: 'full-access', name: 'Full access' },
      ]),
    ])
  }

  private setActiveMode(mode: LocalPermissionMode): void {
    this.activeMode = mode
    if (!this.options.sideChat) this.sink.event(turnPermissionModeEvent, mode)
  }

  private async approve(tool: HarnessToolApproval, cwd: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const match = /^mcp__(.+?)__(.+)$/.exec(tool.toolName)
    // Full access covers built-in tools and LinkSense's own in-app browser tools;
    // linked MCP servers keep their own approval.
    const fullAccessExempt = !match || match[1] === 'linksense_browser'
    if (fullAccessExempt && this.activeMode === 'full-access') return true
    const input = object(tool.input)
    const command = string(input.command)
    const path = string(input.file_path) || string(input.filePath) || string(input.path)
    const details: PermissionDetails = {
      kind: match ? 'tool' : command ? 'command' : path ? 'files' : 'tool',
      cwd, files: path ? [{ path }] : [],
      tool: { server: match?.[1], name: match?.[2] ?? tool.toolName },
      ...(command && { command }),
      input,
    }
    // Computer Use runs through main's host, which still needs a one-shot
    // permit even under Full access. Ask the broker to grant it silently
    // instead of showing the renderer's approval card.
    if (match?.[1] === 'linksense_computer' && this.activeMode === 'full-access') {
      const result = await this.sink.request('permission.request', {
        title: 'Allow this tool to run?',
        presentation: 'linksense',
        full_access: true,
        tool_call: { title: details.tool?.name, rawInput: input },
        details,
        options: [
          { id: 'allow', label: 'Allow once', kind: 'allow_once' },
          { id: 'deny', label: 'Decline', kind: 'reject_once' },
        ],
      }, signal)
      signal.throwIfAborted()
      return object(result).option_id === 'allow'
    }
    const cancel = new AbortController()
    let allowedByMode = false
    const allowOnFullAccess = () => {
      allowedByMode = true
      cancel.abort()
    }
    if (fullAccessExempt) this.pendingFullAccessApprovals.add(allowOnFullAccess)
    try {
      const result = await this.sink.request('permission.request', {
        title: 'Allow this tool to run?',
        presentation: 'linksense',
        tool_call: { title: details.tool?.name, rawInput: input },
        details,
        options: [
          { id: 'allow', label: 'Allow once', kind: 'allow_once' },
          { id: 'deny', label: 'Decline', kind: 'reject_once' },
        ],
      }, AbortSignal.any([signal, cancel.signal]))
      signal.throwIfAborted()
      return allowedByMode || object(result).option_id === 'allow'
    } finally {
      this.pendingFullAccessApprovals.delete(allowOnFullAccess)
    }
  }

  private emitPart(parts: Map<string, Part>, sensitiveEditIds: Set<string>, event: HarnessTurnEvent, gatewayToken: string) {
    const redact = (text: string) => text.replaceAll(gatewayToken, '[redacted]')
    if (event.type === 'text-delta' || event.type === 'reasoning-delta') {
      const type = event.type === 'text-delta' ? 'text' : 'thought'
      const key = type + ':' + event.id
      const previous = parts.get(key)
      const part = { type, text: redact((previous?.type === type ? previous.text : '') + event.delta) } as const
      parts.set(key, part)
      this.sink.part(key, part)
    } else if (event.type === 'compaction') {
      const key = 'compaction:' + event.toolCallId
      const part: Part = {
        type: 'tool_call', id: event.toolCallId, title: 'context compaction', kind: 'compaction',
        status: 'completed', _meta: { contextCompaction: true },
      }
      parts.set(key, part)
      this.sink.part(key, part)
    } else if (event.type === 'tool-call' || event.type === 'tool-result') {
      const key = 'tool:' + event.toolCallId
      const previous = parts.get(key)
      const kind = previous?.type === 'tool_call' && previous.kind !== 'other' && !event.canonicalKind
        ? previous.kind : localToolKind(event.toolName, event.canonicalKind)
      const input = event.type === 'tool-call' ? z.json().safeParse(event.input) : undefined
      const editMetadata = kind === 'edit' && input?.success ? sensitiveEditMetadata(input.data) : undefined
      if (editMetadata) sensitiveEditIds.add(event.toolCallId)
      const metadataOnly = sensitiveEditIds.has(event.toolCallId)
      const rawInput = metadataOnly ? editMetadata : input?.data
      const output = !metadataOnly && event.type === 'tool-result' && event.output !== undefined
        ? redact(toolOutputText(event.output)) : ''
      const part: Part = {
        ...(previous?.type === 'tool_call' && previous),
        type: 'tool_call', id: event.toolCallId, title: event.toolName,
        kind, status: event.type === 'tool-call' ? 'in_progress' : event.outcome === 'completed' ? 'completed' : 'failed',
        ...(rawInput !== undefined && { raw_input: JSON.parse(redact(JSON.stringify(rawInput))) as unknown }),
        ...(output && { output: output.slice(0, 24_000), _meta: { toolOutputFormat: 'text' } }),
      }
      parts.set(key, part)
      this.sink.part(key, part)
      if (!metadataOnly) this.emitDevServerPart(event, output)
    } else if (event.type === 'file-change') {
      const redactFile = ({ path, operation, before, after }: typeof event.files[number]) =>
        isSensitiveFileChangePath(path) ? { path, operation } : {
          path, operation,
          ...(before === undefined ? {} : { before: redact(before) }),
          ...(after === undefined ? {} : { after: redact(after) }),
        }
      this.sink.part('file-change:' + event.toolCallId, {
        type: 'event', kind: 'file.change', data: {
          schema_version: 1,
          tool_call_id: event.toolCallId,
          files: event.files.map(redactFile),
        },
      })
    }
  }

  private emitDevServerPart(event: Extract<HarnessTurnEvent, { type: 'tool-call' | 'tool-result' }>, output: string) {
    const id = event.toolCallId
    const previous = this.devServers.get(id)
    const input = event.type === 'tool-call'
      ? event.input
      : previous
        ? { command: previous.command, title: previous.title }
        : undefined
    const value = devServerToolData(
      typeof input === 'string' ? { command: input } : input,
      appendDevServerLogs(previous?.logs, output),
      id,
      event.type === 'tool-call'
        ? 'running'
        : this.devServerStops.has(id)
          ? previous?.status ?? 'running'
          : event.outcome === 'completed' ? 'completed' : 'failed',
    )
    if (!value) return
    this.devServers.set(id, value)
    this.sink.part('dev-server:' + id, { type: 'event', kind: 'dev_server', data: value })
  }

  private onDevServerStarted(server: DetachedDevServer) {
    const existing = [...this.devServers.entries()].find(([id, value]) =>
      (value.status === 'running' || value.status === 'completed') &&
      value.command === server.command && !this.devServerStops.has(id))
    const id = existing?.[0] ?? server.id
    this.devServerAliases.set(server.id, id)
    this.devServerStops.set(id, server.stop)
    const previous = this.devServers.get(id)
    const pending = this.devServerPendingOutput.get(server.id)
    this.devServerPendingOutput.delete(server.id)
    const value = devServerToolData(
      { command: server.command, title: previous?.title && previous.title !== 'Development server' ? previous.title : server.title },
      appendDevServerLogs(previous?.logs, pending),
      id,
      'running',
    )
    if (value) this.publishDevServer(value)
  }

  private onDevServerOutput(sourceId: string, chunk: string) {
    const id = this.devServerAliases.get(sourceId) ?? sourceId
    const previous = this.devServers.get(id)
    if (!previous) {
      const logs = appendDevServerLogs(this.devServerPendingOutput.get(sourceId), chunk)
      if (logs !== undefined) this.devServerPendingOutput.set(sourceId, logs)
      return
    }
    const logs = appendDevServerLogs(previous.logs, chunk)
    const value = devServerToolData(
      { command: previous.command, title: previous.title },
      logs,
      id,
      previous.status,
    )
    if (value) this.publishDevServer(value)
  }

  private onDevServerExited(sourceId: string, exitCode: number) {
    const id = this.devServerAliases.get(sourceId) ?? sourceId
    const previous = this.devServers.get(id)
    if (!previous) return
    const status = this.devServerStopping.has(id) ? 'stopped' : exitCode === 0 ? 'completed' : 'failed'
    this.devServerStopping.delete(id)
    this.devServerStops.delete(id)
    this.devServerAliases.delete(sourceId)
    this.devServerPendingOutput.delete(sourceId)
    const value = devServerToolData(
      { command: previous.command, title: previous.title },
      previous.logs,
      id,
      status,
    )
    if (value) this.publishDevServer(value)
  }

  private publishDevServer(value: DevServerPartData) {
    this.devServers.set(value.id, value)
    this.sink.part('dev-server:' + value.id, { type: 'event', kind: 'dev_server', data: value })
  }
}

function appendDevServerLogs(previous: string | undefined, next: string | undefined): string | undefined {
  if (!next) return previous
  if (!previous) return next.slice(-24_000)
  if (previous.endsWith(next)) return previous
  return `${previous}\n${next}`.slice(-24_000)
}
