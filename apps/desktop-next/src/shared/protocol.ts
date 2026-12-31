// Types copied from docs/core-protocol.md. Keep in sync with core.

import { harnessToolActivityKind } from '@linksense/shared/ai-harness'
import type { PreviewData } from './spreadsheet'
import type { AgentId, RuntimeProgress, RuntimeResult, RuntimeSummary } from './local-agents'
import type { ApprovalDelivery } from './local-approval'

export type { AgentId }
export type ThemePreference = 'system' | 'light' | 'dark'

export interface Agent {
  id: AgentId
  name: string
  available: boolean
  command: string
  runtime?: RuntimeSummary
  /** Why the agent cannot be used right now, e.g. not signed in. */
  hint?: string
}

export interface Project {
  id: string
  name: string
  path: string
  created_at: string
}

export interface Task {
  id: string
  /** Null when the chat is not attached to a project. */
  project_id: string | null
  title: string
  created_at: string
  /** Last time a message was added or finished; task lists are sorted by it. */
  updated_at: string
  /** Messages in the chat; 0 is a new chat that has not started. */
  message_count: number
  /** Pinned chats stay above the others in task lists. */
  pinned: boolean
  /** Agent that produced the latest message; used to filter task lists. */
  agent?: AgentId | null
}

export type MessageStatus = 'streaming' | 'done' | 'error' | 'cancelled'

export interface Message {
  id: string
  task_id: string
  role: 'user' | 'assistant'
  agent: AgentId | null
  parts: Part[]
  created_at: string
  status: MessageStatus
  /** Wall-clock response time for assistant messages; absent on user and legacy messages. */
  duration_ms?: number | null
  /** ACP StopReason of the reply: end_turn | max_tokens | max_turn_requests | refusal | cancelled. */
  stop_reason?: string | null
  /** ACP PromptResponse.usage verbatim, when the agent reports it. */
  usage?: unknown
  /** Structured resources selected for a cloud turn, preserved for transcript display. */
  selected_capabilities?: { id: string; name: string; type: string }[]
  selected_knowledge_base_ids?: string[]
  /** Provider-neutral knowledge citations attached to an assistant reply. */
  knowledge_citations?: import('@linksense/shared').PublicKnowledgeCitation[]
  /** User-message display metadata from the cloud conversation contract. */
  display?: unknown
  /** Previous replies replaced by Regenerate, oldest first. Present on local chat.history. */
  revisions?: Message[]
}

export const turnSteeringEvent = 'turn.steering'
export const turnPermissionModeEvent = 'turn.permission-mode'
export type LocalPermissionMode = 'auto' | 'read-only' | 'full-access'

export function localToolKind(name: string, canonicalKind?: string): 'execute' | 'edit' | 'read' | 'search' | 'other' {
  const kind = harnessToolActivityKind(name, canonicalKind)
  return kind === 'command' ? 'execute' : kind === 'write' ? 'edit' : kind
}

export type Part =
  | {
      type: 'text'
      text: string
      /** Provider metadata such as Codex's commentary/final-answer phase. */
      _meta?: Record<string, unknown>
      message_id?: string
    }
  | { type: 'thought'; text: string; _meta?: Record<string, unknown>; message_id?: string }
  | {
      type: 'tool_call'
      id: string
      title: string
      kind: string
      status: string
      output?: string
      /** ACP ToolCallContent[] verbatim (content | diff | terminal); replaced by an update that carries content. */
      content?: unknown[]
      /** ACP ToolCallLocation[] verbatim. */
      locations?: unknown[]
      /** ACP raw_input / raw_output verbatim. */
      raw_input?: unknown
      raw_output?: unknown
      _meta?: Record<string, unknown>
    }
  | { type: 'error'; message: string }
  // ACP/extension events. Normalized artifact.* events are rendered; other kinds stay opaque.
  | { type: 'event'; kind: string; data: unknown }
  // Attachments on a user message. Images travel as base64; files by path.
  | { type: 'image'; mime_type: string; data: string }
  | { type: 'file'; path: string; name: string }

/**
 * An ACP session update (or extension notification) that arrived while no reply was
 * streaming for the (task, agent) pair, e.g. the slash-command list sent when a session
 * opens. Stored by core, listed with `chat.events`, announced with `chat.event`.
 */
