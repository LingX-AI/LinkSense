import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MenuItem,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  protocol,
  shell,
  type MenuItemConstructorOptions,
} from 'electron'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { hostname } from 'node:os'
import { isDeepStrictEqual, promisify } from 'node:util'
import { generateNextStepSuggestion, type SuggestionMessage } from '@linksense/ai-adapter/next-step-suggestion'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreClient, CoreError } from './core-client'
import {
  sideChatActionSchema, sideChatActionResultSchema, sideChatRequestSchema, sideChatTimeoutCode,
  type SideChatRequest, type SideChatResult,
} from '../shared/side-chat'
import { describeFailureCause } from '../shared/failure-message'
import { waitWithSignal } from './wait-with-signal'
import { pastedImageExtension, pastedImageLimit } from '../shared/linksense'
import { localAgentIdSchema, requiresCli, type AgentId, type RuntimeSummary } from '../shared/local-agents'
import { LocalRuntimes } from './local-runtimes'
import { discoverRuntime, windowsGitBash } from './runtime-discovery'
import { managedRuntimePaths, runtimeDownloadSize, installRuntime } from './runtime-download'
import { closeDraftWindow, createQuitHandler, hideWindowOnClose, quitPrompt } from './quit'
import { isBackgroundLaunch, windowShowMode } from './backgroundLaunch'
import { capabilityPaths, codexHomePath, runtimeHomePath } from './desktop-paths'
import { LocalCapabilities } from './local-capabilities'
import {
  LinkSenseAuthClient,
  linkSenseAccountScope,
  LinkSenseSessionExpiredError,
} from './linksense-auth'
import { DesktopHandoff } from './desktop-handoff'
import { LinkSenseWebEditor } from './linksense-web-editor'
import { HandoffAuthorizationStore } from './handoff-authorization-store'
import { cloudSendInputSchema, LinkSenseCloudClient } from './linksense-cloud'
import { LinkSenseCapabilitiesClient } from './linksense-capabilities'
import { LinkSenseApplicationsClient } from './linksense-applications'
import { LinkSenseSitesClient } from './linksense-sites'
import { LinkSenseAutomationsClient } from './linksense-automations'
import { LinkSenseKnowledgeClient } from './linksense-knowledge'
import { LinkSenseModelsClient, serverModelChoices } from './linksense-models'
import {
  cloudFileMetadata,
  downloadCloudFile,
  inspectCloudFile,
  parseFileReference,
  uploadCloudFile,
} from './linksense-file-host'
import { pruneCloudPreviewCache } from './cloud-file-transfer'
import { inspectLinkSenseInstance } from './linksense-instance'
import { LinkSenseSessionStore } from './linksense-session-store'
import {
  startLocalModelRelay,
  type LocalModelRelay,
} from './local-model-relay'
import { saveDiagramSvg } from './save-diagram'
import { saveImageAttachment } from './save-image'
import { saveMarkdownFile } from './save-markdown'
import { saveTableFile } from './save-table'
import { isTrustedRendererUrl, shouldAllowMainFrameNavigation } from './renderer-navigation'
import { LocalApprovalRegistry } from './local-approval-registry'
import { approvalResponseSchema, type ApprovalDelivery, type LocalApprovalKind } from '../shared/local-approval'
import { CodexHostClient } from './codex-host'
import { BrowserHost } from './browser-host'
import { InAppBrowsers } from './in-app-browser'
import { desktopBrowserName, localDesktopBrowserScope } from '../shared/in-app-browser'
import { resolveLocale } from './locale'
import { ComputerHost } from './computer-host'
import { ComputerPermissionGuide } from './computer-guide'
import { computerPermission } from './computer-mcp'
import { computerPermissionReady, requiredComputerPermission } from '../shared/computer-permissions'
import { createDesktopShell } from './desktop-shell'
import { SideChatToolHost } from './side-chat-tool-host'
import {
  createSystemNotificationController,
  type NotificationController,
} from './notifications'
import {
  loadNotificationPreferences,
  notificationPreferenceUpdate,
  saveNotificationPreferences,
} from './notification-preferences'
import type { NotificationPreferences } from '../shared/notification-preferences'
import { loadTrayEnabled, saveTrayEnabled, trayPreferenceUpdate } from './tray-preferences'
import { listWorkspaceSkillCommands } from './skill-commands'
import { SessionRecoveryStore } from './session-recovery-store'
import { resolveAttachmentPath, resolveProjectFile } from './project-file-host'
import { listProjectDirectory, searchProjectFiles, sideChatReferences } from './project-tree'
import { taskFileRoot, type TaskContextRequest } from './task-file-context'
import { forgetHarnessCheckpoints } from './harness-checkpoints'
import { localAgentList } from './cli-models'
import {
  applyModelProviderInput,
  changedProviderIds,
  linkSenseProvider,
  modelProviderCatalog,
  discoverModelProviderModels,
  localMagpieUrl,
  loadModelProviderSettings,
  probeModelProvider,
  resolveModelProviderForGateway,
  resolveSharedRuntimeModelRequest,
  resolveSharedModelConfig,
  saveModelProviderSettings,
  summarizeModelProviders,
  validateSharedModelSelection,
} from './model-providers'
import {
  startLocalProviderGateway,
  type LocalProviderGateway,
} from './local-provider-gateway'
import { checkForUpdate } from './updates'
import { downloadUpdateDmg, UpdateDownloadError } from './update-download'
import type { UpdateDownloadProgress, UpdateDownloadResult } from '../shared/model-providers'
import {
  diagnosticsMenuLabel,
  type DiagnosticsSnapshot,
} from './diagnostics-core'
import { exportDiagnostics } from './diagnostics'
import {
  createSystemPowerLifecycle,
  type PowerLifecycle,
} from './power'
import { sharedModelSelectionSchema, type LinkSenseServerModel } from '../shared/model-providers'
import type {
  LinkSenseCapabilityListInput,
  LinkSenseMarketplaceListInput,
} from '../shared/capabilities'
import type { LinkSenseSiteListInput } from '../shared/sites'
import type { LinkSenseKnowledgeListInput } from '../shared/knowledge'
import {
  inspectProjectFilePreview,
  installProjectFileProtocol,
  projectFileScheme,
} from './project-file-preview'
import {
  artifactScheme,
  forgetArtifactGrants,
  grantArtifactPath,
  inspectArtifact,
  installArtifactProtocol,
  resolveArtifactPath,
} from './artifact-host'
import type { Project, Task } from '../shared/protocol'
import { loadSessionForImport, scanAgentSessionHistory } from './agent-session-history'
import {
  messagesThroughCloudTurn,
  nextStepSuggestionInputSchema,
  type NextStepSuggestionInput,
  type NextStepSuggestionResult,
} from '../shared/next-step-suggestion'

let win: BrowserWindow | null = null
let inAppBrowser: InAppBrowsers | null = null
let core: CoreClient | null = null
const sideChatRuns = new Map<string, AbortController>()
const nextStepSuggestionRuns = new Map<string, AbortController>()
const pendingSideChatActions = new Map<string, {
  senderId: number
  requestId: string
  finish(ok: boolean): void
}>()
let coreGeneration = 0
let desktopShell: ReturnType<typeof createDesktopShell> | null = null
let trayEnabled = true
let notifications: NotificationController | null = null
let notificationPreferences: NotificationPreferences = { approval: true, completed: true }
let sessionRecovery: SessionRecoveryStore | null = null
let linkSense: LinkSenseAuthClient | null = null
let linkSenseEditor: LinkSenseWebEditor | null = null
let desktopHandoff: DesktopHandoff | null = null
const createdLocalDrafts = new Set<string>()
const localApprovals = new LocalApprovalRegistry()
const approvalSubscribers = new Set<LocalApprovalKind>()
const pendingLocalApprovals = new Map<string, {
  kind: LocalApprovalKind
  taskId: string
  deliver(): void
}>()
let pendingOpenTask: string | null = null
let openTaskSubscribed = false
let linkSenseCloud: LinkSenseCloudClient | null = null
let linkSenseCapabilities: LinkSenseCapabilitiesClient | null = null
let linkSenseApplications: LinkSenseApplicationsClient | null = null
let linkSenseSites: LinkSenseSitesClient | null = null
let linkSenseAutomations: LinkSenseAutomationsClient | null = null
let linkSenseKnowledge: LinkSenseKnowledgeClient | null = null
let linkSenseModels: LinkSenseModelsClient | null = null
let serverCatalog: { scope: string; provider: ReturnType<typeof linkSenseProvider> } | undefined
let localModelRelay: LocalModelRelay | null = null
let localProviderGateway: LocalProviderGateway | null = null
let powerLifecycle: PowerLifecycle | null = null
let pendingLinkSenseUrl: string | null = null
let cloudStream: {
  conversationId: string
  controller: AbortController
  generation: number
} | null = null
let cloudStreamGeneration = 0
const codexHost = new CodexHostClient()
const computerHost = new ComputerHost()
const browserHost = new BrowserHost(
  taskId => inAppBrowser?.automation(taskId) ?? null,
  taskId => computerHost.mcpLaunch(taskId),
)
const computerGuide = new ComputerPermissionGuide(browserHost.device, () => computerHost.status(), (permission, locale) => {
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const helper = path.join(resources, 'permission-guide', 'bin', 'linksense-permission-guide')
  const host = path.resolve(path.dirname(process.execPath), '../..')
  return spawn(helper, [permission, locale, host], { stdio: ['pipe', 'pipe', 'ignore'] })
})

app.setName('LinkSense')
if (process.platform === 'win32') app.setAppUserModelId('org.linksense.desktop')

// Allows isolated desktop integration tests without touching the user's Chats.
if (process.env.LINKSENSE_DATA_DIR) app.setPath('userData', path.resolve(process.env.LINKSENSE_DATA_DIR))
const capabilityDirs = capabilityPaths(app.getPath('userData'), app.getPath('home'))

// Use the OS proxy without sending browser cookies. Electron fetch cancels
// manual redirects, so expose GitHub's Location to the download allowlist first.
function runtimeRequest(url: URL, { signal, headers }: RequestInit): Promise<Response> {
  signal?.throwIfAborted()
  if (url.hostname !== 'github.com') {
    return net.fetch(url.href, { signal, headers, redirect: 'error', credentials: 'omit', cache: 'no-store' })
  }
  return new Promise((resolve, reject) => {
    const request = net.request({ url: url.href, credentials: 'omit', redirect: 'manual' })
    const abort = () => { request.abort(); reject(new Error('RUNTIME_NETWORK')) }
    signal?.addEventListener('abort', abort, { once: true })
    request.once('close', () => signal?.removeEventListener('abort', abort))
    request.once('error', reject)
    request.once('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }))
    })
    request.once('response', abort)
    request.end()
  })
}

const runtimes = new LocalRuntimes({
  discover: async agent => discoverRuntime(agent, {
    home: capabilityDirs.home, probeHome: runtimeHomePath(capabilityDirs.dataDir), env: process.env,
    managedPaths: managedRuntimePaths(await realpath(capabilityDirs.dataDir), agent),
  }),
  downloadSize: runtimeDownloadSize,
  install: (agent, signal, progress) => installRuntime(capabilityDirs.dataDir, agent, signal, progress, runtimeRequest),
})
let inventoryEnv: NodeJS.ProcessEnv = {}
let binding: { client: CoreClient; scan: ReturnType<LocalRuntimes['snapshot']>; ready: Promise<void> } | undefined

// Ownership of the launch paths never crosses the renderer boundary. A new
// binding affects the next launch only. The transcript store stays open.
async function bindRuntimes(client: CoreClient, refresh = false): Promise<Map<AgentId, RuntimeSummary>> {
  const scan = runtimes.snapshot(refresh)
  if (binding?.client !== client || binding.scan !== scan) {
    const ready = scan.then(async ({ paths }) => {
      if (core !== client || binding?.scan !== scan) return
      await client.request('agent.configure_local_clis', { paths })
      if (core !== client || binding?.scan !== scan) return
      if (inventoryEnv.LINKSENSE_CODEX_BIN !== paths.codex) {
        inventoryEnv = { ...inventoryEnv, LINKSENSE_CODEX_BIN: paths.codex }
        codexHost.setEnvironment(inventoryEnv)
      }
    })
    binding = { client, scan, ready }
  }
  const current = binding
  try {
    await current.ready
  } catch (error) {
    if (binding === current) binding = undefined
    throw error
  }
  if (core !== client) throw new Error('CORE_CHANGED')
  if (binding !== current) return bindRuntimes(client)
  return (await scan).summary
}
const localCapabilities = new LocalCapabilities(capabilityDirs, codexHost)

