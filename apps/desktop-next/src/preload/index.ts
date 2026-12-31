import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  CoreExit,
  ElicitationRequest,
  ElicitationResponse,
  Notification,
  AgentId,
  LinkSenseApi,
  PermissionRequest,
  PermissionResponse,
} from '../shared/protocol'
import type {
  DiscoverModelsInput,
  SaveModelProvidersInput,
} from '../shared/model-providers'
import type {
  LinkSenseCapabilityListInput,
  LinkSenseMarketplaceListInput,
} from '../shared/capabilities'
import type {
  LinkSenseSiteListInput,
  LinkSenseSiteStatus,
} from '../shared/sites'
import type { LinkSenseKnowledgeListInput } from '../shared/knowledge'
import type { ApprovalDelivery, LocalApprovalKind } from '../shared/local-approval'

function onApprovalRequest<Request, Response>(
  kind: LocalApprovalKind,
  fallback: Response,
  cb: (req: Request, respond: (res: Response | null) => Promise<ApprovalDelivery>) => void,
): () => void {
  let active = true
  const listener = (_e: Electron.IpcRendererEvent, msg: { key: string; params: Request }) => {
    const respond = (res: Response | null): Promise<ApprovalDelivery> => {
      if (!active) return Promise.resolve({ ok: false, reason: 'unavailable' })
      return (ipcRenderer.invoke('core:approval-response', {
        kind,
        key: msg.key,
        result: res ?? fallback,
      }) as Promise<ApprovalDelivery>).catch(() => ({ ok: false, reason: 'unavailable' as const }))
    }
    try {
      cb(msg.params, respond)
    } catch {
      void respond(null)
    }
  }
  ipcRenderer.on('core:' + kind + '-request', listener)
  ipcRenderer.send('core:approval-listen', kind)
  return () => {
    active = false
    ipcRenderer.off('core:' + kind + '-request', listener)
  }
}