export interface AgentEvent {
  id: string
  task_id: string
  agent: AgentId
  kind: string
  data: unknown
  created_at: string
}

/** ACP command advertised by the active agent. Skill commands conventionally start with `$`. */
export interface AvailableCommand {
  name: string
  description: string
  aliases?: string[]
  input?: { hint?: string }
  _meta?: Record<string, unknown>
}

export type CapabilitySource = 'global' | 'codex' | 'claude' | 'cursor' | 'gemini' | 'trae' | 'pi' | 'opencode' | 'project' | 'builtin' | 'local'
export interface LocalCapability {
  id: string
  name: string
  sources: CapabilitySource[]
  state: 'installed' | 'available' | 'linked' | 'conflict' | 'missing' | 'changed' | 'unsupported'
  /** Available to its native local agent by default, without an explicit import. */
  auto?: boolean
}

export interface CodexSkillSummary extends LocalCapability {
  description: string
  enabled: boolean | null
}

export interface CodexMcpServerSummary extends LocalCapability {
  detail: string
  toolCount: number | null
  status?: string
  enabled?: boolean
}

export interface CodexHostCapabilities {
  codexAvailable: boolean
  skills: CodexSkillSummary[]
  mcpServers: CodexMcpServerSummary[]
  appCount: number
  incomplete: boolean
}

export type ComputerGuideResult = 'granted' | 'closed' | 'failed' | 'busy' | 'blocked'
export type WindowsSandboxStatus = 'ready' | 'notConfigured' | 'updateRequired' | 'failed'
export type ComputerPermissionState = 'granted' | 'notRequired' | 'missing' | 'unknown'

export interface ComputerPermissions {
  accessibility: ComputerPermissionState
  screenRecording: ComputerPermissionState
  automation: ComputerPermissionState
}

export interface ComputerStatus {
  available: boolean
  platform: string
  version: string | null
  /** Stable TCC identity for the packaged application. */
  bundleIdentifier: string
  permissions: ComputerPermissions
  error?: string
}

export interface LinkSenseInstance {
  origin: string
  insecure: boolean
  descriptor: import('@linksense/shared/desktop-device').DesktopInstanceDescriptor
}

export type {
  LinkSenseBootstrapState,
  LinkSenseConnectionState,
  LinkSenseUserSummary,
} from './linksense'

export interface ArtifactPreview extends PreviewData {
  path: string
  name: string
  extension: string
  size: number
  previewUrl: string
  /** Host-converted semantic HTML for document formats such as DOCX. */
  renderedHtml?: string
  /** Official published page, when the Agent supplied one. */
  sourceUrl?: string
  title?: string
  artifactId?: string
  version?: string
}

/** Provider-neutral reference carried by normalized `artifact.*` event Parts. */
export interface ArtifactReference {
  id?: string
  path?: string
  url?: string
  title?: string
  version?: string
  contract?: string
  audience?: string
  live_subscription?: string
  capabilities?: unknown
}

export interface ArtifactEventData {
  schema_version: 1
  tool_call_id: string
  operation: string
  artifact?: ArtifactReference | null
  artifacts?: ArtifactReference[]
  asset?: unknown
  [key: string]: unknown
}

/** Provider-neutral file location written in assistant Markdown. */
export interface ProjectFileReference {
  path: string
  line?: number
  column?: number
  attachment?: true
}

export interface ProjectDirectory {
  /** Paths use slash separators and are always relative to the task's project. */
  entries: { name: string; path: string; directory: boolean }[]
  truncated: boolean
  branch: string | null
}

export interface ProjectFileSearchResult {
  name: string
  path: string
  directory: boolean
}

export interface ResolvedProjectFile extends ProjectFileReference {
  /** Canonical absolute path of a project file or a selected attachment. */
  path: string
  relativePath: string
  name: string
  extension: string
  size: number
}

export interface ProjectFilePreview extends ResolvedProjectFile, PreviewData {
  /** Short-lived URL served by the desktop host for browser-renderable files. */
  previewUrl: string
  /** Host-converted semantic HTML for document formats such as DOCX. */
  renderedHtml?: string
}

/** What the app attaches to a message; becomes image/file Parts and ACP content blocks. */
export type Attachment =
  | { type: 'image'; mime_type: string; data: string }
  | { type: 'file'; path: string }