protocol.registerSchemesAsPrivileged([artifactScheme(), projectFileScheme()])

function linkSenseStatus() {
  return linkSense?.status() ?? {
    origin: null,
    instance: null,
    user: null,
    signedIn: false,
    bootstrap: null,
  }
}

function currentServerProvider() {
  if (serverCatalog && serverCatalog.scope === linkSenseAccountScope(linkSenseStatus())) return serverCatalog.provider
}

function providerSummary() {
  return summarizeModelProviders(modelProviderCatalog(capabilityDirs.dataDir, currentServerProvider()))
}

function setServerCatalog(scope: string | null, preference?: Pick<LinkSenseServerModel, 'model' | 'models'>): void {
  const provider = scope && preference ? linkSenseProvider(scope, preference, localModelRelay) : undefined
  const previous = serverCatalog?.provider
  serverCatalog = scope ? { scope, provider } : undefined
  if (isDeepStrictEqual(provider, previous)) return
  const revoked = previous && previous.id !== provider?.id ? [previous.id] : []
  void refreshProviderSessions(revoked)
  try {
    win?.webContents.send('core:notification', { method: 'model.providers.changed', params: providerSummary() })
  } catch {
    console.warn('[main] Unable to refresh local model providers')
  }
}

function broadcastLinkSenseStatus(): void {
  const state = linkSenseStatus()
  win?.webContents.send('linksense:status', state)
  const scope = linkSenseAccountScope(state)
  if (serverCatalog?.scope !== scope) setServerCatalog(null)
  linkSenseEditor?.accountChanged(scope)
  void desktopHandoff?.setAccount(scope).catch(() => {
    console.warn('[main] Failed to load device handoff authorization')
  })
}

function stopLinkSenseCloudEvents(): void {
  cloudStreamGeneration += 1
  cloudStream?.controller.abort()
  cloudStream = null
}

async function withLinkSenseSession<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof LinkSenseSessionExpiredError) {
      stopLinkSenseCloudEvents()
      broadcastLinkSenseStatus()
    }
    throw error
  }
}

const suggestionTextLimit = 12_000
const suggestionContextLimit = 24_000

function boundSuggestionMessages(messages: SuggestionMessage[]): SuggestionMessage[] {
  const result: SuggestionMessage[] = []
  let remaining = suggestionContextLimit
  for (let index = messages.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const message = messages[index]
    if (!message) continue
    const text = message.text.slice(0, remaining)
    if (!text) continue
    result.unshift({ ...message, text })
    remaining -= text.length
  }
  return result
}

function suggestionMessages(messages: unknown): SuggestionMessage[] {
  if (!Array.isArray(messages)) return []
  const result = messages.flatMap((message): SuggestionMessage[] => {
    if (!message || typeof message !== 'object') return []
    const record = message as Record<string, unknown>
    if (record.role !== 'user' && record.role !== 'assistant') return []
    const parts = Array.isArray(record.parts) ? record.parts : []
    const text = parts.flatMap(part => {
      if (!part || typeof part !== 'object') return []
      const value = part as Record<string, unknown>
      return value.type === 'text' && typeof value.text === 'string' ? [value.text] : []
    }).join('\n').trim().slice(0, suggestionTextLimit)
    return text ? [{ role: record.role, text }] : []
  })
  return boundSuggestionMessages(result)
}

function cloudSuggestionMessages(
  messages: readonly { role: 'user' | 'assistant'; content_text: string; turn_id: string | null }[],
  turns: readonly { id: string; sequence_no: number }[],
  turnId: string,
): SuggestionMessage[] {
  const result = messagesThroughCloudTurn(messages, turns, turnId).flatMap(message => {
    const text = message.content_text.trim().slice(0, suggestionTextLimit)
    return text ? [{ role: message.role, text }] : []
  })
  return boundSuggestionMessages(result)
}

async function runNextStepSuggestion(
  input: NextStepSuggestionInput,
  signal: AbortSignal,
): Promise<NextStepSuggestionResult> {
  if (!localProviderGateway) return { suggestion: null }
  if (input.location === 'local') {
    if (!core || !input.agent) return { suggestion: null }
    const client = core
    const history = await client.request('chat.history', { task_id: input.targetId })
    const historyMessages = Array.isArray(history) ? history : []
    const completedIndex = historyMessages.findIndex(message =>
      message && typeof message === 'object' &&
      (message as Record<string, unknown>).id === input.turnId)
    const completed = completedIndex >= 0 ? historyMessages[completedIndex] : undefined
    if (!completed || typeof completed !== 'object' ||
        (completed as Record<string, unknown>).role !== 'assistant' ||
        (completed as Record<string, unknown>).status !== 'done' ||
        historyMessages.slice(completedIndex + 1).some(message => {
          if (!message || typeof message !== 'object') return false
          const role = (message as Record<string, unknown>).role
          return role === 'user' || role === 'assistant'
        })) return { suggestion: null }
    const source = taskModelSource.parse(await client.request('agent.model_source', {
      task_id: input.targetId,
      agent: input.agent,
    }))
    if (client !== core || !source.provider_id || !source.model_id) return { suggestion: null }
    const model = await resolveSharedModelConfig(
      capabilityDirs.dataDir,
      input.agent,
      source.provider_id ?? undefined,
      localProviderGateway,
      currentServerProvider(),
      source.model_id ?? undefined,
    )
    return {
      suggestion: await generateNextStepSuggestion({
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.defaultModel,
        messages: suggestionMessages(history),
        signal,
      }),
    }
  }

  const scope = linkSenseAccountScope(linkSenseStatus())
  const client = linkSenseCloud
  const server = currentServerProvider()
  if (!scope || !client || !server) return { suggestion: null }
  const detail = await withLinkSenseSession(() => client.get(input.targetId, scope, signal))
  if (linkSenseAccountScope(linkSenseStatus()) !== scope) return { suggestion: null }
  const turn = detail.turns.find(candidate => candidate.id === input.turnId)
  if (!turn || turn.status !== 'completed' || !turn.model) return { suggestion: null }
  const agent = localAgentIdSchema.safeParse(detail.conversation.ai_harness ?? input.agent).data
  if (!agent) return { suggestion: null }
  const model = await resolveSharedModelConfig(
    capabilityDirs.dataDir,
    agent,
    server.id,
    localProviderGateway,
    server,
    turn.model,
  )
  const suggestion = await generateNextStepSuggestion({
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    model: model.defaultModel,
    messages: cloudSuggestionMessages(detail.messages, detail.turns, turn.id),
    signal,
  })
  if (linkSenseAccountScope(linkSenseStatus()) !== scope) return { suggestion: null }
  return { suggestion }
}

ipcMain.handle('next-step-suggestion:generate', async (event, value: unknown) => {
  assertBrowserSender(event)
  const input = nextStepSuggestionInputSchema.parse(value)
  nextStepSuggestionRuns.get(input.requestId)?.abort()
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
  nextStepSuggestionRuns.set(input.requestId, controller)
  try {
    return await runNextStepSuggestion(input, signal)
  } catch {
    return { suggestion: null } satisfies NextStepSuggestionResult
  } finally {
    if (nextStepSuggestionRuns.get(input.requestId) === controller) nextStepSuggestionRuns.delete(input.requestId)
  }
})

ipcMain.handle('next-step-suggestion:cancel', (event, requestId: unknown) => {
  assertBrowserSender(event)
  if (typeof requestId === 'string') nextStepSuggestionRuns.get(requestId)?.abort()
})

async function refreshServerModel(): Promise<LinkSenseServerModel | null> {
  const scope = linkSenseAccountScope(linkSenseStatus())
  if (!linkSenseModels || !scope) {
    setServerCatalog(null)
    return null
  }
  try {
    const preference = await linkSenseModels.preference()
    if (linkSenseAccountScope(linkSenseStatus()) !== scope) return null
    setServerCatalog(scope, preference.configured ? preference : undefined)
    return preference
  } catch (error) {
    console.error('[main] LinkSense server model refresh failed:', error)
    return null
  }
}

function handleLinkSenseUrl(rawUrl: string): void {
  if (!linkSense) {
    pendingLinkSenseUrl = rawUrl
    return
  }
  void linkSense
    .handleCallback(rawUrl)
    .then((handled) => {
      if (handled) broadcastLinkSenseStatus()
    })
    .catch((error) => {
      console.error('[main] LinkSense callback failed:', error)
    })
}

app.on('open-url', (event, url) => {
  event.preventDefault()
  handleLinkSenseUrl(url)
})

function grantFromArtifactPart(taskId: unknown, partValue: unknown): void {
  if (typeof taskId !== 'string' || partValue == null || typeof partValue !== 'object') return
  const part = partValue as { type?: unknown; kind?: unknown; data?: unknown }
  if (part.type !== 'event' || typeof part.kind !== 'string' || !part.kind.startsWith('artifact.')) return
  if (part.data == null || typeof part.data !== 'object') return
  const data = part.data as { artifact?: { path?: unknown }; artifacts?: Array<{ path?: unknown }> }
  grantArtifactPath(taskId, data.artifact?.path)
  for (const artifact of Array.isArray(data.artifacts) ? data.artifacts : []) {
    grantArtifactPath(taskId, artifact.path)
  }
}

function grantFromCoreNotification(method: string, params: unknown): void {
  if (method !== 'chat.update' || params == null || typeof params !== 'object') return
  const update = params as { task_id?: unknown; part?: unknown }
  grantFromArtifactPart(update.task_id, update.part)
}

function grantFromHistory(result: unknown): void {
  if (!Array.isArray(result)) return
  for (const messageValue of result) {
    if (messageValue == null || typeof messageValue !== 'object') continue
    const message = messageValue as { task_id?: unknown; parts?: unknown[] }
    for (const part of Array.isArray(message.parts) ? message.parts : []) {
      grantFromArtifactPart(message.task_id, part)
    }
  }
}

// Desktop IPC is restricted to the application main frame and trusted renderer URL. Previews are untrusted.
function assertBrowserSender(event: Electron.IpcMainInvokeEvent) {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
    !isTrustedRendererUrl(event.senderFrame.url, process.env.ELECTRON_RENDERER_URL))
    throw new Error('Untrusted browser controller')
}

function deliverSideChatToMain(
  sender: Electron.WebContents,
  requestId: string,
  text: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (!win || sender !== win.webContents || sender.isDestroyed() || signal.aborted) return Promise.resolve(false)
  const action = sideChatActionSchema.parse({
    requestId,
    actionId: randomUUID(),
    kind: 'send_to_main_chat',
    text,
  })
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      pendingSideChatActions.delete(action.actionId)
      resolve(ok)
    }
    const abort = () => finish(false)
    timer = setTimeout(() => finish(false), 30_000)
    signal.addEventListener('abort', abort, { once: true })
    pendingSideChatActions.set(action.actionId, { senderId: sender.id, requestId, finish })
    try {
      sender.send('side-chat:action', action)
    } catch {
      finish(false)
    }
  })
}

ipcMain.on('side-chat:action-result', (event, value) => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) return
  const parsed = sideChatActionResultSchema.safeParse(value)
  if (!parsed.success) return
  const pending = pendingSideChatActions.get(parsed.data.actionId)
  if (!pending || pending.senderId !== event.sender.id || pending.requestId !== parsed.data.requestId) return
  pending.finish(parsed.data.ok)
})

ipcMain.handle('codex:windows-sandbox-status', event => {
  assertBrowserSender(event)
  if (process.platform !== 'win32') return 'failed'
  return codexHost.windowsSandbox.read()
})
ipcMain.handle('codex:windows-sandbox-setup', event => {
  assertBrowserSender(event)
  if (process.platform !== 'win32' || !browserHost.device.available) return 'failed'
  const workspace = path.join(app.getPath('userData'), 'projectless')
  mkdirSync(workspace, { recursive: true })
  return codexHost.windowsSandbox.setup(workspace)
})
ipcMain.handle('computer:status', event => {
  assertBrowserSender(event)
  return computerHost.status()
})
ipcMain.handle('computer:open-permission-guide', (event, input: unknown) => {
  assertBrowserSender(event)
  return computerGuide.open(input)
})
ipcMain.handle('computer:close-permission-guide', (event, id: unknown) => {
  assertBrowserSender(event)
  computerGuide.close(id)
})

function resolveCoreBinary(): string {
  if (process.env.LINKSENSE_CORE_BIN) return process.env.LINKSENSE_CORE_BIN
  const name = process.platform === 'win32' ? 'linksense-core.exe' : 'linksense-core'
  const dev = path.resolve(app.getAppPath(), 'core', 'target', 'release', name)
  if (!app.isPackaged && existsSync(dev)) return dev
  return path.join(process.resourcesPath, name)
}