const api: LinkSenseApi = {
  request<T>(method: string, params: unknown = {}): Promise<T> {
    return ipcRenderer.invoke('core:request', method, params) as Promise<T>
  },

  onNotification(cb) {
    const listener = (_e: Electron.IpcRendererEvent, n: Notification) => cb(n)
    ipcRenderer.on('core:notification', listener)
    return () => ipcRenderer.off('core:notification', listener)
  },

  onPermissionRequest(cb) {
    return onApprovalRequest<PermissionRequest, PermissionResponse>(
      'permission', { option_id: null }, cb,
    )
  },

  onElicitationRequest(cb) {
    return onApprovalRequest<ElicitationRequest, ElicitationResponse>(
      'elicitation', { action: 'cancel' }, cb,
    )
  },

  onCoreExited(cb) {
    const listener = (_e: Electron.IpcRendererEvent, exit: CoreExit) => cb(exit)
    ipcRenderer.on('core:exited', listener)
    return () => ipcRenderer.off('core:exited', listener)
  },

  onOpenTask(cb) {
    const listener = (_e: Electron.IpcRendererEvent, taskId: string) => cb(taskId)
    ipcRenderer.on('notifications:open-task', listener)
    ipcRenderer.send('notifications:listen-open-task')
    return () => ipcRenderer.off('notifications:open-task', listener)
  },

  onToggleSidebarShortcut(cb) {
    const listener = () => cb()
    ipcRenderer.on('app:toggle-sidebar-shortcut', listener)
    return () => ipcRenderer.off('app:toggle-sidebar-shortcut', listener)
  },

  pickDirectory(): Promise<string | null> {
    return ipcRenderer.invoke('dialog:pick-directory') as Promise<string | null>
  },

  pickFiles(filesOnly?: boolean): Promise<string[]> {
    return ipcRenderer.invoke('dialog:pick-files', filesOnly) as Promise<string[]>
  },

  askSideChat(input) {
    return ipcRenderer.invoke('side-chat:ask', input)
  },

  stopSideChat(requestId) {
    return ipcRenderer.invoke('side-chat:stop', requestId)
  },

  nextStepSuggestion(input) {
    return ipcRenderer.invoke('next-step-suggestion:generate', input)
  },

  cancelNextStepSuggestion(requestId) {
    return ipcRenderer.invoke('next-step-suggestion:cancel', requestId)
  },

  onSideChatReply(callback) {
    const listener = (_event: Electron.IpcRendererEvent, reply: Parameters<typeof callback>[0]) => callback(reply)
    ipcRenderer.on('side-chat:reply', listener)
    return () => ipcRenderer.off('side-chat:reply', listener)
  },

  onSideChatAction(callback) {
    const listener = async (_event: Electron.IpcRendererEvent, action: Parameters<typeof callback>[0]) => {
      let result: { ok: boolean } | null = null
      try {
        result = await callback(action)
      } catch {
        result = { ok: false }
      }
      if (!result) return
      ipcRenderer.send('side-chat:action-result', {
        requestId: action.requestId,
        actionId: action.actionId,
        ok: result.ok === true,
      })
    }
    ipcRenderer.on('side-chat:action', listener)
    return () => ipcRenderer.off('side-chat:action', listener)
  },

  linksenseCloudFileMetadata(path) {
    return ipcRenderer.invoke('linksense:cloud:file-metadata', path)
  },

  saveDiagram(svg: string): Promise<boolean> {
    return ipcRenderer.invoke('diagram:save', svg) as Promise<boolean>
  },

  saveImage(image): Promise<boolean> {
    return ipcRenderer.invoke('image:save', image) as Promise<boolean>
  },

  saveMarkdown(markdown: string, suggestedName?: string): Promise<boolean> {
    return ipcRenderer.invoke('markdown:save', markdown, suggestedName) as Promise<boolean>
  },

  saveTable(csv: string, suggestedName?: string): Promise<boolean> {
    return ipcRenderer.invoke('table:save', csv, suggestedName) as Promise<boolean>
  },

  canLeaveSettings() {
    return ipcRenderer.invoke('linksense:settings:leave')
  },

  onSettingsSearch(callback) {
    const listener = () => callback()
    ipcRenderer.on('linksense:settings:search', listener)
    return () => ipcRenderer.off('linksense:settings:search', listener)
  },

  onInlineEditorFailed(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => callback(id)
    ipcRenderer.on('linksense:editor:failed', listener)
    return () => ipcRenderer.off('linksense:editor:failed', listener)
  },

  inlineEditor(command) {
    return ipcRenderer.invoke('linksense:editor', command)
  },

  openExternal(url: string): Promise<void> {
    return ipcRenderer.invoke('shell:open-external', url) as Promise<void>
  },

  openWebPage(url) {
    return ipcRenderer.invoke('in-app-browser:command', {
      scopeId: 'global',
      command: { type: 'open', url },
    })
  },

  inAppBrowserState(scopeId) {
    return ipcRenderer.invoke('in-app-browser:state', scopeId)
  },

  inAppBrowserSelect(scopeId) {
    return ipcRenderer.invoke('in-app-browser:select', scopeId)
  },

  onInAppBrowserState(callback) {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on('in-app-browser:state', listener)
    return () => ipcRenderer.off('in-app-browser:state', listener)
  },

  inAppBrowser(command) {
    return ipcRenderer.invoke('in-app-browser:command', command)
  },

  inAppBrowserAnnotation(command) {
    return ipcRenderer.invoke('in-app-browser:annotation-command', command)
  },

  onInAppBrowserAnnotation(callback) {
    const listener = (_event: Electron.IpcRendererEvent, event: Parameters<typeof callback>[0]) => callback(event)
    ipcRenderer.on('in-app-browser:annotation-event', listener)
    return () => ipcRenderer.off('in-app-browser:annotation-event', listener)
  },

  listProjectDirectory(taskId, directory) {
    return ipcRenderer.invoke('file:list-directory', taskId, directory)
  },

  searchProjectFiles(taskId, query) {
    return ipcRenderer.invoke('file:search', taskId, query)
  },

  resolveProjectFile(taskId, reference) {
    return ipcRenderer.invoke('file:resolve', taskId, reference)
  },

  inspectProjectFile(taskId, reference) {
    return ipcRenderer.invoke('file:inspect', taskId, reference)
  },

  inspectAttachment(taskId, path) {
    return ipcRenderer.invoke('file:inspect-attachment', taskId, path)
  },

  onFilePreviewNavigationFailed(url, callback) {
    const channel = `file:preview-navigation-failed:${url}`
    const listener = (_event: Electron.IpcRendererEvent, retryable: boolean) => callback(retryable)
    ipcRenderer.on(channel, listener)
    return () => { ipcRenderer.off(channel, listener) }
  },

  openProjectFile(taskId, reference) {
    return ipcRenderer.invoke('file:open', taskId, reference) as Promise<void>
  },

  revealProjectFile(taskId, reference) {
    return ipcRenderer.invoke('file:reveal', taskId, reference) as Promise<void>
  },

  skillCommands(taskId?: string | null, agent?: AgentId | null) {
    return ipcRenderer.invoke('skills:commands', taskId ?? null, agent ?? null)
  },

  codexCapabilities(projectPath = null) {
    return ipcRenderer.invoke('codex:capabilities', projectPath)
  },
  installLocalRuntime: agent => ipcRenderer.invoke('runtime:install', agent),
  cancelLocalRuntime: agent => ipcRenderer.invoke('runtime:cancel', agent),
  onRuntimeProgress(handler) {
    const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof handler>[0]) => handler(progress)
    ipcRenderer.on('runtime:progress', listener)
    return () => ipcRenderer.removeListener('runtime:progress', listener)
  },

  setLocalCapabilityEnabled(id, enabled) {
    return ipcRenderer.invoke('codex:capability-enabled', id, enabled)
  },

  setLocalCapabilityLinked(id, linked) {
    return ipcRenderer.invoke('codex:capability-linked', id, linked)
  },

  windowsSandboxStatus: () => ipcRenderer.invoke('codex:windows-sandbox-status'),
  setupWindowsSandbox: () => ipcRenderer.invoke('codex:windows-sandbox-setup'),

  computerStatus() {
    return ipcRenderer.invoke('computer:status')
  },


  computerOpenPermissionGuide(request) {
    return ipcRenderer.invoke('computer:open-permission-guide', request)
  },

  computerClosePermissionGuide(id) {
    return ipcRenderer.invoke('computer:close-permission-guide', id)
  },

  inspectLinkSenseInstance(origin: string) {
    return ipcRenderer.invoke('linksense:inspect-instance', origin)
  },

  linksenseStatus() {
    return ipcRenderer.invoke('linksense:status')
  },

  linksenseSetRunningMessageAction(action, accountScope) {
    return ipcRenderer.invoke('linksense:running-message-action', action, accountScope)
  },

  notificationPreferences() {
    return ipcRenderer.invoke('app:notification-preferences')
  },

  setNotificationPreference(kind, enabled) {
    return ipcRenderer.invoke('app:notification-preferences:set', { kind, enabled })
  },

  trayEnabled() {
    return ipcRenderer.invoke('app:tray-enabled')
  },

  setTrayEnabled(enabled) {
    return ipcRenderer.invoke('app:tray-enabled:set', { enabled })
  },

  setAttentionBadge(count) {
    return ipcRenderer.invoke('app:attention-badge', count)
  },

  sessionRecoveryStatus() {
    return ipcRenderer.invoke('session-recovery:status')
  },

  sessionRecoveryAcknowledge(taskId) {
    return ipcRenderer.invoke('session-recovery:acknowledge', taskId)
  },

  sessionRecoverySelect(input) {
    return ipcRenderer.invoke('session-recovery:select', input)
  },

  agentSessionHistory() {
    return ipcRenderer.invoke('session-history:scan')
  },

  importAgentSession(input) {
    return ipcRenderer.invoke('session-history:import', input)
  },

  desktopHandoffStatus(taskId) {
    return ipcRenderer.invoke('linksense:handoff:status', taskId)
  },

  setDesktopHandoffAgents(agents) {
    return ipcRenderer.invoke('linksense:handoff:agents', agents)
  },

  setDesktopHandoffEnabled(enabled) {
    return ipcRenderer.invoke('linksense:handoff:set-enabled', enabled)
  },

  onDesktopHandoffStatus(cb) {
    const listener = (_event: Electron.IpcRendererEvent, state: import('../shared/linksense').DesktopHandoffState) => cb(state)
    ipcRenderer.on('linksense:handoff:status', listener)
    return () => ipcRenderer.off('linksense:handoff:status', listener)
  },

  linksenseLogin(origin: string) {
    return ipcRenderer.invoke('linksense:login', origin)
  },

  linksenseLogout() {
    return ipcRenderer.invoke('linksense:logout') as Promise<void>
  },

  linksenseBootstrap() {
    return ipcRenderer.invoke('linksense:bootstrap')
  },

  linksenseApplications(accountScope) {
    return ipcRenderer.invoke('linksense:applications:list', accountScope)
  },

  linksenseStartApplication(accountScope, applicationId) {
    return ipcRenderer.invoke('linksense:applications:start', accountScope, applicationId)
  },

  linksenseCapabilities(input: LinkSenseCapabilityListInput) {
    return ipcRenderer.invoke('linksense:capabilities:list', input)
  },

  linksenseMarketplace(input?: LinkSenseMarketplaceListInput) {
    return ipcRenderer.invoke('linksense:capabilities:marketplace', input)
  },

  linksenseInstallCapability(listingId: string) {
    return ipcRenderer.invoke('linksense:capabilities:install', listingId)
  },

  linksenseUpdateCapability(listingId: string) {
    return ipcRenderer.invoke('linksense:capabilities:update', listingId)
  },

  linksenseSetCapabilityEnabled(capabilityId: string, enabled: boolean) {
    return ipcRenderer.invoke(
      'linksense:capabilities:preference',
      capabilityId,
      enabled,
    ) as Promise<void>
  },

  linksenseRemoveCapability(capabilityId: string) {
    return ipcRenderer.invoke(
      'linksense:capabilities:remove',
      capabilityId,
    ) as Promise<void>
  },

  linksenseSites(input?: LinkSenseSiteListInput) {
    return ipcRenderer.invoke('linksense:sites:list', input)
  },

  linksenseSetSiteStatus(siteId: string, status: LinkSenseSiteStatus) {
    return ipcRenderer.invoke('linksense:sites:status', siteId, status) as Promise<void>
  },

  linksenseRemoveSite(siteId: string) {
    return ipcRenderer.invoke('linksense:sites:remove', siteId) as Promise<void>
  },

  linksenseAutomations() {
    return ipcRenderer.invoke('linksense:automations:list')
  },

  linksenseSetAutomationStatus(
    automationId: string,
    status: import('../shared/automations').LinkSenseAutomationStatus,
  ) {
    return ipcRenderer.invoke(
      'linksense:automations:status',
      automationId,
      status,
    ) as Promise<void>
  },

  linksenseRunAutomation(automationId: string) {
    return ipcRenderer.invoke(
      'linksense:automations:run',
      automationId,
    ) as Promise<void>
  },

  linksenseRemoveAutomation(automationId: string) {
    return ipcRenderer.invoke(
      'linksense:automations:remove',
      automationId,
    ) as Promise<void>
  },

  linksenseKnowledge(input?: LinkSenseKnowledgeListInput) {
    return ipcRenderer.invoke('linksense:knowledge:list', input)
  },

  linksenseKnowledgeGet(knowledgeBaseId) {
    return ipcRenderer.invoke('linksense:knowledge:get', knowledgeBaseId)
  },
  linksenseKnowledgeSearchAvailable() {
    return ipcRenderer.invoke('linksense:knowledge:search-available')
  },
  linksenseArchiveKnowledge(knowledgeBaseId: string) {
    return ipcRenderer.invoke(
      'linksense:knowledge:archive',
      knowledgeBaseId,
    ) as Promise<void>
  },

  linksenseRestoreKnowledge(knowledgeBaseId: string) {
    return ipcRenderer.invoke(
      'linksense:knowledge:restore',
      knowledgeBaseId,
    ) as Promise<void>
  },

  linksenseRemoveKnowledge(knowledgeBaseId: string) {
    return ipcRenderer.invoke(
      'linksense:knowledge:remove',
      knowledgeBaseId,
    ) as Promise<void>
  },

  linksenseCloudList(input) {
    return ipcRenderer.invoke('linksense:cloud:list', input)
  },

  linksenseCloudCreate(accountScope) {
    return ipcRenderer.invoke('linksense:cloud:create', accountScope)
  },

  linksenseCloudMarkRead(conversationId, accountScope) {
    return ipcRenderer.invoke('linksense:cloud:mark-read', conversationId, accountScope)
  },

  linksenseCloudRename(conversationId, title, accountScope) {
    return ipcRenderer.invoke('linksense:cloud:rename', conversationId, title, accountScope)
  },

  linksenseCloudSetPinned(conversationId, pinned, accountScope) {
    return ipcRenderer.invoke('linksense:cloud:set-pinned', conversationId, pinned, accountScope)
  },
  linksenseCloudGet(conversationId, accountScope) {
    return ipcRenderer.invoke('linksense:cloud:get', conversationId, accountScope)
  },

  linksenseCloudExportHistory(conversationId, accountScope) {
    return ipcRenderer.invoke('linksense:cloud:export-history', conversationId, accountScope)
  },

  linksenseCloudSessionStats(conversationId, accountScope) {
    return ipcRenderer.invoke('linksense:cloud:session-stats', conversationId, accountScope)
  },

  linksenseCloudModelPreference(target) {
    return ipcRenderer.invoke('linksense:cloud:model-preference', target)
  },

  linksenseSetCloudModelPreference(input) {
    return ipcRenderer.invoke('linksense:cloud:model-preference:set', input)
  },

  linksenseCloudSend(input) {
    return ipcRenderer.invoke('linksense:cloud:send', input)
  },

  linksenseCloudSteer(input) {
    return ipcRenderer.invoke('linksense:cloud:steer', input)
  },

  linksenseCloudQueue(input) {
    return ipcRenderer.invoke('linksense:cloud:queue', input)
  },

  linksenseCloudQueueAction(input) {
    return ipcRenderer.invoke('linksense:cloud:queue-action', input)
  },

  linksenseCloudInterrupt(conversationId, turnId) {
    return ipcRenderer.invoke(
      'linksense:cloud:interrupt',
      conversationId,
      turnId,
    ) as Promise<void>
  },

  linksenseCloudRespondToInput(conversationId, requestId, response) {
    return ipcRenderer.invoke(
      'linksense:cloud:respond-input',
      conversationId,
      requestId,
      response,
    ) as Promise<void>
  },

  linksenseCloudReviewPlan(input) {
    return ipcRenderer.invoke(
      'linksense:cloud:review-plan',
      input,
    ) as Promise<void>
  },

  linksenseCloudUploadAttachment(conversationId, path, accountScope) {
    return ipcRenderer.invoke(
      'linksense:cloud:upload-attachment',
      conversationId,
      path,
      accountScope,
    )
  },
  linksenseCloudUploadPastedImage(conversationId, accountScope, mimeType, bytes) {
    return ipcRenderer.invoke('linksense:cloud:upload-pasted-image', conversationId, accountScope, mimeType, bytes)
  },

  linksenseCloudRemoveAttachment(conversationId, fileId, accountScope) {
    return ipcRenderer.invoke(
      'linksense:cloud:remove-attachment',
      conversationId,
      fileId,
      accountScope,
    ) as Promise<void>
  },

  linksenseCloudInspectFile(file) {
    return ipcRenderer.invoke('linksense:cloud:inspect-file', file)
  },

  linksenseCloudSaveFile(file) {
    return ipcRenderer.invoke('linksense:cloud:save-file', file) as Promise<boolean>
  },

  linksenseCloudStartEvents(conversationId, lastEventId) {
    return ipcRenderer.invoke(
      'linksense:cloud:start-events',
      conversationId,
      lastEventId,
    ) as Promise<void>
  },

  linksenseCloudStopEvents() {
    return ipcRenderer.invoke('linksense:cloud:stop-events') as Promise<void>
  },

  onLinkSenseCloudEvent(cb) {
    const listener = (
      _event: Electron.IpcRendererEvent,
      message: import('../shared/linksense').LinkSenseCloudEventMessage,
    ) => cb(message)
    ipcRenderer.on('linksense:cloud-event', listener)
    return () => ipcRenderer.off('linksense:cloud-event', listener)
  },

  onLinkSenseCloudStreamState(cb) {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: import('../shared/linksense').LinkSenseCloudStreamState,
    ) => cb(state)
    ipcRenderer.on('linksense:cloud-stream-state', listener)
    return () => ipcRenderer.off('linksense:cloud-stream-state', listener)
  },

  onLinkSenseStatus(cb) {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: import('../shared/linksense').LinkSenseConnectionState,
    ) => cb(state)
    ipcRenderer.on('linksense:status', listener)
    return () => ipcRenderer.off('linksense:status', listener)
  },

  inspectArtifact(taskId, artifact) {
    return ipcRenderer.invoke('artifact:inspect', taskId, artifact)
  },

  openArtifact(taskId, filePath) {
    return ipcRenderer.invoke('artifact:open', taskId, filePath) as Promise<void>
  },

  revealArtifact(taskId, filePath) {
    return ipcRenderer.invoke('artifact:reveal', taskId, filePath) as Promise<void>
  },

  setTheme(theme): Promise<void> {
    return ipcRenderer.invoke('theme:set', theme) as Promise<void>
  },

  // Sandboxed renderers do not see File.path; the preload resolves dropped or pasted
  // files to their on-disk path so the agent can be pointed at them.
  async pathForFile(file: File): Promise<string> {
    try {
      const path = webUtils.getPathForFile(file)
      if (path) await ipcRenderer.invoke('file:remember-selection', path).catch(() => undefined)
      return path
    } catch {
      return ''
    }
  },

  modelProviders: () => ipcRenderer.invoke('model-providers:get'),
  localMagpieUrl: () => ipcRenderer.invoke('model-providers:magpie'),
  saveModelProviders: (input: SaveModelProvidersInput) =>
    ipcRenderer.invoke('model-providers:save', input),
  discoverModels: (input: DiscoverModelsInput) =>
    ipcRenderer.invoke('model-providers:discover', input),
  probeModel: input => ipcRenderer.invoke('model-providers:probe', input),
  linksenseServerModel: () => ipcRenderer.invoke('linksense:server-model'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  checkForUpdate: () => ipcRenderer.invoke('app:check-update'),
  downloadUpdate: (version: string) => ipcRenderer.invoke('app:download-update', version),
  onUpdateDownloadProgress(handler) {
    const listener = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof handler>[0]) => handler(progress)
    ipcRenderer.on('app:update-download-progress', listener)
    return () => ipcRenderer.removeListener('app:update-download-progress', listener)
  },
}

contextBridge.exposeInMainWorld('linksense', api)