// A session config option exactly as the agent advertises it (model, effort, mode, …).
// The app renders these and passes choices straight back; it never interprets them.

interface AgentConfigOptionBase {
  id: string
  name: string
  description?: string
  category?: string
}

export interface AgentConfigSelectOption {
  value: string
  name: string
  description?: string
  group?: string
  /** Only explicit model capabilities are forwarded. Absence means unknown. */
  contextWindow?: number
  maxOutputTokens?: number
  supportsImageInput?: boolean
  /** The agent advertised this value but definitively rejected it for this session. */
  disabled?: boolean
  disabled_reason?: string
  /** Agent-provided hint for modes: standard, auto_review, full_access, plan, … */
  kind?: string
}

export type AgentConfigOption =
  | (AgentConfigOptionBase & {
      type: 'select'
      current_value: string
      options: AgentConfigSelectOption[]
    })
  | (AgentConfigOptionBase & { type: 'boolean'; current_value: boolean })
  | (AgentConfigOptionBase & { type: 'unknown' })

// Notifications (core → app)

export interface ChatUpdate {
  task_id: string
  message_id: string
  part_index: number
  part: Part
}

export interface ChatDone {
  task_id: string
  message_id: string
  status: 'done' | 'error' | 'cancelled'
  duration_ms?: number
  error?: string
  /** ACP PromptResponse fields verbatim; status stays 'done' for max_tokens, max_turn_requests and refusal. */
  stop_reason?: string
  usage?: unknown
  _meta?: Record<string, unknown>
}

export interface ChatStarted {
  agent: AgentId
  task_id: string
  assistant_message_id: string
  user_message_id: string
  pending_id: string | null
}

export interface LocalQueuedMessage {
  id: string
  text: string
  attachment_count: number
  paused: boolean
}

export interface AgentStatus {
  task_id: string
  agent: AgentId
  state: 'starting' | 'ready' | 'exited'
  detail?: string
}

export interface AgentConfig {
  task_id: string
  agent: AgentId
  options: AgentConfigOption[]
  provider_id?: string | null
}

export type Notification =
  | { method: 'chat.update'; params: ChatUpdate }
  | { method: 'chat.done'; params: ChatDone }
  | { method: 'chat.event'; params: AgentEvent }
  | { method: 'agent.status'; params: AgentStatus }
  | { method: 'agent.config'; params: AgentConfig }
  | { method: string; params: unknown }

// Requests (core → app)

export interface PermissionOption {
  id: string
  label: string
  kind: string
  _meta?: Record<string, unknown>
}

export interface PermissionRequest {
  request_id: string
  task_id: string
  agent: AgentId
  title: string
  options: PermissionOption[]
  /**
   * Set by LinkSense adapters whose title and option labels are presentation copy.
   * ACP requests omit it so provider-supplied copy stays opaque.
   */
  presentation?: 'linksense'
  /** Normalized by native runtimes; ACP clients can use tool_call instead. */
  details?: PermissionDetails
  /** The ACP ToolCallUpdate of the request verbatim: title, kind, status, content incl. diffs, locations, rawInput, rawOutput, _meta. */
  tool_call: unknown
  /** The request's own meta. */
  _meta?: Record<string, unknown>
}

export interface PermissionDetails {
  kind?: 'command' | 'files' | 'network' | 'permissions' | 'tool'
  reason?: string
  command?: string
  cwd?: string
  target?: string
  files: { path: string; diff?: string; before?: string; after?: string }[]
  /** Native command approval subtype, e.g. writing stdin to a running command. */
  operation?: 'writeStdin'
  /** Native tool gate identity; names stay opaque and are never used as the main copy. */
  tool?: { server?: string; name: string }
  input?: unknown
}

export interface PermissionResponse {
  option_id: string | null
}

/** Primitive JSON Schema subset defined by ACP elicitation. Unknown extension fields pass through. */
export interface ElicitationPropertySchema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'array'
  title?: string
  description?: string
  default?: string | number | boolean | string[]
  oneOf?: ElicitationEnumOption[]
  enum?: Array<string | number>
  items?: {
    anyOf?: ElicitationEnumOption[]
    enum?: Array<string | number>
    [key: string]: unknown
  }
  _meta?: Record<string, unknown>
  [key: string]: unknown
}