/**
 * PATH as the user's login shell sees it. An app launched from the Dock or Finder gets a
 * bare one, which is where the agents look for `git` and the tools they run.
 */
async function shellPath(): Promise<string | null> {
  if (process.platform === 'win32') return null
  const sh = process.env.SHELL || '/bin/zsh'
  try {
    const { stdout } = await promisify(execFile)(sh, ['-ilc', 'printf "\\n%s" "$PATH"'], {
      encoding: 'utf8', timeout: 5_000, maxBuffer: 256 * 1024,
    })
    return stdout.trim().split('\n').at(-1) || null
  } catch {
    return null
  }
}

let missingBash = false
function startCore(bash: string | null): CoreClient {
  const generation = ++coreGeneration
  const binary = resolveCoreBinary()
  const dataDir = app.getPath('userData')
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  const worker = path.join(resources, 'harness', 'runtime-worker.mjs')
  const codexHome = codexHomePath(dataDir)
  const runtimeHome = runtimeHomePath(dataDir)
  mkdirSync(codexHome, { recursive: true })
  mkdirSync(runtimeHome, { recursive: true })
  process.env.CODEX_HOME = codexHome
  const userGitConfig = path.join(app.getPath('home'), '.gitconfig')
  const runtimeEnv = {
    ELECTRON_RUN_AS_NODE: '1',
    CODEX_HOME: codexHome,
    HOME: runtimeHome,
    USERPROFILE: runtimeHome,
    CLAUDE_CONFIG_DIR: path.join(runtimeHome, '.claude'),
    LINKSENSE_DATA_DIR: dataDir,
    LINKSENSE_HARNESS_WORKER: worker,
    ...(bash && { LINKSENSE_HARNESS_BASH_BIN: bash }),
    LINKSENSE_DSH_BOOTSTRAP_DIR: path.join(resources, 'dsh'),
    PI_CODING_AGENT_DIR: path.join(runtimeHome, '.pi', 'agent'),
    ...(existsSync(userGitConfig) ? { GIT_CONFIG_GLOBAL: userGitConfig } : {}),
    ...browserHost.environment(),
  }
  // The inventory process does not inherit the shell. Windows setup needs the
  // system utilities and per-user temporary directory, not provider credentials.
  inventoryEnv = { ...runtimeEnv, LINKSENSE_MANAGED_CLIS: '1' }
  if (process.platform === 'win32') {
    for (const key of ['SystemRoot', 'PATH', 'PATHEXT', 'ComSpec', 'TEMP', 'TMP', 'LOCALAPPDATA',
      'APPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'USERNAME', 'USERDOMAIN']) {
      if (process.env[key]) inventoryEnv[key] = process.env[key]
    }
  }
  codexHost.setEnvironment(inventoryEnv)
  const args = [
    '--managed-clis',
    '--data-dir',
    dataDir,
    '--runtimes',
    JSON.stringify(Object.fromEntries(
      localAgentIdSchema.options.map(agent => [agent, {
        command: agent === 'dsh'
          ? path.join(resources, 'dsh', process.platform === 'win32' ? 'node.exe' : 'bin/node')
          : process.execPath,
        args: [worker, agent],
        env: {
          ...runtimeEnv,
          LINKSENSE_SOURCE_HOME: capabilityDirs.home,
          LINKSENSE_SOURCE_CODEX: capabilityDirs.codex,
          LINKSENSE_SOURCE_CLAUDE: capabilityDirs.claude,
        },
      }]),
    )),
  ]
  if (import.meta.env.DEV) console.log('[main] spawning core')
  const client = new CoreClient(binary, args, {
    ...browserHost.environment(),
    HOME: runtimeHome, USERPROFILE: runtimeHome, CODEX_HOME: codexHome,
  })
  void bindRuntimes(client).catch(() => console.warn('[main] Local runtime detection did not complete'))
  const pendingRequests = new Map<string, () => void>()

  client.on('turn-accepted', (taskId: string) => {
    if (generation === coreGeneration) powerLifecycle?.taskStarted(taskId)
  })

  client.on('notification', (method: string, params: unknown) => {
    if (generation !== coreGeneration) return
    if (method === 'runtime.request.closed') {
      const id = (params as { request_id: string }).request_id
      pendingRequests.get(id)?.()
    }
    if (method === 'chat.update' || method === 'chat.started') {
      const update = params as { task_id?: unknown; pending_id?: unknown }
      if (typeof update.task_id === 'string') {
        notifications?.dismissCompleted(update.task_id)
        powerLifecycle?.taskStarted(update.task_id)
        desktopHandoff?.changed(update.task_id)
        if (method === 'chat.started') sessionRecovery?.turnStarted(update.task_id)
        if (method === 'chat.started' && typeof update.pending_id === 'string') {
          void desktopHandoff?.recordMessages(linkSenseAccountScope(linkSenseStatus()), update.task_id, params)
            .catch(() => console.warn('[main] Unable to record a queued device handoff message'))
        }
      }
    }
    if (method === 'chat.done') {
      const done = params as { task_id?: unknown; status?: unknown }
      if (typeof done.task_id === 'string') {
        sessionRecovery?.turnDone(done.task_id)
        powerLifecycle?.taskFinished(done.task_id)
        void browserHost.computer(done.task_id)?.revoke()
        desktopHandoff?.changed(done.task_id)
        if (done.status === 'done') notifications?.completed(done.task_id)
      }
    }
    grantFromCoreNotification(method, params)
    win?.webContents.send('core:notification', { method, params })
  })

  client.on('request', (id: number | string, method: string, params: unknown) => {
    void (async () => {
      if (generation === coreGeneration && method === 'shared-model-provider.resolve') {
        void resolveSharedRuntimeModelRequest(dataDir, id, params, localProviderGateway, currentServerProvider())
          .then(result => { if (generation === coreGeneration) client.respond(id, result) })
          .catch(error => {
            if (generation !== coreGeneration) return
            client.respond(id, { error: describeFailureCause(error) || 'MODEL_PROVIDER_KEY_UNAVAILABLE' })
          })
        return
      }
      if (generation !== coreGeneration || (method !== 'permission.request' && method !== 'elicitation.request')) {
        client.respondError(id, -32601, 'Unsupported local runtime request')
        return
      }
      const request = params as { mode?: unknown; task_id?: unknown; full_access?: unknown }
      const kind = method === 'permission.request' ? 'permission' : 'elicitation'
      if (kind === 'elicitation' && request.mode !== 'form' && request.mode !== 'url') {
        client.respond(id, { action: 'cancel' })
        return
      }
      const key = String(id)
      const taskId = typeof request.task_id === 'string' ? request.task_id : ''
      const computer = kind === 'permission' ? computerPermission(params) : null
      if (computer && request.full_access === true) {
        const required = requiredComputerPermission(computer.name, computer.arguments)
        // Full access waives LinkSense's per-action approval, not the OS permission.
        // If macOS still needs Accessibility or Screen Recording, show the normal card
        // so the existing guided setup can explain and open the right settings page.
        if (!required || computerPermissionReady(await computerHost.status(), required)) {
          const grant = browserHost.device.available ? browserHost.computer(taskId)?.allowOnce(computer) : false
          client.respond(id, { option_id: grant ? 'allow' : 'deny' })
          return
        }
      }
      if (computer && !browserHost.device.available) {
        client.respond(id, { option_id: 'deny' })
        return
      }
      let unsubscribe: (() => void) | undefined
      let unregister = () => {}
      const cleanup = () => {
        if (!pendingRequests.delete(key)) return
        unsubscribe?.()
        unregister()
        pendingLocalApprovals.delete(key)
        if (kind === 'permission') notifications?.resolve(key)
        if (taskId) desktopHandoff?.changed(taskId)
      }
      unregister = localApprovals.register(kind, key, async result => {
        if (generation !== coreGeneration) {
          cleanup()
          return { ok: false, reason: 'closed' }
        }
        const grant = computer && result && typeof result === 'object' &&
          'option_id' in result && result.option_id === 'allow'
          ? browserHost.computer(taskId)?.allowOnce(computer)
          : false
        const delivery = await client.respondApproval(kind, key, computer ? { option_id: grant ? 'allow' : 'deny' } : result)
        if (!delivery.ok && grant) grant()
        if (delivery.ok || delivery.reason === 'closed') cleanup()
        return delivery
      })
      if (computer) {
        unsubscribe = browserHost.device.onBlock(() => {
          cleanup()
          client.respond(id, { option_id: 'deny' })
          win?.webContents.send('core:notification', {
            method: 'runtime.request.closed', params: { request_id: key, task_id: taskId },
          })
        })
      }
      const deliver = () => {
        if (approvalSubscribers.has(kind)) win?.webContents.send('core:' + kind + '-request', { key, params })
      }
      pendingRequests.set(key, cleanup)
      pendingLocalApprovals.set(key, { kind, taskId, deliver })
      deliver()
      if (kind === 'permission') notifications?.approval(key, taskId)
      if (taskId) desktopHandoff?.changed(taskId)
    })().catch(error => {
      console.error('[main] core request failed:', error)
      if (generation === coreGeneration) client.respond(id, { option_id: 'deny' })
    })
  })

  client.on('exit', (code: number | null, signal: string | null) => {
    for (const cleanup of pendingRequests.values()) cleanup()
    if (generation !== coreGeneration) {
      console.error(`[main] previous core exited: code=${code} signal=${signal}`)
      return
    }
    core = null
    createdLocalDrafts.clear()
    browserHost.revokeComputers()
    desktopHandoff?.coreChanged()
    notifications?.closeAll()
    powerLifecycle?.closeAll()
    console.error(`[main] core exited: code=${code} signal=${signal}`)
    win?.webContents.send('core:exited', { code, signal })
  })

  return client
}

async function collectDiagnosticsSnapshot(): Promise<DiagnosticsSnapshot> {
  const dataDir = app.getPath('userData')
  const status = linkSenseStatus()
  const codexVersion = (await runtimes.snapshot()).summary.get('codex')?.version ?? null
  const computer = await computerHost.status()
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    codexVersion,
    linkSenseConfigured: status.origin !== null,
    linkSenseSignedIn: status.signedIn,
    cloudTasks: status.bootstrap?.desktopCloudTasks === true,
    relayActive: localModelRelay !== null,
    serverModelConfigured: !!currentServerProvider(),
    localProviderConfigured: loadModelProviderSettings(dataDir).activeId !== null,
    notificationSupported: Notification.isSupported(),
    computer: {
      available: computer.available,
      version: computer.version,
      permissions: {
        accessibility: computer.permissions.accessibility,
        screenRecording: computer.permissions.screenRecording,
        automation: computer.permissions.automation,
      },
    },
  }
}

function installApplicationMenu(): void {
  const label = (key: 'help' | 'exportDiagnostics') =>
    diagnosticsMenuLabel(app.getLocale(), key)
  const template: MenuItemConstructorOptions[] = []
  if (process.platform === 'darwin') template.push({ role: 'appMenu' })
  else template.push({ role: 'fileMenu' })
  template.push(
    { role: 'editMenu' },
    { id: 'linksense-view', role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: label('help'),
      submenu: [
        {
          label: label('exportDiagnostics'),
          click: () => {
            void collectDiagnosticsSnapshot()
              .then(snapshot => exportDiagnostics(win, snapshot))
              .catch(error => {
                console.error('[main] diagnostics export failed:', error)
              })
          },
        },
      ],
    },
  )
  const menu = Menu.buildFromTemplate(template)
  menu.getMenuItemById('linksense-view')?.submenu?.insert(0, new MenuItem({
    id: 'in-app-browser',
    label: desktopBrowserName[resolveLocale(app.getLocale())],
    accelerator: 'CommandOrControl+L',
    click: () => {
      showWindow()
      inAppBrowser?.show()
    },
  }))
  Menu.setApplicationMenu(menu)
}

// Window chrome matches the renderer's theme so there is no flash on launch and the
// title-bar area (macOS traffic lights sit over the sidebar) blends in.
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#171717' : '#f7f7f8')
const windowClose = hideWindowOnClose(() => win?.hide())

function createWindow(): void {
  const backgroundLaunch = isBackgroundLaunch()
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 520,
    // Background (smoke-test) launches paint hidden, then reveal without
    // activating so scripted runs never interrupt the person at the keyboard.
    ...(backgroundLaunch ? { show: false } : {}),
    title: 'LinkSense',
    icon: process.platform === 'win32' && app.isPackaged ? undefined : desktopShell?.icon,
    backgroundColor: windowBackground(),
    ...(process.platform === 'darwin' && {
      titleBarStyle: 'hiddenInset',
      // Center the 16 pt macOS window buttons in the 46 pt desktop title bar.
      trafficLightPosition: { x: 16, y: 15 },
    }),
    ...(process.platform === 'win32' && {
      autoHideMenuBar: true,
    }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  const browser = new InAppBrowsers(win, covered => linkSenseEditor?.setCovered(covered), process.env.ELECTRON_RENDERER_URL)
  inAppBrowser = browser
  win.on('close', windowClose.onClose)
  win.webContents.setWindowOpenHandler(({ url }) => {
    browser.open(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (win && !win.isDestroyed() && shouldAllowMainFrameNavigation(win.webContents.getURL(), url)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) browser.open(url)
  })
  win.webContents.on('will-redirect', (event, url) => {
    if (!isTrustedRendererUrl(url, process.env.ELECTRON_RENDERER_URL)) event.preventDefault()
  })
  const contents = win.webContents
  const previewSchemes = [projectFileScheme().scheme, artifactScheme().scheme]
  const reportPreviewFailure = (url: string, mainFrame: boolean, retryable: boolean) => {
    if (!mainFrame && !contents.isDestroyed() && previewSchemes.some(scheme => url.startsWith(`${scheme}://`))) {
      contents.send(`file:preview-navigation-failed:${url}`, retryable)
    }
  }
  contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
    if (code !== -3) reportPreviewFailure(url, mainFrame, true)
  })
  contents.on('did-frame-navigate', (_event, url, status, _statusText, mainFrame) => {
    if (status >= 400) reportPreviewFailure(url, mainFrame, false)
  })
  win.webContents.on('before-input-event', (event, input) => {
    if (browser.shortcut(input)) {
      event.preventDefault()
      return
    }
    // macOS native editMenu binds Command+B to Bold and consumes it before renderer keydown.
    // Intercept plain Cmd/Ctrl+B at the shell level and route it to toggle the sidebar once.
    if (input.type === 'keyDown' && !input.isAutoRepeat && !input.alt && !input.shift) {
      const plainModifier = (input.meta && !input.control) || (input.control && !input.meta)
      const targetWindow = win
      if (plainModifier && input.key.toLowerCase() === 'b') {
        event.preventDefault()
        if (targetWindow && !targetWindow.isDestroyed()) targetWindow.webContents.send('app:toggle-sidebar-shortcut')
      }
    }
  })

  if (import.meta.env.DEV) {
    win.webContents.on('console-message', (event) => {
      console.log(`[renderer:${event.level}] ${event.message}`)
    })
  }

  const clearSubscribers = () => {
    computerGuide.dismiss()
    linkSenseEditor?.close()
    browser.reset()
    approvalSubscribers.clear()
    openTaskSubscribed = false
    for (const controller of sideChatRuns.values()) controller.abort()
    for (const action of [...pendingSideChatActions.values()]) action.finish(false)
  }
  win.on('closed', () => {
    win = null
    inAppBrowser = null
    clearSubscribers()
  })
  win.on('focus', () => notifications?.closeAll())
  if (backgroundLaunch) {
    win.once('ready-to-show', () => {
      if (win && !win.isDestroyed()) win.showInactive()
    })
  }
  // File preview iframes also start loading. Only a new main document replaces the renderer.
  win.webContents.on('did-navigate', clearSubscribers)
  win.webContents.on('render-process-gone', clearSubscribers)

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow()
  if (win!.isMinimized()) win!.restore()
  if (windowShowMode() === 'inactive') {
    win!.showInactive()
    return
  }
  win!.show()
  win!.focus()
}

function activateAppWindow(): void {
  if (windowShowMode() === 'inactive') {
    showWindow()
    return
  }
  if (process.platform === 'darwin') app.focus({ steal: true })
  showWindow()
}

nativeTheme.on('updated', () => {
  win?.setBackgroundColor(windowBackground())
})

ipcMain.handle('core:approval-response', async (event, payload: unknown): Promise<ApprovalDelivery> => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
    return { ok: false, reason: 'unavailable' }
  }
  const parsed = approvalResponseSchema.safeParse(payload)
  if (!parsed.success) return { ok: false, reason: 'unavailable' }
  return localApprovals.respond(parsed.data.kind, parsed.data.key, parsed.data.result)
})

ipcMain.on('core:approval-listen', (event, kind: unknown) => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
      (kind !== 'permission' && kind !== 'elicitation')) return
  approvalSubscribers.add(kind)
  for (const request of pendingLocalApprovals.values()) {
    if (request.kind === kind) request.deliver()
  }
})

function openRequestedTask(): void {
  if (win && openTaskSubscribed && pendingOpenTask) {
    win.webContents.send('notifications:open-task', pendingOpenTask)
    pendingOpenTask = null
  }
}

ipcMain.on('notifications:listen-open-task', (event) => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
  openTaskSubscribed = true
  openRequestedTask()
})

const taskModelSource = z.object({ provider_id: z.string().nullable(), model_id: z.string().nullable() })

ipcMain.handle('core:request', async (event, method: string, params: unknown) => {
  assertBrowserSender(event)
  if (typeof method !== 'string' || method === 'agent.configure_local_clis' ||
      method === 'approval.respond' || method === 'permission.respond') throw new Error('INVALID_REQUEST')
  const client = core
  if (!client) throw new Error('core is not running')
  const input = params as { task_id?: unknown; agent?: unknown; project_id?: unknown } | null
  const taskId = typeof input?.task_id === 'string' ? input.task_id : null
  const scope = linkSenseAccountScope(linkSenseStatus())
  try {
    if (method === 'agent.list') {
      const refresh = !!params && typeof params === 'object' && 'rescan' in params && params.rescan === true
      const summary = await bindRuntimes(client, refresh)
      return localAgentList(await client.request('agent.list', {}), summary, missingBash)
    }
    const startsTurn = method === 'chat.send' || method === 'chat.edit' || method === 'chat.retry'
    if (method === 'agent.connect' || method === 'agent.select_model_source' || startsTurn) {
      if (missingBash) throw new Error('HARNESS_WINDOWS_BASH_REQUIRED')
      await bindRuntimes(client)
    }
    if (method === 'agent.select_model_source' || startsTurn) {
      // Reject an unavailable source before an edit or retry can rewind the transcript.
      const source = startsTurn
        ? taskModelSource.parse(await client.request('agent.model_source', { task_id: taskId, agent: localAgentIdSchema.parse(input?.agent) }))
        : sharedModelSelectionSchema.extend({
          task_id: z.string().min(1),
          agent: localAgentIdSchema,
          replace_unavailable: z.boolean().optional(),
        }).parse(params)
      await validateSharedModelSelection(capabilityDirs.dataDir, source.provider_id ?? undefined, source.model_id ?? undefined, currentServerProvider())
    }
    if (method === 'chat.send' && taskId && createdLocalDrafts.has(taskId)) {
      const agent = localAgentIdSchema.parse(input?.agent)
      await desktopHandoff?.enroll(taskId, agent).catch(() => {
        console.warn('[main] Unable to mark a new device handoff session')
      })
    }
    const removedProject = method === 'project.delete' && typeof input?.project_id === 'string'
      ? await client.request('task.list', { project_id: input.project_id }) as Task[]
      : []
    if (core !== client) throw new Error('core session changed')
    const result = await client.request(method, params)
    if (method === 'chat.send' && taskId) createdLocalDrafts.delete(taskId)
    if (method === 'task.create' && result && typeof (result as Task).id === 'string') {
      createdLocalDrafts.add((result as Task).id)
    }
    if (taskId) {
      if (method === 'chat.steer') desktopHandoff?.changed(taskId)
      if (startsTurn) {
        await desktopHandoff?.recordMessages(scope, taskId, result).catch(() => {
          console.warn('[main] Unable to record device handoff messages')
        })
      } else if (method === 'task.rename' && result && typeof (result as Task).title === 'string') {
        void desktopHandoff?.renameTask(scope, taskId, (result as Task).title).catch(() => {
          console.warn('[main] Unable to update device handoff title')
        })
      }
    }
    const deleted = method === 'task.delete' && taskId ? [taskId] : removedProject.map(task => task.id)
    for (const id of deleted) {
      createdLocalDrafts.delete(id)
      forgetArtifactGrants(id)
      void desktopHandoff?.removeTask(id).catch(() => {
        console.warn('[main] Unable to remove device handoff task')
      })
    }
    if (deleted.length) await Promise.all(deleted.map(async id => {
      await forgetHarnessCheckpoints(capabilityDirs.dataDir, id).catch(() => {
        console.warn('[main] Unable to remove task checkpoints')
      })
      await browserHost.forget(id)
      await inAppBrowser?.forget(localDesktopBrowserScope(id))
    }))
    if (method === 'chat.history') grantFromHistory(result)
    return result
  } catch (err) {
    // Errors crossing IPC lose their fields; flatten to a message string.
    if (err instanceof CoreError) throw new Error(`${err.message} (code ${err.code})`)
    throw err
  }
})

ipcMain.handle('dialog:pick-directory', async () => {
  const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
})

ipcMain.handle('dialog:pick-files', async (event, filesOnly?: unknown) => {
  assertBrowserSender(event)
  const opts: Electron.OpenDialogOptions = {
    properties: filesOnly === true ? ['openFile', 'multiSelections'] : ['openFile', 'openDirectory', 'multiSelections'],
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (r.canceled) return []
  await Promise.allSettled(r.filePaths.map(file => rememberAttachmentSelection(file)))
  return r.filePaths
})

ipcMain.handle('file:remember-selection', async (event, file: unknown) => {
  assertBrowserSender(event)
  await rememberAttachmentSelection(file)
})

ipcMain.handle('side-chat:ask', async (event, value: unknown): Promise<SideChatResult> => {
  assertBrowserSender(event)
  const input = sideChatRequestSchema.parse(value)
  if (sideChatRuns.has(input.requestId) || sideChatRuns.size >= 3) throw new Error('SIDE_CHAT_BUSY')
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)])
  sideChatRuns.set(input.requestId, controller)
  try {
    signal.throwIfAborted()
    const reply = await waitWithSignal(runSideChat(event.sender, input, signal), signal)
    return { state: 'done', reply }
  } catch (error) {
    // The first abort wins, even if a transport reports a different error during cleanup.
    if (signal.aborted && signal.reason === controller.signal.reason) return { state: 'stopped' }
    if (signal.reason?.name === 'TimeoutError' || (error instanceof Error && error.name === 'TimeoutError'))
      return { state: 'failed', errorCode: sideChatTimeoutCode }
    return { state: 'failed', message: describeFailureCause(error) }
  } finally {
    sideChatRuns.delete(input.requestId)
  }
})

async function runSideChat(sender: Electron.WebContents, input: SideChatRequest, signal: AbortSignal): Promise<string> {
  const report = (text: string) => {
    if (!signal.aborted && !sender.isDestroyed()) sender.send('side-chat:reply', { requestId: input.requestId, text })
  }
  let localToolHost: SideChatToolHost | null = null
  try {
    if (input.location === 'cloud') {
      const client = linkSenseCloud
      if (!client) throw new Error('SIDE_CHAT_UNAVAILABLE')
      return await withLinkSenseSession(() => client.askSideChat(input, signal, report))
    }
    if (!core) throw new Error('SIDE_CHAT_UNAVAILABLE')
    const client = core
    const { paths } = await runtimes.snapshot()
    if (requiresCli(input.agent) && !paths[input.agent]) throw new Error('SIDE_CHAT_UNAVAILABLE')
    const history = await client.request('chat.history', { task_id: input.taskId }, signal)
    const references = await sideChatReferences(input, (method, params) => client.request(method, params, signal))
    signal.throwIfAborted()
    if (client !== core) throw new Error('CORE_CHANGED')
    const cwd = path.join(runtimeHomePath(capabilityDirs.dataDir), 'side-chat')
    mkdirSync(cwd, { recursive: true, mode: 0o700 })
    const env = { ...inventoryEnv, LINKSENSE_CODEX_BIN: paths.codex, LINKSENSE_CLAUDE_BIN: paths.claude }
    const source = taskModelSource.parse(
      await client.request('agent.model_source', { task_id: input.taskId, agent: input.agent }, signal))
    const resolveModel = () => resolveSharedModelConfig(capabilityDirs.dataDir, input.agent,
      source.provider_id ?? undefined, localProviderGateway, currentServerProvider(), source.model_id ?? undefined)
    const { runLocalSideChat } = await import('./local-side-chat')
    localToolHost = new SideChatToolHost(text =>
      deliverSideChatToMain(sender, input.requestId, text, signal))
    await localToolHost.start()
    return await runLocalSideChat(input, history, cwd, env, resolveModel, signal, report, localToolHost.url(), references)
  } finally {
    await localToolHost?.close()
  }
}