export interface ElicitationEnumOption {
  const?: string | number
  title?: string
  description?: string
  _meta?: Record<string, unknown>
  [key: string]: unknown
}

interface ElicitationRequestBase {
  request_id: string
  task_id: string
  agent: AgentId
  message: string
  /** Set when LinkSense generated the default message; provider messages omit it. */
  presentation?: 'linksense'
  sessionId?: string
  toolCallId?: string
  _meta?: Record<string, unknown>
}

export interface FormElicitationRequest extends ElicitationRequestBase {
  mode: 'form'
  requestedSchema: {
    type: 'object'
    properties?: Record<string, ElicitationPropertySchema>
    required?: string[]
    [key: string]: unknown
  }
}

export interface UrlElicitationRequest extends ElicitationRequestBase {
  mode: 'url'
  url: string
  elicitationId: string
}

export type ElicitationRequest = FormElicitationRequest | UrlElicitationRequest

export type ElicitationResponse =
  | { action: 'accept'; content?: Record<string, string | number | boolean | string[]> }
  | { action: 'decline' }
  | { action: 'cancel' }

// Bridge exposed by the preload as window.linksense

export interface CoreExit {
  code: number | null
  signal: string | null
}

export interface LinkSenseApi {
  request<T = unknown>(method: string, params?: unknown): Promise<T>
  onNotification(cb: (n: Notification) => void): () => void
  /** `respond` delivers the decision to the core and resolves once it was accepted or rejected. */
  onPermissionRequest(cb: (
    req: PermissionRequest,
    respond: (res: PermissionResponse | null) => Promise<ApprovalDelivery>,
  ) => void): () => void
  onElicitationRequest(cb: (
    req: ElicitationRequest,
    respond: (res: ElicitationResponse | null) => Promise<ApprovalDelivery>,
  ) => void): () => void
  onCoreExited(cb: (exit: CoreExit) => void): () => void
  onOpenTask(cb: (taskId: string) => void): () => void
  /** Fires when the native shell intercepts Cmd/Ctrl+B (bypasses OS Edit-menu Bold accelerator). */
  onToggleSidebarShortcut(cb: () => void): () => void
  pickDirectory(): Promise<string | null>
  /** Files and/or folders chosen in the OS dialog; empty when cancelled. */
  pickFiles(filesOnly?: boolean): Promise<string[]>
  askSideChat(input: import('./side-chat').SideChatRequest): Promise<import('./side-chat').SideChatResult>
  stopSideChat(requestId: string): Promise<void>
  nextStepSuggestion(
    input: import('./next-step-suggestion').NextStepSuggestionInput,
  ): Promise<import('./next-step-suggestion').NextStepSuggestionResult>
  cancelNextStepSuggestion(requestId: string): Promise<void>
  onSideChatReply(callback: (reply: { requestId: string; text: string }) => void): () => void
  onSideChatAction(
    callback: (action: import('./side-chat').SideChatAction) => Promise<{ ok: boolean } | null>,
  ): () => void
  linksenseCloudFileMetadata(
    path: string,
  ): Promise<import('./linksense').LinkSenseCloudPickedFile>
  /** Save a rendered Mermaid diagram using the native OS dialog. */
  saveDiagram(svg: string): Promise<boolean>
  /** Save a user-attached image using the native OS dialog. */
  saveImage(image: { mimeType: string; data: string; suggestedName?: string }): Promise<boolean>
  /** Save an exported session transcript as Markdown using the native OS dialog. */
  saveMarkdown(markdown: string, suggestedName?: string): Promise<boolean>
  /** Save a rendered Markdown table as CSV using the native OS dialog. */
  saveTable(csv: string, suggestedName?: string): Promise<boolean>
  /** Open a trusted HTTPS setup page in the user's default browser. */
  openExternal(url: string): Promise<void>
  openWebPage(url: string): Promise<void>
  inAppBrowserState(scopeId: string): Promise<import('./in-app-browser').DesktopBrowserState | null>
  inAppBrowserSelect(scopeId: string | null): Promise<import('./in-app-browser').DesktopBrowserState | null>
  onInAppBrowserState(
    callback: (event: import('./in-app-browser').DesktopBrowserStateEvent) => void,
  ): () => void
  inAppBrowser(command: import('./in-app-browser').DesktopBrowserRequest): Promise<void>
  inAppBrowserAnnotation(command: import('./in-app-browser').DesktopBrowserAnnotationRequest): Promise<void>
  onInAppBrowserAnnotation(
    callback: (event: import('./in-app-browser').DesktopBrowserAnnotationEvent) => void,
  ): () => void
  canLeaveSettings(): Promise<boolean>
  onSettingsSearch(callback: () => void): () => void
  onInlineEditorFailed(callback: (id: string) => void): () => void
  inlineEditor(command: import('./inline-editor').EditorCommand): Promise<void>
  notificationPreferences(): Promise<import('./notification-preferences').NotificationPreferences>
  setNotificationPreference(
    kind: import('./notification-preferences').NotificationKind,
    enabled: boolean,
  ): Promise<import('./notification-preferences').NotificationPreferences>
  trayEnabled(): Promise<boolean>
  setTrayEnabled(enabled: boolean): Promise<boolean>
  setAttentionBadge(count: number): Promise<number>
  sessionRecoveryStatus(): Promise<import('./session-recovery').SessionRecoveryStatus>
  sessionRecoveryAcknowledge(taskId?: string): Promise<import('./session-recovery').SessionRecoveryStatus>
  sessionRecoverySelect(input: { taskId: string | null; projectId: string | null }): Promise<void>
  agentSessionHistory(): Promise<import('./agent-session-history').AgentSessionHistoryResult>
  importAgentSession(
    input: import('./agent-session-history').AgentSessionImportInput,
  ): Promise<import('./agent-session-history').AgentSessionImportResult>
  /** Browse one level of an attached project. The empty string selects its root. */
  listProjectDirectory(taskId: string, directory: string): Promise<ProjectDirectory>
  /** Search visible files and folders under the active task workspace. */
  searchProjectFiles(taskId: string, query: string): Promise<ProjectFileSearchResult[]>
  /** Resolve inside the Task's execution cwd, determined by Core (including projectless Chats). */
  resolveProjectFile(
    taskId: string,
    reference: ProjectFileReference,
  ): Promise<ResolvedProjectFile | null>
  inspectProjectFile(
    taskId: string,
    reference: ProjectFileReference,
  ): Promise<ProjectFilePreview>
  inspectAttachment(taskId: string, path: string): Promise<ProjectFilePreview | null>
  onFilePreviewNavigationFailed(url: string, callback: (retryable: boolean) => void): () => void
  openProjectFile(taskId: string, reference: ProjectFileReference): Promise<void>
  revealProjectFile(taskId: string, reference: ProjectFileReference): Promise<void>
  /** Enabled skills in the task workspace and local agent configuration. */
  skillCommands(taskId?: string | null, agent?: AgentId | null): Promise<{ name: string; description: string }[]>
  /** Inventory from the public Codex App Server used by the official desktop host. */
  codexCapabilities(projectPath?: string | null): Promise<CodexHostCapabilities>
  installLocalRuntime(agent: AgentId): Promise<RuntimeResult>
  cancelLocalRuntime(agent: AgentId): Promise<void>
  onRuntimeProgress(handler: (progress: RuntimeProgress) => void): () => void
  setLocalCapabilityEnabled(id: string, enabled: boolean): Promise<void>
  setLocalCapabilityLinked(id: string, linked: boolean): Promise<void>
  windowsSandboxStatus(): Promise<WindowsSandboxStatus>
  setupWindowsSandbox(): Promise<WindowsSandboxStatus>
  computerStatus(): Promise<ComputerStatus>
  computerOpenPermissionGuide(request: import('./computer-permissions').ComputerGuideRequest): Promise<ComputerGuideResult>
  computerClosePermissionGuide(id: string): Promise<void>
  /** Validate a LinkSense origin against its public desktop instance descriptor. */
  inspectLinkSenseInstance(origin: string): Promise<LinkSenseInstance>
  /** Current native LinkSense session; never contains tokens. */
  linksenseStatus(): Promise<import('./linksense').LinkSenseConnectionState>
  linksenseSetRunningMessageAction(action: import('./linksense').RunningMessageAction, accountScope: string): Promise<import('./linksense').LinkSenseConnectionState>
  desktopHandoffStatus(taskId?: string): Promise<import('./linksense').DesktopHandoffState>
  setDesktopHandoffAgents(agents: AgentId[]): Promise<void>
  setDesktopHandoffEnabled(enabled: boolean): Promise<import('./linksense').DesktopHandoffState>
  onDesktopHandoffStatus(cb: (state: import('./linksense').DesktopHandoffState) => void): () => void
  /** Open the system browser and finish PKCE login after the app callback. */
  linksenseLogin(origin: string): Promise<import('./linksense').LinkSenseConnectionState>
  linksenseLogout(): Promise<void>
  linksenseBootstrap(): Promise<import('./linksense').LinkSenseBootstrapState>
  linksenseApplications(accountScope: string): Promise<import('./applications').LinkSenseApplication[]>
  linksenseStartApplication(accountScope: string, applicationId: string): Promise<string>
  linksenseCapabilities(
    input: import('./capabilities').LinkSenseCapabilityListInput,
  ): Promise<import('./capabilities').LinkSenseCapabilityListResult>
  linksenseMarketplace(
    input?: import('./capabilities').LinkSenseMarketplaceListInput,
  ): Promise<import('./capabilities').LinkSenseMarketplaceListResult>
  linksenseInstallCapability(
    listingId: string,
  ): Promise<import('./capabilities').LinkSenseCapability>
  linksenseUpdateCapability(
    listingId: string,
  ): Promise<import('./capabilities').LinkSenseCapability>
  linksenseSetCapabilityEnabled(capabilityId: string, enabled: boolean): Promise<void>
  linksenseRemoveCapability(capabilityId: string): Promise<void>
  linksenseSites(
    input?: import('./sites').LinkSenseSiteListInput,
  ): Promise<import('./sites').LinkSenseSiteListResult>
  linksenseSetSiteStatus(
    siteId: string,
    status: import('./sites').LinkSenseSiteStatus,
  ): Promise<void>
  linksenseRemoveSite(siteId: string): Promise<void>
  linksenseAutomations(): Promise<import('./automations').LinkSenseAutomationListResult>
  linksenseSetAutomationStatus(
    automationId: string,
    status: import('./automations').LinkSenseAutomationStatus,
  ): Promise<void>
  linksenseRunAutomation(automationId: string): Promise<void>
  linksenseRemoveAutomation(automationId: string): Promise<void>
  linksenseKnowledge(
    input?: import('./knowledge').LinkSenseKnowledgeListInput,
  ): Promise<import('./knowledge').LinkSenseKnowledgeListResult>
  linksenseKnowledgeGet(knowledgeBaseId: string): Promise<import('./knowledge').LinkSenseKnowledgeBase>
  linksenseKnowledgeSearchAvailable(): Promise<boolean>
  linksenseArchiveKnowledge(knowledgeBaseId: string): Promise<void>
  linksenseRestoreKnowledge(knowledgeBaseId: string): Promise<void>
  linksenseRemoveKnowledge(knowledgeBaseId: string): Promise<void>
  linksenseCloudList(input?: {
    cursor?: string
    search?: string
    limit?: number
  }): Promise<import('./linksense').LinkSenseCloudConversationPage>
  linksenseCloudCreate(accountScope: string): Promise<import('./linksense').LinkSenseCloudConversation>
  linksenseCloudMarkRead(conversationId: string, accountScope: string): Promise<boolean>
  linksenseCloudRename(
    conversationId: string,
    title: string,
    accountScope: string,
  ): Promise<import('./linksense').LinkSenseCloudConversation>
  linksenseCloudSetPinned(
    conversationId: string,
    pinned: boolean,
    accountScope: string,
  ): Promise<import('./linksense').LinkSenseCloudConversation>
  linksenseCloudGet(
    conversationId: string,
    accountScope?: string,
  ): Promise<import('./linksense').LinkSenseCloudDetail>
  linksenseCloudExportHistory(
    conversationId: string,
    accountScope: string,
  ): Promise<import('./linksense').LinkSenseCloudDetail>
  linksenseCloudSessionStats(
    conversationId: string,
    accountScope: string,
  ): Promise<import('@linksense/shared').ConversationSessionStats | null>
  linksenseCloudModelPreference(
    target: import('./model-providers').LinkSenseCloudModelTarget,
  ): Promise<import('./model-providers').LinkSenseCloudModelResult>
  linksenseSetCloudModelPreference(
    input: import('./model-providers').LinkSenseCloudModelUpdate,
  ): Promise<import('./model-providers').LinkSenseCloudModelResult>
  linksenseCloudSend(
    input: import('./linksense').LinkSenseCloudSendInput,
  ): Promise<import('./linksense').LinkSenseCloudSendReceipt>
  linksenseCloudSteer(input: import('./linksense').LinkSenseCloudSteerInput): Promise<void>
  linksenseCloudQueue(input: import('./linksense').LinkSenseCloudSendInput): Promise<void>
  linksenseCloudQueueAction(input: import('./linksense').CloudQueueAction): Promise<import('./linksense').CloudRecalledMessage | null>
  linksenseCloudInterrupt(conversationId: string, turnId: string): Promise<void>
  linksenseCloudRespondToInput(
    conversationId: string,
    requestId: string,
    response: import('@linksense/shared').ConversationUserInputResponse,
  ): Promise<void>
  linksenseCloudReviewPlan(
    input: import('./linksense').LinkSenseCloudPlanReviewInput,
  ): Promise<void>
  linksenseCloudUploadAttachment(
    conversationId: string,
    path: string,
    accountScope: string,
  ): Promise<import('./linksense').LinkSenseCloudFile>
  linksenseCloudUploadPastedImage(conversationId: string, accountScope: string, mimeType: string, bytes: ArrayBuffer):
    Promise<import('./linksense').LinkSenseCloudFile>
  linksenseCloudRemoveAttachment(
    conversationId: string,
    fileId: string,
    accountScope: string,
  ): Promise<void>
  linksenseCloudInspectFile(
    file: import('./linksense').LinkSenseCloudFileReference,
  ): Promise<ArtifactPreview>
  linksenseCloudSaveFile(
    file: import('./linksense').LinkSenseCloudFileReference,
  ): Promise<boolean>
  linksenseCloudStartEvents(conversationId: string, lastEventId: string | null): Promise<void>
  linksenseCloudStopEvents(): Promise<void>
  onLinkSenseCloudEvent(
    cb: (message: import('./linksense').LinkSenseCloudEventMessage) => void,
  ): () => void
  onLinkSenseCloudStreamState(
    cb: (state: import('./linksense').LinkSenseCloudStreamState) => void,
  ): () => void
  onLinkSenseStatus(
    cb: (state: import('./linksense').LinkSenseConnectionState) => void,
  ): () => void
  /** Validate a generated file against its project and create a short-lived preview URL. */
  inspectArtifact(
    taskId: string,
    artifact: ArtifactReference,
  ): Promise<ArtifactPreview>
  openArtifact(taskId: string, filePath: string): Promise<void>
  revealArtifact(taskId: string, filePath: string): Promise<void>
  /** Apply the user's theme to Electron chrome and the renderer. */
  setTheme(theme: ThemePreference): Promise<void>
  /** On-disk path of a dropped or pasted File, or '' when it has none (clipboard images). */
  pathForFile(file: File): Promise<string>
  /** Persisted model provider configuration, without API keys. */
  modelProviders(): Promise<import('./model-providers').ModelProviderSettingsSummary>
  localMagpieUrl(): Promise<string | null>
  saveModelProviders(
    input: import('./model-providers').SaveModelProvidersInput,
  ): Promise<import('./model-providers').ModelProviderSettingsSummary>
  discoverModels(
    input: import('./model-providers').DiscoverModelsInput,
  ): Promise<import('./model-providers').ModelProviderModel[]>
  probeModel(
    input: import('./model-providers').ModelProbeInput,
  ): Promise<import('./model-providers').ModelProbeResult>
  /** The signed-in LinkSense server's selected model, or null when offline. */
  linksenseServerModel(): Promise<import('./model-providers').LinkSenseServerModel | null>
  /** Running app version from Electron. */
  appVersion(): Promise<string>
  /** Compare the running app against the latest published release. */
  checkForUpdate(): Promise<import('./model-providers').UpdateCheckResult>
  /** Download, verify and open the latest macOS DMG for user-confirmed replacement. */
  downloadUpdate(version: string): Promise<import('./model-providers').UpdateDownloadResult>
  onUpdateDownloadProgress(
    callback: (progress: import('./model-providers').UpdateDownloadProgress) => void,
  ): () => void
}

declare global {
  interface Window {
    linksense: LinkSenseApi
  }
}