ipcMain.handle('side-chat:stop', (event, requestId: unknown) => {
  assertBrowserSender(event)
  if (typeof requestId === 'string') sideChatRuns.get(requestId)?.abort()
})

ipcMain.handle('linksense:cloud:file-metadata', async (_event, filePath: unknown) =>
  cloudFileMetadata(filePath),
)

ipcMain.handle('diagram:save', async (_event, value: unknown) => {
  const options: Electron.SaveDialogOptions = {
    title: 'Save diagram',
    defaultPath: 'diagram.svg',
    filters: [{ name: 'SVG image', extensions: ['svg'] }],
  }
  return saveDiagramSvg(
    value,
    () => (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)),
    (filePath, data) => writeFile(filePath, data, 'utf8'),
  )
})

ipcMain.handle('image:save', async (_event, value: unknown) => {
  return saveImageAttachment(
    value,
    (image) => {
      const options: Electron.SaveDialogOptions = {
        title: 'Save image',
        defaultPath: image.suggestedName,
        filters: [{ name: 'Image', extensions: [image.extension] }],
      }
      return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
    },
    (filePath, data) => writeFile(filePath, data),
  )
})

ipcMain.handle('markdown:save', async (_event, value: unknown, suggestedName: unknown) => {
  return saveMarkdownFile(
    value,
    suggestedName,
    (name) => {
      const options: Electron.SaveDialogOptions = {
        title: 'Save Markdown',
        defaultPath: name,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      }
      return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
    },
    (filePath, data) => writeFile(filePath, data, 'utf8'),
  )
})

ipcMain.handle('table:save', async (_event, value: unknown, suggestedName: unknown) => {
  return saveTableFile(
    value,
    suggestedName,
    (name) => {
      const options: Electron.SaveDialogOptions = {
        title: 'Save table',
        defaultPath: name,
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      }
      return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
    },
    (filePath, data) => writeFile(filePath, data, 'utf8'),
  )
})

ipcMain.handle('shell:open-external', async (_event, value: unknown) => {
  if (typeof value !== 'string') throw new Error('Expected an HTTPS URL')
  const url = new URL(value)
  const instanceOrigin = linkSense?.status().origin ?? null
  const isLocalInstance =
    url.protocol === 'http:' &&
    instanceOrigin !== null &&
    url.origin === new URL(instanceOrigin).origin
  if (url.protocol !== 'https:' && !isLocalInstance) {
    throw new Error('Only HTTPS URLs or the signed-in LinkSense server can be opened')
  }
  await shell.openExternal(url.toString())
})

ipcMain.handle('in-app-browser:select', (event, scopeId: unknown) => {
  assertBrowserSender(event)
  return inAppBrowser?.select(scopeId) ?? null
})
ipcMain.handle('in-app-browser:state', (event, scopeId: unknown) => {
  assertBrowserSender(event)
  return inAppBrowser?.state(scopeId) ?? null
})
ipcMain.handle('in-app-browser:command', (event, input: unknown) => {
  assertBrowserSender(event)
  if (!inAppBrowser) throw new Error('Browser is unavailable')
  return inAppBrowser.handle(input)
})
ipcMain.on('in-app-browser:annotation-event', (event, input: unknown) => {
  if (!inAppBrowser?.accepts(event.sender)) return
  void inAppBrowser.receiveAnnotationEvent(event.sender, input).catch(() => undefined)
})
ipcMain.handle('in-app-browser:annotation-command', (event, input: unknown) => {
  assertBrowserSender(event)
  if (!inAppBrowser) throw new Error('Browser is unavailable')
  inAppBrowser.handleAnnotationCommand(input)
})

const requestFileContext: TaskContextRequest = (method, params) => {
  if (!core) throw new Error('Core is not running')
  return core.request(method, params)
}
const fileRoot = (task: unknown) => taskFileRoot(task, requestFileContext)
const fileSearchGeneration = new Map<number, number>()
const selectedAttachmentPaths = new Set<string>()
const attachmentFileReference = z.object({ path: z.string().min(1), attachment: z.literal(true) })

async function rememberAttachmentSelection(value: unknown): Promise<void> {
  const file = await resolveAttachmentPath(value)
  if (file) selectedAttachmentPaths.add(file)
}

async function attachmentPreviewTarget(
  root: string, value: unknown, confirmSelection: boolean,
): Promise<{ root: string; file: string; onlyFile?: string } | null> {
  const projectFile = await resolveProjectFile(root, { path: value })
  if (projectFile) return { root, file: projectFile.path }
  const file = await resolveAttachmentPath(value)
  if (!file) throw new Error('ATTACHMENT_FILE_UNAVAILABLE')
  if (!selectedAttachmentPaths.has(file)) {
    if (!confirmSelection) throw new Error('ATTACHMENT_FILE_UNAVAILABLE')
    const options: Electron.OpenDialogOptions = { defaultPath: file, properties: ['openFile'] }
    const chosen = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (chosen.canceled) return null
    if (await resolveAttachmentPath(chosen.filePaths[0]) !== file) throw new Error('ATTACHMENT_FILE_UNAVAILABLE')
    selectedAttachmentPaths.add(file)
  }
  return { root: path.dirname(file), file, onlyFile: file }
}

async function fileActionPath(task: unknown, reference: unknown): Promise<string> {
  const root = await fileRoot(task)
  const attachment = attachmentFileReference.safeParse(reference).data
  if (attachment) {
    const target = await attachmentPreviewTarget(root, attachment.path, false)
    if (target) return target.file
  }
  const file = await resolveProjectFile(root, reference)
  if (!file) throw new Error('File is not available in the active project')
  return file.path
}

ipcMain.handle('file:list-directory', (event, task: unknown, directory: unknown) => {
  assertBrowserSender(event)
  return listProjectDirectory(task, directory, requestFileContext)
})
ipcMain.handle('file:search', async (event, task: unknown, query: unknown) => {
  assertBrowserSender(event)
  const senderId = event.sender.id
  const generation = (fileSearchGeneration.get(senderId) ?? 0) + 1
  fileSearchGeneration.set(senderId, generation)
  try {
    return await searchProjectFiles(task, query, requestFileContext,
      () => generation !== fileSearchGeneration.get(senderId))
  } finally {
    if (fileSearchGeneration.get(senderId) === generation) fileSearchGeneration.delete(senderId)
  }
})

ipcMain.handle('file:resolve', async (_event, task: unknown, reference: unknown) =>
  resolveProjectFile(await fileRoot(task), reference),
)

ipcMain.handle('file:inspect', async (_event, task: unknown, reference: unknown) =>
  inspectProjectFilePreview(await fileRoot(task), reference),
)

ipcMain.handle('file:inspect-attachment', async (event, task: unknown, file: unknown) => {
  assertBrowserSender(event)
  const target = await attachmentPreviewTarget(await fileRoot(task), file, true)
  return target ? inspectProjectFilePreview(target.root, { path: target.file }, target.onlyFile) : null
})

ipcMain.handle('file:open', async (event, task: unknown, reference: unknown) => {
  assertBrowserSender(event)
  const error = await shell.openPath(await fileActionPath(task, reference))
  if (error) throw new Error(error)
})

ipcMain.handle('file:reveal', async (event, task: unknown, reference: unknown) => {
  assertBrowserSender(event)
  shell.showItemInFolder(await fileActionPath(task, reference))
})

ipcMain.handle('runtime:install', async (event, id: unknown) => {
  assertBrowserSender(event)
  const agent = localAgentIdSchema.parse(id)
  const result = await runtimes.install(agent, progress => win?.webContents.send('runtime:progress', progress))
  if (result.ok && core) await bindRuntimes(core)
  return result
})

ipcMain.handle('runtime:cancel', (event, id: unknown) => {
  assertBrowserSender(event)
  runtimes.cancel(localAgentIdSchema.parse(id))
})

ipcMain.handle('skills:commands', async (event, taskId: unknown, agent: unknown) => {
  assertBrowserSender(event)
  const selected = agent === null || agent === undefined ? null : localAgentIdSchema.parse(agent)
  const workspace = taskId == null ? null : await fileRoot(taskId)
  return listWorkspaceSkillCommands(capabilityDirs, selected, workspace)
})

ipcMain.handle('codex:capabilities', async (event, projectPath: unknown) => {
  assertBrowserSender(event)
  if (core) await bindRuntimes(core)
  return localCapabilities.list(typeof projectPath === 'string' && path.isAbsolute(projectPath) ? projectPath : null)
})

for (const channel of ['codex:capability-enabled', 'codex:capability-linked']) {
  ipcMain.handle(channel, async (event, id: unknown, value: unknown) => {
    assertBrowserSender(event)
    if (typeof id !== 'string' || id.length > 128 || typeof value !== 'boolean') throw new Error('INVALID_CAPABILITY')
    try {
      if (channel === 'codex:capability-enabled') await localCapabilities.setEnabled(id, value)
      else await localCapabilities.setLinked(id, value)
    } catch {
      throw new Error('CAPABILITY_UPDATE_FAILED')
    }
    // Reopen empty drafts only. In-flight turns keep their original permissions.
    for (const agent of localAgentIdSchema.options) {
      await core?.request('agent.refresh_model_drafts', { agent }).catch(() => {
        console.warn('[main] Unable to refresh draft capabilities')
      })
    }
  })
}

ipcMain.handle('model-providers:magpie', event => {
  assertBrowserSender(event)
  const config = process.env.XDG_CONFIG_HOME
  const root = config && path.isAbsolute(config) ? config : path.join(app.getPath('home'), '.config')
  return localMagpieUrl(path.join(root, 'magpie', 'settings.json'))
})

ipcMain.handle('model-providers:get', event => {
  assertBrowserSender(event)
  return providerSummary()
})

async function refreshProviderSessions(revoked: string[]): Promise<void> {
  for (const id of revoked) localProviderGateway?.revokeProvider(id)
  const client = core
  if (!client) return
  try {
    await Promise.all(localAgentIdSchema.options.map(agent => client.request('agent.refresh_model_drafts', { agent, revoked })))
  } catch {
    console.warn('[main] Unable to refresh model choices')
  }
}

let savingProviders = false
ipcMain.handle('model-providers:save', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (savingProviders) throw new Error('MODEL_PROVIDER_SAVE_BUSY')
  savingProviders = true
  try {
    const dataDir = app.getPath('userData')
    const previous = loadModelProviderSettings(dataDir)
    const next = applyModelProviderInput(previous, input)
    if (next.activeId && next.activeId !== previous.activeId &&
        !next.providers.some(item => item.id === next.activeId) && next.activeId !== currentServerProvider()?.id)
      throw new Error('MODEL_PROVIDER_INCOMPATIBLE')
    const revoked = changedProviderIds(previous, next)
    await saveModelProviderSettings(dataDir, next)
    if (!isDeepStrictEqual(previous, next)) await refreshProviderSessions(revoked)
    const summary = providerSummary()
    if (win && !win.isDestroyed()) win.webContents.send('core:notification', { method: 'model.providers.changed', params: summary })
    return summary
  } finally {
    savingProviders = false
  }
})

// Only this window's provider editor can start a listing. A superseded query may
// still be reading credentials when the user changes the endpoint.
let catalogRequest: AbortController | undefined
ipcMain.handle('model-providers:discover', async (event, input: unknown) => {
  assertBrowserSender(event)
  catalogRequest?.abort()
  const request = new AbortController()
  catalogRequest = request
  try {
    return await discoverModelProviderModels(app.getPath('userData'), input, fetch, request.signal)
  } finally {
    if (catalogRequest === request) catalogRequest = undefined
  }
})

ipcMain.handle('model-providers:probe', (event, input: unknown) => {
  assertBrowserSender(event)
  return probeModelProvider(app.getPath('userData'), input)
})

ipcMain.handle('app:notification-preferences', event => {
  assertBrowserSender(event)
  return notificationPreferences
})

const attentionBadgeSchema = z.number().int().min(0).max(999)

ipcMain.handle('app:attention-badge', (event, count: unknown) => {
  assertBrowserSender(event)
  const value = attentionBadgeSchema.parse(count)
  if (process.platform === 'darwin' || process.platform === 'linux') app.setBadgeCount(value)
  return value
})

ipcMain.handle('session-recovery:status', event => {
  assertBrowserSender(event)
  return sessionRecovery?.snapshot() ?? null
})

const sessionRecoveryAcknowledgeSchema = z.union([
  z.undefined(),
  z.string().trim().min(1).max(128),
])

ipcMain.handle('session-recovery:acknowledge', (event, taskId: unknown) => {
  assertBrowserSender(event)
  const parsed = sessionRecoveryAcknowledgeSchema.parse(taskId)
  return sessionRecovery?.acknowledge(parsed === undefined ? null : [parsed]) ?? null
})

const sessionRecoverySelectionSchema = z.strictObject({
  taskId: z.string().trim().min(1).max(128).nullable(),
  projectId: z.string().trim().min(1).max(128).nullable(),
})

ipcMain.handle('session-recovery:select', (event, input: unknown) => {
  assertBrowserSender(event)
  const parsed = sessionRecoverySelectionSchema.parse(input)
  sessionRecovery?.selection(parsed.taskId, parsed.projectId)
})

const agentSessionHistorySourceSchema = z.enum(['codex', 'claude'])
const agentSessionImportSchema = z.strictObject({
  filePath: z.string().min(1).max(4096),
  agent: agentSessionHistorySourceSchema,
})

ipcMain.handle('session-history:scan', async event => {
  assertBrowserSender(event)
  return scanAgentSessionHistory()
})

ipcMain.handle('session-history:import', async (event, input: unknown) => {
  assertBrowserSender(event)
  const parsed = agentSessionImportSchema.parse(input)
  const client = core
  if (!client) throw new Error('core is not running')
  const session = await loadSessionForImport(parsed.agent, parsed.filePath)
  const projects = await client.request('project.list', {}) as Project[]
  let project: Project | null = null
  if (session.cwd) {
    const resolvedCwd = path.resolve(session.cwd)
    project = projects.find(candidate => path.resolve(candidate.path) === resolvedCwd) ?? null
    if (!project) {
      try {
        if (statSync(session.cwd).isDirectory()) {
          project = await client.request('project.create', {
            name: path.basename(session.cwd) || session.cwd,
            path: session.cwd,
          }) as Project
        }
      } catch {
        // A removed working directory still lets the transcript import as a projectless task.
      }
    }
  }
  const task = await client.request('task.import_history', {
    project_id: project?.id ?? null,
    title: session.title,
    agent: session.agent,
    messages: session.messages.map(message => ({
      role: message.role,
      text: message.text,
      created_at: message.created_at,
    })),
  }) as Task
  return { task, project }
})

ipcMain.handle('app:notification-preferences:set', (event, input: unknown) => {
  assertBrowserSender(event)
  const { kind, enabled } = notificationPreferenceUpdate.parse(input)
  const next = { ...notificationPreferences, [kind]: enabled }
  saveNotificationPreferences(app.getPath('userData'), next)
  notificationPreferences = next
  return next
})

ipcMain.handle('app:tray-enabled', event => {
  assertBrowserSender(event)
  return trayEnabled
})

ipcMain.handle('app:tray-enabled:set', (event, input: unknown) => {
  assertBrowserSender(event)
  const { enabled } = trayPreferenceUpdate.parse(input)
  saveTrayEnabled(app.getPath('userData'), enabled)
  trayEnabled = enabled
  desktopShell?.setTrayEnabled(enabled)
  return enabled
})

ipcMain.handle('app:version', () => app.getVersion())
ipcMain.handle('app:check-update', () => checkForUpdate(app.getVersion()))

const updateVersion = z.string().trim().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u)

async function verifyDmgFile(filePath: string): Promise<boolean> {
  try {
    await promisify(execFile)('hdiutil', ['verify', '-quiet', filePath], { timeout: 120_000 })
    return true
  } catch {
    return false
  }
}

async function downloadUpdate(versionInput: unknown): Promise<UpdateDownloadResult> {
  const parsed = updateVersion.safeParse(versionInput)
  if (!parsed.success || process.platform !== 'darwin' || process.arch !== 'arm64') {
    return { ok: false, error: 'UPDATE_NOT_AVAILABLE' }
  }
  const update = await checkForUpdate(app.getVersion())
  if (update.error) return { ok: false, error: 'UPDATE_CHECK_FAILED' }
  if (!update.available || !update.latestVersion || !update.asset || update.latestVersion !== parsed.data) {
    return { ok: false, error: 'UPDATE_NOT_AVAILABLE' }
  }
  const targetWindow = BrowserWindow.getAllWindows().find(window => !window.isDestroyed())
  let lastProgress = 0
  try {
    const version = update.latestVersion
    const downloaded = await downloadUpdateDmg({
      version,
      asset: update.asset,
      destinationDir: app.getPath('downloads'),
      onProgress: (received, total) => {
        const now = Date.now()
        if (received < total && now - lastProgress < 100) return
        lastProgress = now
        const progress: UpdateDownloadProgress = { version, received, total }
        if (!targetWindow || targetWindow.isDestroyed()) return
        try {
          targetWindow.webContents.send('app:update-download-progress', progress)
        } catch {
          // The window may close while the download finishes; the DMG still opens independently.
        }
      },
      verifyDmg: verifyDmgFile,
    })
    const openError = await shell.openPath(downloaded.filePath)
    if (openError) return { ok: false, error: 'UPDATE_OPEN_FAILED' }
    return {
      ok: true,
      version,
      fileName: path.basename(downloaded.filePath),
      size: downloaded.size,
      opened: true,
    }
  } catch (error) {
    if (error instanceof UpdateDownloadError) return { ok: false, error: error.code }
    return { ok: false, error: 'UPDATE_DOWNLOAD_FAILED' }
  }
}

ipcMain.handle('app:download-update', (_event, version: unknown) => downloadUpdate(version))

ipcMain.handle('linksense:inspect-instance', async (_event, origin: unknown) => {
  if (typeof origin !== 'string') throw new Error('Invalid LinkSense server URL')
  return inspectLinkSenseInstance(origin, fetch, app.getVersion())
})

ipcMain.handle('linksense:status', () => linkSenseStatus())

ipcMain.handle('linksense:running-message-action', async (event, action: unknown, scope: unknown) => {
  assertBrowserSender(event)
  if (!linkSense || typeof scope !== 'string' || !scope) throw new Error('LinkSense is not signed in')
  await withLinkSenseSession(() => linkSense!.setRunningMessageAction(action, scope))
  broadcastLinkSenseStatus()
  return linkSenseStatus()
})

ipcMain.handle('linksense:settings:leave', event => {
  assertBrowserSender(event)
  return win && linkSenseEditor ? linkSenseEditor.canLeaveSettings(win) : false
})

ipcMain.handle('linksense:editor', (event, command: unknown) => {
  assertBrowserSender(event)
  const editor = linkSenseEditor
  if (!editor || !win) throw new Error('LinkSense editor is unavailable')
  const parent = win
  return withLinkSenseSession(() => editor.handle(command, parent))
})

ipcMain.handle('linksense:handoff:status', (event, taskId: unknown) => {
  assertBrowserSender(event)
  return desktopHandoff?.state(taskId) ?? { enabled: false, connected: false, deviceName: null }
})

ipcMain.handle('linksense:handoff:agents', (event, agents: unknown) => {
  assertBrowserSender(event)
  desktopHandoff?.setAvailableAgents(localAgentIdSchema.array().max(localAgentIdSchema.options.length).parse(agents))
})

ipcMain.handle('linksense:handoff:set-enabled', (event, enabled: unknown) => {
  assertBrowserSender(event)
  const handoff = desktopHandoff
  if (!handoff || typeof enabled !== 'boolean') throw new Error('Invalid handoff request')
  return withLinkSenseSession(() => handoff.setEnabled(enabled, hostname().trim().slice(0, 120) || 'LinkSense'))
})

ipcMain.handle('linksense:login', async (_event, origin: unknown) => {
  if (typeof origin !== 'string') throw new Error('Invalid LinkSense server URL')
  if (!linkSense) throw new Error('LinkSense client is not ready')
  linkSenseEditor?.close()
  await desktopHandoff?.setAccount(null)
  let state
  try {
    state = await linkSense.login(origin)
  } catch (error) {
    broadcastLinkSenseStatus()
    throw error
  }
  await refreshServerModel()
  broadcastLinkSenseStatus()
  return state
})

ipcMain.handle('linksense:logout', async () => {
  linkSenseEditor?.close()
  if (!linkSense) return
  stopLinkSenseCloudEvents()
  await desktopHandoff?.setAccount(null)
  setServerCatalog(null)
  await linkSense.logout()
  broadcastLinkSenseStatus()
})

ipcMain.handle('linksense:bootstrap', async event => {
  assertBrowserSender(event)
  if (!linkSense) throw new Error('LinkSense client is not ready')
  const previous = linkSense.status().bootstrap
  const state = await linkSense.bootstrap()
  if (!isDeepStrictEqual(state, previous)) broadcastLinkSenseStatus()
  return state
})

ipcMain.handle('linksense:server-model', async (event) => {
  assertBrowserSender(event)
  if (!linkSense?.status().signedIn) return null
  return withLinkSenseSession(refreshServerModel)
})

ipcMain.handle('linksense:applications:list', (event, scope: unknown) => {
  assertBrowserSender(event)
  const applications = linkSenseApplications
  if (!applications) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => applications.list(scope))
})

ipcMain.handle('linksense:applications:start', (event, scope: unknown, applicationId: unknown) => {
  assertBrowserSender(event)
  const applications = linkSenseApplications
  if (!applications) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => applications.start(scope, applicationId))
})

ipcMain.handle('linksense:capabilities:list', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCapabilities) throw new Error('LinkSense client is not ready')
  if (!input || typeof input !== 'object') throw new Error('Invalid capability query')
  const value = input as Record<string, unknown>
  if (value.view !== 'available' && value.view !== 'managed') {
    throw new Error('Invalid capability view')
  }
  if (value.type !== undefined && value.type !== 'plugin' && value.type !== 'skill') {
    throw new Error('Invalid capability type')
  }
  if (value.search !== undefined && typeof value.search !== 'string') {
    throw new Error('Invalid capability search')
  }
  const query: LinkSenseCapabilityListInput = {
    view: value.view,
    ...(value.type ? { type: value.type } : {}),
    ...(value.search ? { search: value.search } : {}),
  }
  return withLinkSenseSession(() => linkSenseCapabilities!.listCapabilities(query))
})

ipcMain.handle('linksense:capabilities:marketplace', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCapabilities) throw new Error('LinkSense client is not ready')
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  if (value.type !== undefined && value.type !== 'plugin' && value.type !== 'skill') {
    throw new Error('Invalid capability type')
  }
  if (value.search !== undefined && typeof value.search !== 'string') {
    throw new Error('Invalid capability search')
  }
  const query: LinkSenseMarketplaceListInput = {
    ...(value.type ? { type: value.type } : {}),
    ...(value.search ? { search: value.search } : {}),
  }
  return withLinkSenseSession(() => linkSenseCapabilities!.listMarketplace(query))
})

ipcMain.handle('linksense:capabilities:install', async (event, listingId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCapabilities) throw new Error('LinkSense client is not ready')
  if (typeof listingId !== 'string' || !listingId) throw new Error('Invalid marketplace listing')
  return withLinkSenseSession(() => linkSenseCapabilities!.install(listingId))
})

ipcMain.handle('linksense:capabilities:update', async (event, listingId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCapabilities) throw new Error('LinkSense client is not ready')
  if (typeof listingId !== 'string' || !listingId) throw new Error('Invalid marketplace listing')
  return withLinkSenseSession(() => linkSenseCapabilities!.update(listingId))
})

ipcMain.handle(
  'linksense:capabilities:preference',
  async (event, capabilityId: unknown, enabled: unknown) => {
    assertBrowserSender(event)
    if (!linkSenseCapabilities) throw new Error('LinkSense client is not ready')
    if (typeof capabilityId !== 'string' || !capabilityId) throw new Error('Invalid capability')
    if (typeof enabled !== 'boolean') throw new Error('Invalid capability preference')
    await withLinkSenseSession(() =>
      linkSenseCapabilities!.setPreference(capabilityId, enabled),
    )
    return {}
  },
)

ipcMain.handle('linksense:capabilities:remove', async (event, capabilityId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCapabilities) throw new Error('LinkSense client is not ready')
  if (typeof capabilityId !== 'string' || !capabilityId) throw new Error('Invalid capability')
  await withLinkSenseSession(() => linkSenseCapabilities!.remove(capabilityId))
  return {}
})

ipcMain.handle('linksense:sites:list', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseSites) throw new Error('LinkSense client is not ready')
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  if (value.search !== undefined && typeof value.search !== 'string') {
    throw new Error('Invalid site search')
  }
  if (
    value.status !== undefined &&
    value.status !== 'published' &&
    value.status !== 'disabled'
  ) {
    throw new Error('Invalid site status')
  }
  if (
    value.limit !== undefined &&
    (typeof value.limit !== 'number' || !Number.isInteger(value.limit) || value.limit < 1)
  ) {
    throw new Error('Invalid site page size')
  }
  const query: LinkSenseSiteListInput = {
    ...(typeof value.search === 'string' ? { search: value.search } : {}),
    ...(value.status === 'published' || value.status === 'disabled'
      ? { status: value.status }
      : {}),
    ...(typeof value.limit === 'number' ? { limit: value.limit } : {}),
  }
  return withLinkSenseSession(() => linkSenseSites!.list(query))
})

ipcMain.handle(
  'linksense:sites:status',
  async (event, siteId: unknown, status: unknown) => {
    assertBrowserSender(event)
    if (!linkSenseSites) throw new Error('LinkSense client is not ready')
    if (typeof siteId !== 'string' || !siteId) throw new Error('Invalid site')
    if (status !== 'published' && status !== 'disabled') throw new Error('Invalid site status')
    await withLinkSenseSession(() => linkSenseSites!.setStatus(siteId, status))
    return {}
  },
)

ipcMain.handle('linksense:sites:remove', async (event, siteId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseSites) throw new Error('LinkSense client is not ready')
  if (typeof siteId !== 'string' || !siteId) throw new Error('Invalid site')
  await withLinkSenseSession(() => linkSenseSites!.remove(siteId))
  return {}
})

ipcMain.handle('linksense:automations:list', async (event) => {
  assertBrowserSender(event)
  if (!linkSenseAutomations) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => linkSenseAutomations!.list())
})

ipcMain.handle(
  'linksense:automations:status',
  async (event, automationId: unknown, status: unknown) => {
    assertBrowserSender(event)
    if (!linkSenseAutomations) throw new Error('LinkSense client is not ready')
    if (typeof automationId !== 'string' || !automationId) {
      throw new Error('Invalid automation')
    }
    if (status !== 'active' && status !== 'paused') {
      throw new Error('Invalid automation status')
    }
    await withLinkSenseSession(() =>
      linkSenseAutomations!.setStatus(automationId, status),
    )
    return {}
  },
)

ipcMain.handle('linksense:automations:run', async (event, automationId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseAutomations) throw new Error('LinkSense client is not ready')
  if (typeof automationId !== 'string' || !automationId) {
    throw new Error('Invalid automation')
  }
  await withLinkSenseSession(() => linkSenseAutomations!.runNow(automationId))
  return {}
})

ipcMain.handle('linksense:automations:remove', async (event, automationId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseAutomations) throw new Error('LinkSense client is not ready')
  if (typeof automationId !== 'string' || !automationId) {
    throw new Error('Invalid automation')
  }
  await withLinkSenseSession(() => linkSenseAutomations!.remove(automationId))
  return {}
})

ipcMain.handle('linksense:knowledge:list', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseKnowledge) throw new Error('LinkSense client is not ready')
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  if (
    value.scope !== undefined &&
    value.scope !== 'all' &&
    value.scope !== 'owned' &&
    value.scope !== 'shared'
  ) {
    throw new Error('Invalid knowledge scope')
  }
  if (
    value.lifecycleStatus !== undefined &&
    value.lifecycleStatus !== 'all' &&
    value.lifecycleStatus !== 'active' &&
    value.lifecycleStatus !== 'archived'
  ) {
    throw new Error('Invalid knowledge lifecycle')
  }
  if (value.search !== undefined && typeof value.search !== 'string') {
    throw new Error('Invalid knowledge search')
  }
  if (
    value.limit !== undefined &&
    (typeof value.limit !== 'number' || !Number.isInteger(value.limit) || value.limit < 1)
  ) {
    throw new Error('Invalid knowledge page size')
  }
  const query: LinkSenseKnowledgeListInput = {
    ...(typeof value.cursor === 'string' ? { cursor: value.cursor } : {}),
    ...(value.scope === 'all' || value.scope === 'owned' || value.scope === 'shared'
      ? { scope: value.scope }
      : {}),
    ...(value.lifecycleStatus === 'all' ||
    value.lifecycleStatus === 'active' ||
    value.lifecycleStatus === 'archived'
      ? { lifecycleStatus: value.lifecycleStatus }
      : {}),
    ...(typeof value.search === 'string' ? { search: value.search } : {}),
    ...(typeof value.limit === 'number' ? { limit: value.limit } : {}),
  }
  return withLinkSenseSession(() => linkSenseKnowledge!.list(query))
})

ipcMain.handle('linksense:knowledge:get', async (event, id: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseKnowledge || typeof id !== 'string') throw new Error('Invalid knowledge base')
  return withLinkSenseSession(() => linkSenseKnowledge!.get(id))
})

ipcMain.handle('linksense:knowledge:search-available', async event => {
  assertBrowserSender(event)
  if (!linkSenseKnowledge) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => linkSenseKnowledge!.searchAvailable())
})

ipcMain.handle(
  'linksense:knowledge:archive',
  async (event, knowledgeBaseId: unknown) => {
    assertBrowserSender(event)
    if (!linkSenseKnowledge) throw new Error('LinkSense client is not ready')
    if (typeof knowledgeBaseId !== 'string' || !knowledgeBaseId) {
      throw new Error('Invalid knowledge base')
    }
    await withLinkSenseSession(() => linkSenseKnowledge!.archive(knowledgeBaseId))
    return {}
  },
)

ipcMain.handle(
  'linksense:knowledge:restore',
  async (event, knowledgeBaseId: unknown) => {
    assertBrowserSender(event)
    if (!linkSenseKnowledge) throw new Error('LinkSense client is not ready')
    if (typeof knowledgeBaseId !== 'string' || !knowledgeBaseId) {
      throw new Error('Invalid knowledge base')
    }
    await withLinkSenseSession(() => linkSenseKnowledge!.restore(knowledgeBaseId))
    return {}
  },
)

ipcMain.handle(
  'linksense:knowledge:remove',
  async (event, knowledgeBaseId: unknown) => {
    assertBrowserSender(event)
    if (!linkSenseKnowledge) throw new Error('LinkSense client is not ready')
    if (typeof knowledgeBaseId !== 'string' || !knowledgeBaseId) {
      throw new Error('Invalid knowledge base')
    }
    await withLinkSenseSession(() => linkSenseKnowledge!.remove(knowledgeBaseId))
    return {}
  },
)

ipcMain.handle('linksense:cloud:list', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  if (value.cursor !== undefined && typeof value.cursor !== 'string') {
    throw new Error('Invalid conversation cursor')
  }
  if (value.search !== undefined && typeof value.search !== 'string') {
    throw new Error('Invalid conversation search')
  }
  if (value.limit !== undefined && typeof value.limit !== 'number') {
    throw new Error('Invalid conversation page size')
  }
  const cursor = typeof value.cursor === 'string' ? value.cursor : undefined
  const search = typeof value.search === 'string' ? value.search : undefined
  const limit = typeof value.limit === 'number' ? value.limit : undefined
  return withLinkSenseSession(() =>
    linkSenseCloud!.list({
      ...(cursor ? { cursor } : {}),
      ...(search ? { search } : {}),
      ...(limit ? { limit } : {}),
    }),
  )
})

ipcMain.handle('linksense:cloud:create', async (event, accountScope: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof accountScope !== 'string' || !accountScope) throw new Error('Invalid cloud session')
  return withLinkSenseSession(() => linkSenseCloud!.create(accountScope))
})

ipcMain.handle('linksense:cloud:mark-read', (event, conversationId: unknown, accountScope: unknown) => {
  assertBrowserSender(event)
  const client = linkSenseCloud
  if (!client) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => client.markRead(conversationId, accountScope))
})

ipcMain.handle('linksense:cloud:rename', (event, conversationId: unknown, title: unknown, accountScope: unknown) => {
  assertBrowserSender(event)
  const client = linkSenseCloud
  if (!client) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => client.rename(conversationId, title, accountScope))
})

ipcMain.handle('linksense:cloud:set-pinned', (event, conversationId: unknown, pinned: unknown, accountScope: unknown) => {
  assertBrowserSender(event)
  const client = linkSenseCloud
  if (!client) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => client.setPinned(conversationId, pinned, accountScope))
})

ipcMain.handle('linksense:cloud:get', async (event, conversationId: unknown, accountScope?: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof conversationId !== 'string' || (accountScope !== undefined && (typeof accountScope !== 'string' || !accountScope))) {
    throw new Error('Invalid cloud session')
  }
  return withLinkSenseSession(() => linkSenseCloud!.get(conversationId, accountScope, AbortSignal.timeout(15_000)))
})

ipcMain.handle('linksense:cloud:export-history', (event, conversationId: unknown, accountScope: unknown) => {
  assertBrowserSender(event)
  const client = linkSenseCloud
  if (!client || typeof conversationId !== 'string' || typeof accountScope !== 'string' || !accountScope) {
    throw new Error('Invalid cloud session')
  }
  return withLinkSenseSession(() => client.exportHistory(conversationId, accountScope))
})

ipcMain.handle('linksense:cloud:session-stats', (event, conversationId: unknown, accountScope: unknown) => {
  assertBrowserSender(event)
  const client = linkSenseCloud
  if (!client || typeof conversationId !== 'string' || typeof accountScope !== 'string' || !accountScope) {
    throw new Error('Invalid cloud session')
  }
  return withLinkSenseSession(() => client.sessionStats(conversationId, accountScope))
})

ipcMain.handle('linksense:cloud:model-preference', (event, target: unknown) => {
  assertBrowserSender(event)
  const models = linkSenseModels
  if (!models) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => models.cloudPreference(target))
})

ipcMain.handle('linksense:cloud:model-preference:set', async (event, input: unknown) => {
  assertBrowserSender(event)
  const models = linkSenseModels
  if (!models) throw new Error('LinkSense client is not ready')
  const scope = linkSenseAccountScope(linkSenseStatus())
  const result = await withLinkSenseSession(() => models.setCloudPreference(input))
  // A cloud preference change updates the managed catalog without changing the local default provider.
  if (result.ok && result.preference.selected_model && scope && linkSenseAccountScope(linkSenseStatus()) === scope) {
    setServerCatalog(scope, { model: result.preference.selected_model, models: serverModelChoices(result.preference) })
  }
  return result
})

ipcMain.handle('linksense:cloud:upload-attachment', async (
  event,
  conversationId: unknown,
  filePath: unknown,
  accountScope: unknown,
) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof conversationId !== 'string' || typeof accountScope !== 'string' || !accountScope) {
    throw new Error('Invalid cloud session')
  }
  return withLinkSenseSession(() =>
    uploadCloudFile(linkSenseCloud!, conversationId, filePath, accountScope),
  )
})

ipcMain.handle('linksense:cloud:upload-pasted-image', async (event, id: unknown, scope: unknown, mime: unknown, bytes: unknown) => {
  assertBrowserSender(event)
  const ext = typeof mime === 'string' ? pastedImageExtension(mime) : undefined
  const client = linkSenseCloud
  if (!client || typeof id !== 'string' || typeof scope !== 'string' || !scope || typeof mime !== 'string' || !ext ||
      !(bytes instanceof ArrayBuffer) || bytes.byteLength === 0 || bytes.byteLength > pastedImageLimit) {
    throw new Error('INVALID_PASTED_IMAGE')
  }
  return withLinkSenseSession(() => client.uploadAttachment(id,
    `image-${randomUUID().slice(0, 8)}.${ext}`, new Blob([bytes], { type: mime }), scope))
})

ipcMain.handle('linksense:cloud:remove-attachment', async (
  event,
  conversationId: unknown,
  fileId: unknown,
  accountScope: unknown,
) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof conversationId !== 'string' || typeof fileId !== 'string' || typeof accountScope !== 'string' || !accountScope) {
    throw new Error('Invalid cloud attachment')
  }
  await withLinkSenseSession(() =>
    linkSenseCloud!.deleteAttachment(conversationId, fileId, accountScope),
  )
})

ipcMain.handle('linksense:cloud:inspect-file', async (event, value: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  const file = parseFileReference(value)
  return withLinkSenseSession(() =>
    inspectCloudFile(
      linkSenseCloud!,
      path.join(app.getPath('userData'), 'cloud-preview'),
      file,
    ),
  )
})

ipcMain.handle('linksense:cloud:save-file', async (event, value: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  const file = parseFileReference(value)
  const options: Electron.SaveDialogOptions = {
    title: 'Save cloud file',
    defaultPath: path.join(app.getPath('downloads'), path.basename(file.filename)),
  }
  const result = win
    ? await dialog.showSaveDialog(win, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return false
  await withLinkSenseSession(() =>
    downloadCloudFile(linkSenseCloud!, file, result.filePath!),
  )
  return true
})

ipcMain.handle('linksense:cloud:send', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  const { conversationId, text, ...options } = cloudSendInputSchema.parse(input)
  return withLinkSenseSession(() => linkSenseCloud!.send(conversationId, text, options))
})

ipcMain.handle('linksense:cloud:steer', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  await withLinkSenseSession(() => linkSenseCloud!.steer(input))
})

ipcMain.handle('linksense:cloud:queue', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  await withLinkSenseSession(() => linkSenseCloud!.queue(input))
})

ipcMain.handle('linksense:cloud:queue-action', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  return withLinkSenseSession(() => linkSenseCloud!.queueAction(input))
})

ipcMain.handle('linksense:cloud:interrupt', async (event, conversationId: unknown, turnId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof conversationId !== 'string' || typeof turnId !== 'string') {
    throw new Error('Invalid conversation turn')
  }
  await withLinkSenseSession(() => linkSenseCloud!.interrupt(conversationId, turnId))
})

ipcMain.handle('linksense:cloud:respond-input', async (
  event,
  conversationId: unknown,
  requestId: unknown,
  response: unknown,
) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof conversationId !== 'string' || typeof requestId !== 'string') {
    throw new Error('Invalid user input request')
  }
  if (!response || typeof response !== 'object') {
    throw new Error('Invalid user input response')
  }
  await withLinkSenseSession(() =>
    linkSenseCloud!.respondToUserInput(
      conversationId,
      requestId,
      response as import('@linksense/shared').ConversationUserInputResponse,
    ),
  )
})

ipcMain.handle('linksense:cloud:review-plan', async (event, input: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (!input || typeof input !== 'object') throw new Error('Invalid plan review')
  const value = input as Record<string, unknown>
  if (typeof value.conversationId !== 'string' || typeof value.reviewId !== 'string') {
    throw new Error('Invalid plan review')
  }
  if (
    value.action !== 'implement' &&
    value.action !== 'revise' &&
    value.action !== 'skip' &&
    value.action !== 'exit'
  ) {
    throw new Error('Invalid plan review action')
  }
  if (value.feedback !== undefined && typeof value.feedback !== 'string') {
    throw new Error('Invalid plan review feedback')
  }
  if (
    value.idempotencyKey !== undefined &&
    (typeof value.idempotencyKey !== 'string' || value.idempotencyKey.length > 120)
  ) {
    throw new Error('Invalid plan review idempotency key')
  }
  await withLinkSenseSession(() =>
    linkSenseCloud!.reviewPlan({
      conversationId: value.conversationId as string,
      reviewId: value.reviewId as string,
      action: value.action as 'implement' | 'revise' | 'skip' | 'exit',
      ...(typeof value.feedback === 'string' ? { feedback: value.feedback } : {}),
      ...(typeof value.idempotencyKey === 'string'
        ? { idempotencyKey: value.idempotencyKey }
        : {}),
    }),
  )
})

ipcMain.handle('linksense:cloud:start-events', async (event, conversationId: unknown, lastEventId: unknown) => {
  assertBrowserSender(event)
  if (!linkSenseCloud) throw new Error('LinkSense client is not ready')
  if (typeof conversationId !== 'string') throw new Error('Invalid conversation')
  if (lastEventId !== null && typeof lastEventId !== 'string') {
    throw new Error('Invalid event cursor')
  }
  if (typeof lastEventId === 'string' && lastEventId.length > 160) {
    throw new Error('Invalid event cursor')
  }
  stopLinkSenseCloudEvents()
  const generation = ++cloudStreamGeneration
  const controller = new AbortController()
  cloudStream = { conversationId, controller, generation }
  const sendState = (
    state: 'connected' | 'reconnecting' | 'stopped',
    error: string | null,
  ) => {
    if (generation !== cloudStreamGeneration) return
    win?.webContents.send('linksense:cloud-stream-state', {
      conversationId,
      state,
      error: error && describeFailureCause(error),
    })
  }
  void linkSenseCloud.stream(
    conversationId,
    typeof lastEventId === 'string' ? lastEventId : null,
    controller.signal,
    cloudEvent => {
      if (generation !== cloudStreamGeneration) return
      win?.webContents.send('linksense:cloud-event', { conversationId, event: cloudEvent })
    },
    sendState,
  ).catch(error => {
    if (generation !== cloudStreamGeneration) return
    if (error instanceof LinkSenseSessionExpiredError) {
      stopLinkSenseCloudEvents()
      broadcastLinkSenseStatus()
      sendState('stopped', 'LinkSense session expired')
      return
    }
    sendState('stopped', error instanceof Error ? error.message : String(error))
  })
})

ipcMain.handle('linksense:cloud:stop-events', async (event) => {
  assertBrowserSender(event)
  stopLinkSenseCloudEvents()
})

ipcMain.handle('artifact:inspect', async (_event, task: unknown, artifact: unknown) =>
  inspectArtifact(task, await fileRoot(task), artifact),
)

ipcMain.handle('artifact:open', async (_event, task: unknown, file: unknown) => {
  const error = await shell.openPath(resolveArtifactPath(task, await fileRoot(task), file))
  if (error) throw new Error(error)
})

ipcMain.handle('artifact:reveal', async (_event, task: unknown, file: unknown) => {
  shell.showItemInFolder(resolveArtifactPath(task, await fileRoot(task), file))
})

ipcMain.handle('theme:set', (_event, value: unknown) => {
  if (value !== 'system' && value !== 'light' && value !== 'dark') {
    throw new Error('Invalid theme preference')
  }
  nativeTheme.themeSource = value
})

app.whenReady().then(async () => {
  const loginPath = shellPath()
  if (process.defaultApp) {
    const entry = process.argv[1]
    if (entry) {
      app.setAsDefaultProtocolClient('linksense-desktop', process.execPath, [
        path.resolve(entry),
      ])
    }
  } else if (process.platform !== 'win32') {
    // NSIS registers the quoted callback at installation and removes only its own handler.
    app.setAsDefaultProtocolClient('linksense-desktop')
  }

  const device = browserHost.device
  if (powerMonitor.getSystemIdleState(1) === 'locked') device.block('lock')
  powerMonitor.on('lock-screen', () => device.block('lock'))
  powerMonitor.on('unlock-screen', () => device.unblock('lock'))
  powerMonitor.on('suspend', () => {
    device.block('suspend')
    desktopHandoff?.disconnect()
  })
  powerMonitor.on('resume', () => {
    if (powerMonitor.getSystemIdleState(1) === 'locked') device.block('lock')
    device.unblock('suspend')
    desktopHandoff?.coreChanged()
  })
  await browserHost.start()
  void pruneCloudPreviewCache(
    path.join(app.getPath('userData'), 'cloud-preview'),
  ).catch(error => console.error('[main] Cloud preview cleanup failed:', error))
  installArtifactProtocol()
  installProjectFileProtocol()
  linkSense = new LinkSenseAuthClient(
    new LinkSenseSessionStore(app.getPath('userData')),
    {
      openExternal: (url) => shell.openExternal(url),
      appVersion: app.getVersion(),
    },
  )
  try {
    localModelRelay = await startLocalModelRelay({
      accountScope: () => linkSenseAccountScope(linkSenseStatus()),
      authorizedRequest: (pathname, init, scope) => {
        if (!linkSense) throw new Error('LinkSense is not ready')
        return linkSense.authorizedRequest(pathname, init, scope)
      },
      requestWithBearer: (pathname, bearer, init) => {
        if (!linkSense) throw new Error('LinkSense is not ready')
        return linkSense.requestWithBearer(pathname, bearer, init)
      },
    })
  } catch (error) {
    console.error('[main] local model relay failed to start:', error)
  }
  try {
    localProviderGateway = await startLocalProviderGateway({
      resolveProvider: providerId =>
        resolveModelProviderForGateway(capabilityDirs.dataDir, providerId, currentServerProvider()),
    })
  } catch (error) {
    console.error(
      '[main] local provider gateway failed to start:',
      error instanceof Error ? error.name : 'unknown',
    )
  }
  powerLifecycle = createSystemPowerLifecycle()
  sessionRecovery = new SessionRecoveryStore(app.getPath('userData'))
  sessionRecovery.load()
  const shPath = await loginPath
  if (shPath) process.env.PATH = shPath
  const bash = process.platform === 'win32' ? await windowsGitBash(process.env) : null
  missingBash = process.platform === 'win32' && !bash
  core = startCore(bash)
  desktopHandoff = new DesktopHandoff({
    auth: linkSense,
    store: new HandoffAuthorizationStore(app.getPath('userData')),
    getCore: () => core,
    waitingForApproval: taskId =>
      [...pendingLocalApprovals.values()].some(request => request.taskId === taskId),
    onState: state => win?.webContents.send('linksense:handoff:status', state),
    onAccepted: taskId => win?.webContents.send('core:notification', {
      method: 'handoff.messages.accepted',
      params: { task_id: taskId },
    }),
  })
  linkSenseEditor = new LinkSenseWebEditor(linkSense)
  linkSenseCloud = new LinkSenseCloudClient(linkSense)
  linkSenseCapabilities = new LinkSenseCapabilitiesClient(linkSense)
  linkSenseApplications = new LinkSenseApplicationsClient(linkSense)
  linkSenseSites = new LinkSenseSitesClient(linkSense)
  linkSenseAutomations = new LinkSenseAutomationsClient(linkSense)
  linkSenseKnowledge = new LinkSenseKnowledgeClient(linkSense)
  linkSenseModels = new LinkSenseModelsClient(linkSense)
  trayEnabled = loadTrayEnabled(app.getPath('userData'))
  desktopShell = createDesktopShell(activateAppWindow)
  desktopShell.setTrayEnabled(trayEnabled)
  createWindow()
  notificationPreferences = loadNotificationPreferences(app.getPath('userData'))
  notifications = createSystemNotificationController({
    isFocused: () => win?.isFocused() === true,
    enabled: kind => notificationPreferences[kind],
    showWindow,
    openTask: taskId => {
      pendingOpenTask = taskId
      openRequestedTask()
    },
  })
  installApplicationMenu()
  void linkSense
    .restore()
    .then(() => {
      broadcastLinkSenseStatus()
      return refreshServerModel()
    })
    .catch((error) => console.error('[main] LinkSense restore failed:', error))
  if (pendingLinkSenseUrl) {
    const url = pendingLinkSenseUrl
    pendingLinkSenseUrl = null
    handleLinkSenseUrl(url)
  }

  app.on('activate', showWindow)
})

app.on('window-all-closed', () => {
  // User closes hide the window. If the window was destroyed instead, avoid
  // leaving an invisible process behind outside packaged macOS.
  if (process.platform !== 'darwin' || !app.isPackaged) app.quit()
})

app.on('before-quit', createQuitHandler({
  isActive: () => Boolean(core?.startingTurn || powerLifecycle?.hasActiveTasks || pendingLocalApprovals.size),
  confirm: async () => {
    const prompt = quitPrompt(app.getLocale())
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: prompt.message,
      detail: prompt.detail,
      buttons: [prompt.cancel, prompt.quit],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    return response === 1
  },
  closeBrowserHost: async () => {
    const closing = browserHost.close()
    try { inAppBrowser?.reset() } finally { await closing }
  },
  cleanup: () => [
    () => { sessionRecovery?.finalizeBeforeQuit() },
    () => runtimes.cancel(),
    () => { for (const controller of nextStepSuggestionRuns.values()) controller.abort(); nextStepSuggestionRuns.clear() },
    () => computerGuide.dismiss(),
    () => { desktopShell?.dispose(); desktopShell = null },
    () => { notifications?.closeAll(); notifications = null },
    () => { powerLifecycle?.closeAll(); powerLifecycle = null },
    stopLinkSenseCloudEvents,
    () => desktopHandoff?.disconnect(),
    () => linkSenseEditor?.close(),
    () => {
      windowClose.allowClose()
      return closeDraftWindow(win)
    },
    () => localModelRelay?.close(),
    () => localProviderGateway?.close(),
    () => {
      const current = core
      core = null
      coreGeneration++
      return current?.close()
    },
    () => codexHost.kill(),
  ],
  exit: () => app.exit(0),
}))

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const url = argv.find((entry) => entry.startsWith('linksense-desktop://'))
    if (url) handleLinkSenseUrl(url)
    showWindow()
  })
}
