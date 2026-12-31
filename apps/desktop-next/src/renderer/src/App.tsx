import { Button, IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Toast, ToastText } from '@/components/ui/toast'
import type { ThreadPosition } from './threadWindow'
import { isRuntimeActivity } from './runtimePresentation'
import { isContextUsageEvent, selectLocalCompaction, selectLocalContextUsage, selectStandaloneCompactions } from './contextUsage'
import { canSelectModelSource, displayedCurrentModel } from './modelPresentation'
import { userErrorMessage } from './errorPresentation'
import type { AgentRecoveryAction } from './localAgentPresentation'
import { applyUpdates, collectUpdate, mergeLoadedHistory, type UpdateFrame } from './transcriptUpdates'
import { archivedMessageVersion } from './messageVersions'
import { Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeftIcon, Bell, Clock3, Download, GitBranch, Globe, Moon, Search } from 'lucide-react'
import type {
  Agent,
  AgentConfig,
  AgentConfigOption,
  AgentEvent,
  AgentId,
  AgentStatus,
  Attachment,
  ArtifactReference,
  AvailableCommand,
  ChatDone,
  ChatStarted,
  ChatUpdate,
  ElicitationResponse,
  Message,
  LocalQueuedMessage,
  Part,
  Project,
  ProjectFileReference,
  Task,
  ThemePreference,
} from '../../shared/protocol'
import { request } from './api'
import { splitFailureMessage } from '../../shared/failure-message'
import { magpieFailureSchema, type ModelProviderSettingsSummary } from '../../shared/model-providers'
import { Sidebar } from './Sidebar'
import { Thread } from './Thread'
import { Composer, type LocalComposerDraft } from './Composer'
import { ChatSurface } from './ChatSurface'
import { useTranscriptViewControls } from './TranscriptViewContext'
import { appShortcut, formatShortcutBadge } from './appShortcuts'
import {
  branchAgentFor,
  branchTaskTitle,
  buildForkEntries,
  buildRewindPlan,
  inheritBranchModelSource,
  listRewindOptions,
  priorHistoryMessageIds,
  type RewindMode,
} from './rewindPlan'
import { setAppLanguage } from './i18n'
import { TranscriptViewMenu } from './TranscriptViewMenu'
import { Tooltip } from './Tooltip'
import { sessionMarkdown, sessionMarkdownFileName } from './sessionMarkdown'
import { TaskWelcome } from './TaskWelcome'
import { ProjectPicker } from './ProjectPicker'
import { RuntimeSetup } from './RuntimeSetup'
import { SessionReview } from './SessionReview'
import { BrowserPanel, useInAppBrowser } from './BrowserWorkspace'
import { ContextUsageIndicator } from './ContextUsageIndicator'
import { IconClose, IconSettings, IconSidebarToggle } from './icons'
import { DesktopTitlebar } from './DesktopTitlebar'
import { cloudAccount, useCloudHistory } from './useCloudHistory'
import { forgetReviews } from './revisionHistory'
import { useBrowserAnnotationDrafts } from './browserAnnotationBridge'
import { draftKey, readDraft, saveDraft } from './taskDrafts'
import { bumpLocalTask, activeLocalPermissionMode, canSteerLocal, localTaskAgent } from './taskStart'
import { localAgentIdSchema, requiresCli, type CliAgent } from '../../shared/local-agents'
import { globalDesktopBrowserScope, localDesktopBrowserScope } from '../../shared/in-app-browser'
import type {
  LinkSenseConnectionState,
  RunningMessageAction,
} from '../../shared/linksense'
import { runningMessageActionKey, runningMessageDelivery, type MessageDelivery } from './useComposer'
import { titleFrom } from './format'
import { configuredModels, type DraftState } from './providerForm'
import { SettingsNavigation, useSettingsSearch, type SettingsCategory } from './SettingsNavigation'
import { desktopSettings, personalSettings, settingsIcons } from './settingsCatalog'
import { settingsSearchText } from './settingsSearch'
import type { CloudResource } from './cloudResources'
import { HandoffStatus } from './HandoffStatus'
import { readThemePreference, resolveThemePreference, THEME_KEY } from './theme'
import { commandsFromEventData, type DesktopCommand } from './commandPresentation'
import { shouldAutoPreviewArtifact } from './artifactPresentation'
import { fileOutputsFromParts } from './fileOutputPresentation'
import { ProjectFileReferenceProvider } from './MarkdownBlocks'
import { ErrorBoundary } from './ErrorBoundary'
import { lazyNamed } from './lazyWithRetry'
import { PageLoading } from './PageLoading'
import { rendererHydration } from './hydrationGate'
import { appWorkbenchStore, useWorkbenchStore } from './useWorkbenchStore'
import { quoteCount, type DraftQuote } from './promptQuotes'
import { usePromptHistory } from './usePromptHistory'
import { sideChatMessageForMain } from './sideChatMessage'
import { classifySendFailure, findDeliveredUserMessage } from './localSendOutcome'
import type { SideChatSource } from './MessageSelection'
import {
  activateWorkbenchTab,
  activeTabForTask,
  artifactTab,
  browserWorkbenchTab,
  browserWorkbenchTabKey,
  changeWorkbenchTab,
  closeWorkbenchTab,
  openWorkbenchTab,
  refreshOpenWorkbenchTab,
  projectFileTab,
  removeTaskWorkbenchTabs,
  selectedTabForTask,
  setWorkbenchVisibility,
  tabsForTask,
  type WorkbenchTab,
} from './workbenchTabs'
import { useWorkspaceSplit } from './workspaceSplit'
import {
  AppHistoryKind, AppHistoryPage, AppView, CapabilityTab,
  emptyAppHistory, findAppHistoryStep, pushAppHistory, replaceAppHistory,
  type AppHistory, type AppHistoryDestination,
} from './appHistory'
import {
  configPreferenceToApply,
  readAgentConfigPreference,
  readPreferredProjectId,
  saveAgentConfigPreference,
  savePreferredProjectId,
  type AgentConfigCategory,
} from './newChatPreferences'
import { useNextStepSuggestion } from './useNextStepSuggestion'
import { SessionRecoveryBanner } from './SessionRecoveryBanner'
import { sessionRecoveryView, type RecoveredLocalTask } from './sessionRecoveryPresentation'
import type { SessionRecoveryStatus } from '../../shared/session-recovery'
import type { AgentSessionImportInput } from '../../shared/agent-session-history'
import {
  buildAttentionItems,
  emptyAttentionPreferences,
  parseAttentionPreferences,
  visibleAttentionItems,
  type AttentionItem,
  type AttentionKind,
  type AttentionPreferences,
} from '../../shared/attention-center'

const ATTENTION_PREFERENCES_KEY = 'linksense.attentionPreferences.v1'
import {
  deliverPending,
  pendingForTask,
  removePending,
  trackPending,
  type PendingElicitation,
  type PendingPermission,
} from './pendingApprovals'

function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

/** Key for state kept per (task, agent) pair: agent status and session options. */
function pairKey(taskId: string, agent: AgentId): string {
  return `${taskId}/${agent}`
}

/** A chat that has not started. It exists so the agents' sessions and options do. */
const isDraft = (t: Task | null | undefined): boolean => !!t && t.message_count === 0

type ChatRenameTarget =
  | { location: 'local'; id: string; title: string }
  | { location: 'cloud'; id: string; title: string; account: string }

interface NewChatRequest {
  keepCurrentDraft?: boolean
  fromHistory?: boolean
  projectId?: string | null
}

function localPromptTitle(parts: Message['parts'], fallback: string, imageTitle: string): string {
  const text = parts.find(part => part.type === 'text')?.text
  if (text?.trim()) return titleFrom(text, fallback)
  const file = parts.find(part => part.type === 'file')
  return file ? basename(file.path) : imageTitle
}

const NO_TASK = '__none'
const BACKGROUND_EVENT_LIMIT = 500
const PROJECTLESS_TASKS = '__projectless'
const SIDEBAR_KEY = 'linksense.sidebar'
const PROVIDERS_ENABLED_KEY = 'linksense.providers.enabled'
const DEFAULT_PROVIDER_KEY = 'linksense.providers.default'
export const NEXT_STEP_SUGGESTIONS_KEY = 'linksense.next-step-suggestions'
const PROVIDER_SETUP_URLS: Record<CliAgent, string> = {
  claude: 'https://docs.anthropic.com/en/docs/claude-code',
  codex: 'https://github.com/openai/codex',
}

// Heavy screens and the workbench are split out of the initial shell bundle.
// Their chunks load on first use and retry transient chunk failures.
const Settings = lazyNamed<typeof import('./Settings')['Settings']>(() => import('./Settings'), 'Settings')
const CloudWorkspace = lazyNamed<typeof import('./CloudWorkspace')['CloudWorkspace']>(() => import('./CloudWorkspace'), 'CloudWorkspace')
const CapabilitiesPage = lazyNamed<typeof import('./CapabilitiesPage')['CapabilitiesPage']>(() => import('./CapabilitiesPage'), 'CapabilitiesPage')
const AutomationsPage = lazyNamed<typeof import('./AutomationsPage')['AutomationsPage']>(() => import('./AutomationsPage'), 'AutomationsPage')
const KnowledgePage = lazyNamed<typeof import('./KnowledgePage')['KnowledgePage']>(() => import('./KnowledgePage'), 'KnowledgePage')
const WorkbenchPanel = lazyNamed<typeof import('./WorkbenchPanel')['WorkbenchPanel']>(() => import('./WorkbenchPanel'), 'WorkbenchPanel')
const AttentionCenterDialog = lazyNamed<typeof import('./AttentionCenterDialog')['AttentionCenterDialog']>(() => import('./AttentionCenterDialog'), 'AttentionCenterDialog')
const SessionHistoryDialog = lazyNamed<typeof import('./SessionHistoryDialog')['SessionHistoryDialog']>(() => import('./SessionHistoryDialog'), 'SessionHistoryDialog')
const ChatRenameDialog = lazyNamed<typeof import('./ChatRenameDialog')['ChatRenameDialog']>(() => import('./ChatRenameDialog'), 'ChatRenameDialog')
const TaskSearch = lazyNamed<typeof import('./TaskSearch')['TaskSearch']>(() => import('./TaskSearch'), 'TaskSearch')
const QuickOpenFile = lazyNamed<typeof import('./QuickOpenFile')['QuickOpenFile']>(() => import('./QuickOpenFile'), 'QuickOpenFile')
const RewindDialog = lazyNamed<typeof import('./RewindDialog')['RewindDialog']>(() => import('./RewindDialog'), 'RewindDialog')

function readEnabledProviders(): Record<AgentId, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(PROVIDERS_ENABLED_KEY) ?? '{}') as Partial<
      Record<AgentId, boolean>
    >
    return { claude: value.claude === true, codex: value.codex !== false, dsh: value.dsh === true, pi: value.pi === true, 'ai-sdk': value['ai-sdk'] === true }
  } catch {
    return { claude: false, codex: true, dsh: false, pi: false, 'ai-sdk': false }
  }
}

function readDefaultProvider(): AgentId {
  try {
    const saved = localStorage.getItem(DEFAULT_PROVIDER_KEY)
    return localAgentIdSchema.safeParse(saved).data ?? 'codex'
  } catch {
    return 'codex'
  }
}

function readNextStepSuggestionsEnabled(): boolean {
  try {
    return localStorage.getItem(NEXT_STEP_SUGGESTIONS_KEY) !== 'false'
  } catch {
    return true
  }
}

function readSidebar(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== 'closed'
  } catch {
    return true
  }
}

function taskBucket(projectId: string | null): string {
  return projectId ?? PROJECTLESS_TASKS
}

export function App() {
  const { t, i18n } = useTranslation()
  const { cycle: cycleTranscriptView, setMode: setTranscriptView, notify: notifyStatus } = useTranscriptViewControls()
  const [reviewHost, setReviewHost] = useState<HTMLDivElement | null>(null)
  const [agents, setAgents] = useState<Agent[]>([])
  const [setup, setSetup] = useState<{ agent: Agent; draftId?: string } | null>(null)
  const [enabledProviders, setEnabledProviders] =
    useState<Record<AgentId, boolean>>(readEnabledProviders)
  const [defaultProvider, setDefaultProvider] = useState<AgentId>(readDefaultProvider)
  const [draftAgent, setDraftAgent] = useState<AgentId | null>(null)
  const [activeView, setActiveView] = useState<AppView>(AppView.Chat)
  const [appHistory, setAppHistory] = useState<AppHistory>(emptyAppHistory)
  const historyRef = useRef(appHistory)
  const resetAppHistory = useCallback(() => {
    historyRef.current = emptyAppHistory
    setAppHistory(emptyAppHistory)
  }, [])
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>('connection')
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [quickOpenOpen, setQuickOpenOpen] = useState(false)
  const [rewindOpen, setRewindOpen] = useState(false)
  const [rewindBusy, setRewindBusy] = useState(false)
  const [rewindTargetId, setRewindTargetId] = useState<string | null>(null)
  const lastEscAt = useRef(0)
  const [sessionHistoryOpen, setSessionHistoryOpen] = useState(false)
  const [attentionOpen, setAttentionOpen] = useState(false)
  const [attentionPreferences, setAttentionPreferences] = useState<AttentionPreferences>(() => {
    try { return parseAttentionPreferences(localStorage.getItem(ATTENTION_PREFERENCES_KEY)) } catch {
      return emptyAttentionPreferences()
    }
  })
  const [cloudOpen, setCloudOpen] = useState(false)
  const [cloudMounted, setCloudMounted] = useState(false)
  const [cloudTaskId, setCloudTaskId] = useState<string | null>(null)
  const [cloudDraftTransfer, setCloudDraftTransfer] = useState<{
    account: string; text?: string; resource?: CloudResource
  } | null>(null)
  const [localDraftTransfer, setLocalDraftTransfer] = useState<{
    text: string; revision?: boolean; append?: boolean
  } | null>(null)
  const consumeLocalDraftTransfer = useCallback(() => setLocalDraftTransfer(null), [])
  const addLocalReview = useCallback((text: string) => setLocalDraftTransfer({ text, revision: true }), [])
  const [connection, setConnection] = useState<LinkSenseConnectionState | null>(null)
  const [renameTarget, setRenameTarget] = useState<ChatRenameTarget | null>(null)
  const account = cloudAccount(connection)
  const accountRef = useRef(account)
  const [deviceMessageAction, setDeviceMessageAction] = useState<RunningMessageAction>(() => {
    try {
      return localStorage.getItem(runningMessageActionKey) === 'queue' ? 'queue' : 'steer'
    } catch {
      return 'steer'
    }
  })
  const [nextStepSuggestionsEnabled, setNextStepSuggestionsEnabled] = useState(readNextStepSuggestionsEnabled)
  const nextStepSuggestion = useNextStepSuggestion(nextStepSuggestionsEnabled)
  const changeNextStepSuggestions = (enabled: boolean) => {
    try { localStorage.setItem(NEXT_STEP_SUGGESTIONS_KEY, String(enabled)) } catch { /* local preference is best effort */ }
    setNextStepSuggestionsEnabled(enabled)
  }
  const runningMessageAction = (account ? connection?.user?.runningMessageAction : undefined) ?? deviceMessageAction
  const changeRunningMessageAction = async (action: RunningMessageAction) => {
    if (account) {
      const updated = await window.linksense.linksenseSetRunningMessageAction(action, account)
      if (accountRef.current !== account) return
      setConnection(updated)
    } else {
      localStorage.setItem(runningMessageActionKey, action)
      setDeviceMessageAction(action)
    }
  }
  const initialAccount = useRef(true)
  useLayoutEffect(() => {
    if (!connection) return
    if (accountRef.current !== account) {
      accountRef.current = account
      resetAppHistory()
      setCloudTaskId(null)
      setCloudDraftTransfer(null)
      setRenameTarget(current => current?.location === 'cloud' ? null : current)
      if (!account) setCloudOpen(false)
    }
    if (!initialAccount.current) return
    initialAccount.current = false
    if (account && readDraft(localStorage, draftKey('cloud', null, account)) &&
        !readDraft(localStorage, draftKey('local', null)) && activeView === AppView.Chat &&
        !document.querySelector('.composer-area .composer-command-input [role="textbox"]:focus')) {
      setCloudMounted(true)
      setCloudOpen(true)
    }
  }, [account, connection, activeView, resetAppHistory])
  const cloudHistory = useCloudHistory(account, '')
  const cloudVisible = cloudOpen && activeView === AppView.Chat
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference)
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  const [scanningProviders, setScanningProviders] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [tasksByProject, setTasksByProject] = useState<Record<string, Task[]>>({})
  const [recoveryStatus, setRecoveryStatus] = useState<SessionRecoveryStatus | null>(null)
  const recoverySelection = useRef('')
  const selectTaskRef = useRef<(id: string, fromHistory?: boolean) => void>(() => {})
  const [taskId, setTaskId] = useState<string | null>(null)
  const [recentProjectId, setRecentProjectId] = useState<string | null>(() => readPreferredProjectId(localStorage))
  const browserAnnotationDrafts = useBrowserAnnotationDrafts(activeView === AppView.Chat && !cloudOpen, taskId)
  const [messages, setMessages] = useState<Message[]>([])
  const promptHistory = usePromptHistory(messages, taskId)
  const [statuses, setStatuses] = useState<Record<string, AgentStatus>>({})
  const [configs, setConfigs] = useState<Record<string, AgentConfigOption[]>>({})
  const [modelProviders, setModelProviders] = useState<ModelProviderSettingsSummary | null>(null)
  const [modelSources, setModelSources] = useState<Record<string, string>>({})
  const sourceSwitches = useRef(new Map<string, { providerId: string; modelId: string; retried: boolean }>())
  const [commands, setCommands] = useState<Record<string, AvailableCommand[]>>({})
  const [localSkills, setLocalSkills] = useState<{ name: string; description: string }[]>([])
  const configRequests = useRef(new Set<string>())
  const connectionRetries = useRef(new Set<string>())
  const configPreferenceSync = useRef(new Set<string>())
  const [compactingSessions, setCompactingSessions] = useState<ReadonlyMap<string, number>>(new Map())
  const [configuringSessions, setConfiguringSessions] = useState<ReadonlySet<string>>(new Set())
  const [permissions, setPermissions] = useState<PendingPermission[]>([])
  const [elicitations, setElicitations] = useState<PendingElicitation[]>([])
  const [backgroundEvents, setBackgroundEvents] = useState<AgentEvent[]>([])
  const backgroundParts = useMemo(() => backgroundEvents.filter(event => event.task_id === taskId)
    .map(event => {
      if (event.kind === 'runtime.part' && event.data && typeof event.data === 'object' &&
          'part' in event.data && event.data.part && typeof event.data.part === 'object') {
        return event.data.part as Part
      }
      return { type: 'event' as const, kind: event.kind, data: event.data }
    }), [backgroundEvents, taskId])
  const permission = pendingForTask(permissions, taskId)
  const elicitation = pendingForTask(elicitations, taskId)
  const [cancelling, setCancelling] = useState(false)
  const [editingMessage, setEditingMessage] = useState<Message | null>(null)
  const [unreadTasks, setUnreadTasks] = useState<Set<string>>(() => new Set())
  const [workingTasks, setWorkingTasks] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    try { localStorage.setItem(ATTENTION_PREFERENCES_KEY, JSON.stringify(attentionPreferences)) } catch {
      // Private storage can be unavailable; in-memory preferences still apply for this session.
    }
  }, [attentionPreferences])
  const [localQueue, setLocalQueue] = useState<{ taskId: string; items: LocalQueuedMessage[] } | null>(null)
  const queueRead = useRef(0)
  const [coreExited, setCoreExited] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(readSidebar)
  const [workbench, setWorkbench] = useWorkbenchStore()
  const browser = useInAppBrowser()
  const browserScope = cloudVisible
    ? null
    : activeView === AppView.Chat && taskId
      ? localDesktopBrowserScope(taskId)
      : globalDesktopBrowserScope
  useLayoutEffect(() => {
    if (browserScope) browser.selectScope(browserScope)
  }, [browser.selectScope, browserScope])
  const composerDrafts = useRef(new Map<string, LocalComposerDraft>())
  const [localQuote, setLocalQuote] = useState<{ taskId: string; quote: DraftQuote } | null>(null)
  const receiveLocalQuote = useCallback(() => setLocalQuote(null), [])
  const threadPositions = useRef(new Map<string, ThreadPosition>())
  const rememberComposerDraft = useCallback((update: (previous: LocalComposerDraft) => LocalComposerDraft) => {
    if (!taskId) return
    const previous = composerDrafts.current.get(taskId)
    if (previous) composerDrafts.current.set(taskId, update(previous))
  }, [taskId])
  const rememberThreadScroll = useCallback((top: ThreadPosition | null) => {
    if (!taskId) return
    if (top === null) threadPositions.current.delete(taskId)
    else threadPositions.current.set(taskId, top)
  }, [taskId])

  useEffect(() => {
    let active = true
    let updated = false
    void window.linksense.linksenseStatus().then(state => {
      if (active && !updated) setConnection(state)
    }).catch(error => { if (active) setError(userErrorMessage(error, t)) })
    const off = window.linksense.onLinkSenseStatus(state => {
      updated = true
      setConnection(state)
    })
    return () => {
      active = false
      off()
    }
  }, [t])

  const autoPreviewedFiles = useRef(new Set<string>())
  const previewRequestSequence = useRef(0)

  // Latest values, readable from handlers and callbacks without re-creating them.
  const taskRef = useRef<string | null>(null)
  const visibleTask = useRef<string | null>(null)
  useLayoutEffect(() => {
    const id = activeView === AppView.Chat && !cloudOpen ? taskId : null
    visibleTask.current = id
    if (id) setUnreadTasks(previous => {
      if (!previous.has(id)) return previous
      const next = new Set(previous)
      next.delete(id)
      return next
    })
  }, [activeView, taskId, cloudOpen])
  const agentRef = useRef<AgentId | null>(null)
  const optimisticSequence = useRef(0)
  const bootstrapped = useRef(false)
  const tasksRef = useRef<Record<string, Task[]>>({})
  const projectsRef = useRef<Project[]>([])
  useEffect(() => {
    taskRef.current = taskId
  }, [taskId])
  useEffect(() => {
    nextStepSuggestion.clear()
  }, [nextStepSuggestion.clear, taskId])
  useEffect(() => {
    tasksRef.current = tasksByProject
  }, [tasksByProject])
  useEffect(() => {
    projectsRef.current = projects
  }, [projects])

  const fail = useCallback(
    (err: unknown) => setError(userErrorMessage(err, t)),
    [t],
  )

  useEffect(() => {
    let active = true
    void window.linksense.modelProviders().then(result => { if (active) setModelProviders(result) }).catch(fail)
    return () => { active = false }
  }, [fail])

  const finishSourceSwitch = useCallback((key: string) => {
    sourceSwitches.current.delete(key)
    configRequests.current.delete(key)
    setConfiguringSessions(new Set(configRequests.current))
  }, [])

  const applyCommandEvent = useCallback((event: AgentEvent) => {
    if (event.kind !== 'available_commands_update') return
    setCommands((current) => ({
      ...current,
      [pairKey(event.task_id, event.agent)]: commandsFromEventData(event.data),
    }))
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const resolved = resolveThemePreference(theme, systemDark)
    document.documentElement.dataset.theme = resolved
    document.documentElement.style.colorScheme = resolved
    void window.linksense.setTheme(theme).catch(fail)
  }, [fail, systemDark, theme])

  const updateTheme = useCallback((value: ThemePreference) => {
    setTheme(value)
    try {
      localStorage.setItem(THEME_KEY, value)
    } catch {
      // The preference still applies for this app session.
    }
  }, [])

  const providerScan = useRef(0)
  const loadProviders = useCallback(async (rescan = false) => {
    const scan = ++providerScan.current
    const found = await request<Agent[]>('agent.list', { rescan })
    if (scan === providerScan.current) setAgents(found)
    return found
  }, [])

  // CLI settings can change outside the app. Reading defaults should not
  // restart any session. Only an explicit rescan refreshes prepared drafts.
  useEffect(() => {
    if (activeView === AppView.Settings && (settingsCategory === 'models' || settingsCategory === 'device'))
      void loadProviders().catch(fail)
  }, [activeView, settingsCategory, loadProviders, fail])

  const chooseDefaultProvider = useCallback((id: AgentId) => {
    setDefaultProvider(id)
    try {
      localStorage.setItem(DEFAULT_PROVIDER_KEY, id)
    } catch {
      // The choice still applies for this session.
    }
  }, [])

  const updateProviderEnabled = useCallback((id: AgentId, enabled: boolean) => {
    setEnabledProviders((current) => {
      const next = { ...current, [id]: enabled }
      try {
        localStorage.setItem(PROVIDERS_ENABLED_KEY, JSON.stringify(next))
      } catch {
        // The preference still applies for this app session.
      }
      return next
    })
    if (enabled) {
      void loadProviders().catch(fail)
    } else if (defaultProvider === id) {
      const fallback = agents.find(
        (candidate) => candidate.id !== id && candidate.available && enabledProviders[candidate.id],
      )
      if (fallback) chooseDefaultProvider(fallback.id)
    }
    if (!enabled) {
      void request('agent.disconnect', { agent: id }).catch(fail)
      setStatuses((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.endsWith(`/${id}`)),
        ),
      )
      setConfigs((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.endsWith(`/${id}`)),
        ),
      )
      setCommands((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key]) => !key.endsWith(`/${id}`)),
        ),
      )
    }
  }, [agents, defaultProvider, enabledProviders, fail, chooseDefaultProvider, loadProviders])

  const rescanProviders = useCallback(async () => {
    const startedAt = performance.now()
    setScanningProviders(true)
    setError(null)
    try {
      const found = await loadProviders(true)
      await Promise.all(found.filter(item => item.available && enabledProviders[item.id]).map(item =>
        request('agent.refresh_model_drafts', { agent: item.id })))
      // Settings hides the chat, but its prepared session still belongs to the selected task.
      const target = agentRef.current
      if (taskId && taskRef.current === taskId && target && enabledProviders[target] &&
          statuses[pairKey(taskId, target)]?.state === 'exited' && found.some(item => item.id === target && item.available)) {
        await request('agent.connect', { task_id: taskId, agent: target })
      }
    } catch (err) {
      fail(err)
    } finally {
      // Keep fast local scans visible long enough to register as feedback.
      const remaining = 450 - (performance.now() - startedAt)
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
      setScanningProviders(false)
    }
  }, [enabledProviders, fail, loadProviders, statuses, taskId])

  const openProviderSetup = useCallback(
    async (id: AgentId) => {
      if (requiresCli(id)) await browser.open(PROVIDER_SETUP_URLS[id])
    },
    [browser.open],
  )

  const markTaskWorking = useCallback((id: string, working: boolean) => {
    setWorkingTasks((current) => {
      if (current.has(id) === working) return current
      const next = new Set(current)
      if (working) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const loadTasks = useCallback(async (projectId: string | null): Promise<Task[]> => {
    const t = await request<Task[]>('task.list', { project_id: projectId })
    const bucket = taskBucket(projectId)
    setTasksByProject((prev) => {
      const next = { ...prev, [bucket]: t }
      tasksRef.current = next
      return next
    })
    return t
  }, [])

  // The core purges empty tasks on startup. Keep the unsent composer independent of that ID.
  const unsent = useRef<LocalComposerDraft | null>(null)
  const draftSequence = useRef(0)
  const openDraft = useCallback(async (projectId: string | null, known?: Task[]) => {
    const sequence = ++draftSequence.current
    const bucket = taskBucket(projectId)
    const list = known ?? tasksRef.current[bucket] ?? []
    let task = list.find((t) => t.message_count === 0) ?? null
    if (!task) {
      const created = await request<Task>('task.create', {
        project_id: projectId,
        title: t('app.newChat'),
      })
      task = created
      setTasksByProject((prev) => ({
        ...prev,
        [bucket]: [created, ...(prev[bucket] ?? [])],
      }))
    }
    if (sequence !== draftSequence.current) return
    const saved = readDraft(localStorage, draftKey('local', null))
    setDraftAgent(unsent.current?.agent ?? saved?.agent ?? null)
    composerDrafts.current.set(task.id, unsent.current ?? {
      text: saved?.text ?? '', attachments: [], missingFiles: saved?.fileNames, quotes: saved?.quotes, mentions: saved?.mentions,
    })
    unsent.current = null
    taskRef.current = task.id
    setTaskId(task.id)
    setMessages([])
  }, [t])

  /** Leaving an unsent new chat deletes it; core also purges leftovers on startup. */
  const dropIfDraft = useCallback((id: string | null) => {
    const task = Object.values(tasksRef.current)
      .flat()
      .find((t) => t.id === id)
    if (!task || !isDraft(task)) return
    unsent.current = composerDrafts.current.get(task.id) ?? null
    composerDrafts.current.delete(task.id)
    threadPositions.current.delete(task.id)
    const bucket = taskBucket(task.project_id)
    setTasksByProject((prev) => ({
      ...prev,
      [bucket]: (prev[bucket] ?? []).filter((t) => t.id !== task.id),
    }))
    request('task.delete', { task_id: task.id }).catch(() => {})
  }, [])

  // Restore persisted file previews once the host is reachable. Layout-only
  // tabs are already restored synchronously by the workbench store.
  const workbenchHydrationStarted = useRef(false)
  useEffect(() => {
    if (workbenchHydrationStarted.current) return
    workbenchHydrationStarted.current = true
    void appWorkbenchStore.hydrateFileTabs({
      artifact: (taskId, path) => window.linksense.inspectArtifact(taskId, { path }),
      projectFile: (taskId, path) => window.linksense.inspectProjectFile(taskId, { path }),
    })
  }, [])

  // Show the draft before unrelated project histories finish loading.
  useEffect(() => {
    // React Strict Mode intentionally replays effects in development. Creating a draft
    // is not idempotent, so guard the one-time boot sequence explicitly.
    if (bootstrapped.current) return
    bootstrapped.current = true
    void loadProviders().catch(fail)
    Promise.all([
      request<Project[]>('project.list'),
      window.linksense.sessionRecoveryStatus().catch(() => null),
    ])
      .then(async ([ps, recovery]) => {
        setRecoveryStatus(recovery)
        setProjects(ps)
        const savedDraft = readDraft(localStorage, draftKey('local', null))
        const recoveryProject = recovery?.lastProjectId
          ? ps.find(project => project.id === recovery.lastProjectId)?.id ?? null
          : null
        const preferredProject = savedDraft
          ? savedDraft.projectId ?? null
          : recoveryProject ?? readPreferredProjectId(localStorage)
        const initial = ps.find(project => project.id === preferredProject)?.id ?? null
        const buckets = await Promise.all(
          [initial, ...(initial === null ? [] : [null]), ...ps.map(project => project.id).filter(id => id !== initial)]
            .map(async id => [id, await loadTasks(id)] as const),
        )
        const allTasks = buckets.flatMap(([, list]) => list)
        const initialTasks = buckets.find(([id]) => id === initial)?.[1] ?? []
        const restoredTask = !savedDraft && recovery?.lastActiveTaskId
          ? allTasks.find(task => task.id === recovery.lastActiveTaskId && !isDraft(task)) ?? null
          : null
        if (restoredTask) {
          const saved = readDraft(localStorage, draftKey('local', restoredTask.id))
          composerDrafts.current.set(restoredTask.id, {
            text: saved?.text ?? '', attachments: [], missingFiles: saved?.fileNames, quotes: saved?.quotes, mentions: saved?.mentions,
          })
          taskRef.current = restoredTask.id
          setTaskId(restoredTask.id)
          setRecentProjectId(restoredTask.project_id)
          savePreferredProjectId(localStorage, restoredTask.project_id)
        } else if (!taskRef.current) {
          await openDraft(initial, initialTasks)
        }
        // Restored tabs can outlive the tasks that owned them; prune once every
        // project's task list has been loaded.
        appWorkbenchStore.retainTasks(new Set(allTasks.map(task => task.id)))
      })
      .catch(fail)
      .finally(() => {
        // Boot restore has settled: flush UI-state writes that were held back.
        rendererHydration.markHydrated()
      })
  }, [fail, loadProviders, loadTasks, openDraft])

  // Load history when a chat with messages is selected.
  useEffect(() => {
    if (!taskId) return
    const task = Object.values(tasksRef.current)
      .flat()
      .find((t) => t.id === taskId)
    if (isDraft(task)) return
    let live = true
    request<Message[]>('chat.history', { task_id: taskId })
      .then((m) => {
        if (live) setMessages(previous => mergeLoadedHistory(m, previous))
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [taskId, fail])

  const refreshLocalQueue = useCallback(async (id: string) => {
    if (id !== taskRef.current) return
    const read = ++queueRead.current
    try {
      const items = await request<LocalQueuedMessage[]>('chat.queue.list', { task_id: id })
      if (queueRead.current === read && taskRef.current === id) setLocalQueue({ taskId: id, items })
    } catch (error) {
      if (queueRead.current === read && taskRef.current === id) fail(error)
    }
  }, [fail])

  useEffect(() => {
    if (taskId) void refreshLocalQueue(taskId)
  }, [refreshLocalQueue, taskId])

  useLayoutEffect(() => {
    setBackgroundEvents(previous => previous.filter(event => event.task_id === taskId))
  }, [taskId])

  // Session commands and skills are independent ACP events, not chat messages.
  useEffect(() => {
    if (!taskId) return
    let live = true
    request<AgentEvent[]>('chat.events', { task_id: taskId })
      .then((events) => {
        if (!live) return
        const activity = events.filter(event => isRuntimeActivity(event.kind) || isContextUsageEvent(event.kind) || event.kind === 'runtime.part')
        setBackgroundEvents(previous => [...new Map([...activity, ...previous].map(event => [event.id, event])).values()])
        for (const event of events) applyCommandEvent(event)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [applyCommandEvent, fail, taskId])

  /** Move a task to the top of its project after activity, counting new messages. */
  const bumpTask = useCallback((id: string, added = 0, agent?: AgentId) => {
    const now = new Date().toISOString()
    setTasksByProject(previous => bumpLocalTask(previous, id, now, added, agent))
  }, [])

  /** Replays can shorten a transcript, so update its count rather than applying a delta. */
  const setTaskActivity = useCallback((id: string, messageCount: number, title?: string, expectedTitle?: string) => {
    const now = new Date().toISOString()
    setTasksByProject((prev) => {
      const next = { ...prev }
      for (const pid of Object.keys(next)) {
        if (!next[pid].some((t) => t.id === id)) continue
        next[pid] = next[pid]
          .map((t) =>
            t.id === id
              ? {
                  ...t,
                  title: expectedTitle === undefined || t.title === expectedTitle ? title ?? t.title : t.title,
                  updated_at: now,
                  message_count: messageCount,
                }
              : t,
          )
          .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || b.updated_at.localeCompare(a.updated_at))
      }
      return next
    })
  }, [])

  // Core notifications, permission requests, and exit.
  useEffect(() => {
    let frame: UpdateFrame = new Map()
    let scheduled: number | null = null
    const flush = () => {
      if (scheduled !== null) cancelAnimationFrame(scheduled)
      scheduled = null
      if (!frame.size) return
      const updates = frame
      frame = new Map()
      const task = taskRef.current
      const activeAgent = agentRef.current
      if (task) setMessages(current => applyUpdates(current, updates, task, activeAgent))
    }
    let receivedActivity: Set<string> | null = new Set()
    let listening = true
    const activity = (id: string, active: boolean) => {
      receivedActivity?.add(id)
      markTaskWorking(id, active)
    }
    const offNotification = window.linksense.onNotification((n) => {
      switch (n.method) {
        case 'handoff.messages.accepted': {
          const { task_id: incomingTaskId } = n.params as { task_id: string }
          bumpTask(incomingTaskId, 2)
          if (incomingTaskId === taskRef.current) {
            void request<Message[]>('chat.history', { task_id: incomingTaskId }).then(history => {
              if (incomingTaskId !== taskRef.current) return
              setMessages(previous => mergeLoadedHistory(history, previous))
            }).catch(fail)
          }
          return
        }
        case 'runtime.request.closed': {
          const id = (n.params as { request_id: string }).request_id
          setPermissions(previous => removePending(previous, id))
          setElicitations(previous => removePending(previous, id))
          return
        }
        case 'chat.queue.changed': {
          void refreshLocalQueue((n.params as { task_id: string }).task_id)
          return
        }
        case 'chat.started': {
          const started = n.params as ChatStarted
          activity(started.task_id, true)
          bumpTask(started.task_id, started.pending_id ? 2 : 0, started.agent)
          if (!started.pending_id) return
          void refreshLocalQueue(started.task_id)
          if (started.task_id === taskRef.current) {
            void request<Message[]>('chat.history', { task_id: started.task_id }).then(history => {
              if (taskRef.current !== started.task_id) return
              setMessages(previous => mergeLoadedHistory(history, previous))
            }).catch(fail)
          }
          return
        }
        case 'chat.update': {
          const u = n.params as ChatUpdate
          activity(u.task_id, true)
          if (u.task_id !== taskRef.current) return
          collectUpdate(frame, u)
          if (scheduled === null) scheduled = requestAnimationFrame(flush)
          return
        }
        case 'chat.done': {
          flush()
          const d = n.params as ChatDone
          activity(d.task_id, false)
          if (d.status === 'done' && d.task_id !== visibleTask.current) {
            setUnreadTasks(previous => new Set(previous).add(d.task_id))
          }
          bumpTask(d.task_id)
          if (d.task_id !== taskRef.current) return
          setCancelling(false)
          setMessages((prev) => applyDone(prev, d, agentRef.current))
          if (d.status === 'done') {
            const completedAgent = agentRef.current
            window.setTimeout(() => {
              if (taskRef.current !== d.task_id) return
              nextStepSuggestion.request({
                location: 'local',
                targetId: d.task_id,
                turnId: d.message_id,
                agent: completedAgent ?? undefined,
              })
            }, 0)
          }
          return
        }
        case 'chat.event': {
          const e = n.params as AgentEvent
          applyCommandEvent(e)
          if (e.task_id === taskRef.current && (isRuntimeActivity(e.kind) || isContextUsageEvent(e.kind) || e.kind === 'runtime.part')) {
            setBackgroundEvents(previous => {
              // Runtime activity is display-only; keep memory bounded on long turns.
              const start = previous.length >= BACKGROUND_EVENT_LIMIT ? previous.length - BACKGROUND_EVENT_LIMIT + 1 : 0
              return [...previous.slice(start), e]
            })
          }
          if (import.meta.env.DEV) {
            console.log(`[chat.event] ${e.agent} ${e.kind}`, e.task_id)
          }
          return
        }
        case 'agent.status': {
          const s = n.params as AgentStatus
          const key = pairKey(s.task_id, s.agent)
          setStatuses((prev) => ({ ...prev, [key]: s }))
          const pending = sourceSwitches.current.get(key)
          if (s.state === 'exited' && pending) {
            if (!pending.retried) {
              pending.retried = true
              void request('agent.connect', { task_id: s.task_id, agent: s.agent }).catch(error => {
                finishSourceSwitch(key)
                fail(error)
              })
            } else finishSourceSwitch(key)
          }
          if (s.state === 'exited' || s.state === 'starting') {
            // Options belong to the session that just went away.
            setConfigs((prev) => {
              const next = { ...prev }
              delete next[pairKey(s.task_id, s.agent)]
              return next
            })
            setCommands((prev) => {
              const next = { ...prev }
              delete next[pairKey(s.task_id, s.agent)]
              return next
            })
          }
          return
        }
        case 'agent.config': {
          const c = n.params as AgentConfig
          const key = pairKey(c.task_id, c.agent)
          const providerId = c.provider_id ?? ''
          setModelSources(previous => ({ ...previous, [key]: providerId }))
          setConfigs((prev) => ({ ...prev, [key]: c.options }))
          const pending = sourceSwitches.current.get(key)
          const model = c.options.find(option => option.type === 'select' && option.category === 'model')
          if (pending && pending.providerId === providerId &&
              model?.type === 'select' &&
                model.current_value === pending.modelId) {
            finishSourceSwitch(key)
          }
          return
        }
        case 'model.providers.changed':
          setModelProviders(n.params as ModelProviderSettingsSummary)
          return
      }
    })
    void request<string[]>('chat.active', {}).then(ids => {
      const touched = receivedActivity
      receivedActivity = null
      if (!listening || !touched) return
      for (const id of ids) if (!touched.has(id)) markTaskWorking(id, true)
    }).catch(fail)
    const offPermission = window.linksense.onPermissionRequest((req, respond) => {
      setPermissions(previous => trackPending(previous, { request: req, respond }))
    })
    const offElicitation = window.linksense.onElicitationRequest((req, respond) => {
      setElicitations(previous => trackPending(previous, { request: req, respond }))
    })
    const offExit = window.linksense.onCoreExited((exit) => {
      receivedActivity = null
      flush()
      setPermissions([])
      setElicitations([])
      setWorkingTasks(new Set())
      setCoreExited(
        `Core exited (code ${exit.code ?? '-'}, signal ${exit.signal ?? '-'}). Restart LinkSense.`,
      )
    })
    return () => {
      listening = false
      if (scheduled !== null) cancelAnimationFrame(scheduled)
      offNotification()
      offPermission()
      offElicitation()
      offExit()
    }
  }, [applyCommandEvent, bumpTask, fail, finishSourceSwitch, markTaskWorking, nextStepSuggestion.request,
    refreshLocalQueue])

  const task = taskId
    ? (Object.values(tasksByProject)
        .flat()
        .find((t) => t.id === taskId) ?? null)
    : null
  const draft = !task || isDraft(task)
  const entry = appHistory.entries[appHistory.index]
  const capabilityTab = entry?.kind === AppHistoryKind.Page && entry.view === AppHistoryPage.Capabilities ? entry.tab ?? CapabilityTab.Applications : CapabilityTab.Applications
  const currentDestinationRef = useRef<AppHistoryDestination | null>(null)
  useLayoutEffect(() => {
    currentDestinationRef.current = activeView === AppView.Settings
      ? { kind: AppHistoryKind.Settings }
      : activeView === AppView.Chat
        ? cloudOpen
          ? { kind: AppHistoryKind.Cloud, conversationId: cloudTaskId }
          : draft
            ? { kind: AppHistoryKind.LocalNew, projectId: task?.project_id ?? null }
            : taskId ? { kind: AppHistoryKind.LocalTask, taskId } : null
        : activeView === AppView.Capabilities
          ? { kind: AppHistoryKind.Page, view: activeView, tab: capabilityTab }
          : { kind: AppHistoryKind.Page, view: activeView }
  }, [activeView, capabilityTab, cloudOpen, cloudTaskId, draft, task, taskId])
  const publishHistory = useCallback((next: AppHistory) => {
    if (next === historyRef.current) return
    historyRef.current = next
    setAppHistory(next)
  }, [])
  const recordNavigation = useCallback((destination: AppHistoryDestination) => {
    let history = historyRef.current
    if (history.entries.length === 0) {
      const current = currentDestinationRef.current
      if (current) history = pushAppHistory(history, current)
    }
    history = pushAppHistory(history, destination)
    currentDestinationRef.current = destination
    publishHistory(history)
  }, [publishHistory])
  const replaceCurrentDestination = useCallback((destination: AppHistoryDestination) => {
    currentDestinationRef.current = destination
    publishHistory(replaceAppHistory(historyRef.current, destination))
  }, [publishHistory])
  // Disabled providers can be set up here, but never participate in execution or handoff.
  const composerAgents = useMemo(() => agents.map((candidate) => ({
    ...candidate,
    available: candidate.available && enabledProviders[candidate.id],
  })), [agents, enabledProviders])
  const available = useMemo(() => composerAgents.filter(candidate => candidate.available), [composerAgents])
  useLayoutEffect(() => {
    void window.linksense.setDesktopHandoffAgents(available.map(candidate => candidate.id)).catch(fail)
  }, [available, fail])
  const isAvailable = (id: AgentId | null | undefined): id is AgentId =>
    !!id && available.some((a) => a.id === id)
  // A missing executable must not silently route a draft to a different provider.
  const localDefault = enabledProviders[defaultProvider] ? defaultProvider : (available[0]?.id ?? null)
  const preferred = localTaskAgent({ draft, messages, draftAgent, deviceDefault: localDefault })
  const agent = isAvailable(preferred) ? preferred : null

  /** Replace a user turn and replay from there. Later transcript turns are intentionally
   * replaced; working-tree edits are not rolled back. */
  const editAndResend = async (
    source: Message,
    text: string,
    attachments: Attachment[],
  ): Promise<boolean> => {
    nextStepSuggestion.clear()
    const id = taskRef.current
    if (!agent || !id || source.task_id !== id || configRequests.current.has(pairKey(id, agent))) return false
    const index = messages.findIndex((message) => message.id === source.id)
    if (index < 0 || source.role !== 'user' || messages.some((m) => m.status === 'streaming')) {
      return false
    }
    const originalMessages = messages
    const originalTask = currentTask()
    const prefix = messages.slice(0, index)
    const optimisticKey = ++optimisticSequence.current
    // Keep the edited row mounted while the request is in flight so a failed RPC can
    // restore the exact draft (including attachment changes) instead of resetting it.
    const temporaryUserId = source.id
    const temporaryAssistantId = `optimistic-edit-assistant-${optimisticKey}`
    const now = new Date().toISOString()
    const parts = partsFrom(text, attachments)
    const nextMessages: Message[] = [
      ...prefix,
      {
        id: temporaryUserId,
        task_id: id,
        role: 'user',
        agent,
        parts,
        created_at: now,
        status: 'done',
      },
      {
        id: temporaryAssistantId,
        task_id: id,
        role: 'assistant',
        agent,
        parts: [],
        created_at: now,
        status: 'streaming',
      },
    ]
    const previousFallback = prefix.length === 0 ? localPromptTitle(source.parts, t('app.newChat'), t('chat.imageTitle')) : undefined
    const nextTitle = previousFallback !== undefined && originalTask?.title === previousFallback
      ? localPromptTitle(parts, t('app.newChat'), t('chat.imageTitle')) : undefined

    setError(null)
    markTaskWorking(id, true)
    setMessages(nextMessages)
    setTaskActivity(id, nextMessages.length, nextTitle)
    try {
      const result = await request<{ user_message_id: string; assistant_message_id: string }>(
        'chat.edit',
        { task_id: id, message_id: source.id, agent, text, attachments },
      )
      setMessages((prev) =>
        reconcileSentMessages(
          prev,
          temporaryUserId,
          temporaryAssistantId,
          result.user_message_id,
          result.assistant_message_id,
          agent,
        ),
      )
      setEditingMessage(null)
      if (nextTitle && previousFallback) {
        void persistAutomaticTitle(id, nextTitle, previousFallback).catch(fail)
      }
      return true
    } catch (err) {
      markTaskWorking(id, false)
      setMessages(originalMessages)
      setTaskActivity(id, originalMessages.length, nextTitle ? originalTask?.title : undefined, nextTitle)
      fail(err)
      return false
    }
  }

  const retry = async (source: Message): Promise<void> => {
    nextStepSuggestion.clear()
    const id = taskRef.current
    const targetAgent = agent
    if (!targetAgent || !id || source.task_id !== id || source.role !== 'assistant' ||
      configRequests.current.has(pairKey(id, targetAgent))) return
    if (messages.some((message) => message.status === 'streaming')) return
    const index = messages.findIndex((message) => message.id === source.id)
    if (index < 1 || messages[index - 1]?.role !== 'user') return
    const originalMessages = messages
    const prefix = messages.slice(0, index)
    const optimisticKey = ++optimisticSequence.current
    const temporaryAssistantId = `optimistic-retry-assistant-${optimisticKey}`
    const nextMessages: Message[] = [
      ...prefix,
      {
        id: temporaryAssistantId,
        task_id: id,
        role: 'assistant',
        agent: targetAgent,
        parts: [],
        created_at: new Date().toISOString(),
        status: 'streaming',
        revisions: [...(source.revisions ?? []), archivedMessageVersion(source)],
      },
    ]
    setError(null)
    markTaskWorking(id, true)
    setMessages(nextMessages)
    setTaskActivity(id, nextMessages.length)
    try {
      const result = await request<{ assistant_message_id: string }>('chat.retry', {
        task_id: id,
        message_id: source.id,
        agent: targetAgent,
      })
      setMessages((prev) =>
        reconcileAssistant(prev, temporaryAssistantId, result.assistant_message_id, targetAgent),
      )
    } catch (err) {
      markTaskWorking(id, false)
      setMessages(originalMessages)
      setTaskActivity(id, originalMessages.length)
      fail(err)
    }
  }

  const cancel = useCallback(() => {
    if (!taskId || cancelling) return
    setCancelling(true)
    if (permission) {
      void permission.respond(null)
      setPermissions(previous => removePending(previous, permission.request.request_id))
    }
    if (elicitation) {
      void elicitation.respond({ action: 'cancel' })
      setElicitations(previous => removePending(previous, elicitation.request.request_id))
    }
    request('chat.cancel', { task_id: taskId }).catch((err) => {
      setCancelling(false)
      fail(err)
    })
  }, [taskId, cancelling, elicitation, permission, fail])

  const setConfig = useCallback(
    async (target: AgentId, configId: string, value: string | boolean) => {
      if (!taskId || taskRef.current !== taskId) return
      const key = pairKey(taskId, target)
      const option = configs[key]?.find(candidate => candidate.id === configId && candidate.type === 'select')
      const preferenceCategory: AgentConfigCategory | null = option?.category === 'mode'
        ? option.category : null
      const pending = configRequests.current
      if (pending.has(key)) return
      pending.add(key)
      setConfiguringSessions(new Set(pending))
      setError(null)
      try {
        await request('agent.set_config', {
          task_id: taskId,
          agent: target,
          config_id: configId,
          value,
        })
        if (preferenceCategory && typeof value === 'string') {
          saveAgentConfigPreference(localStorage, target, preferenceCategory, value)
        }
      } catch (err) {
        if (taskRef.current === taskId) fail(err)
      } finally {
        pending.delete(key)
        setConfiguringSessions(new Set(pending))
      }
    },
    [taskId, configs, fail],
  )

  const chooseModelSource = useCallback(async (target: AgentId, providerId: string, modelId: string) => {
    if (!taskId || taskRef.current !== taskId) return
    const key = pairKey(taskId, target)
    if (!canSelectModelSource(draft, statuses[key]?.detail)) return
    if (configRequests.current.has(key)) return
    configRequests.current.add(key)
    sourceSwitches.current.set(key, { providerId, modelId, retried: false })
    setConfiguringSessions(new Set(configRequests.current))
    setError(null)
    try {
      await request('agent.select_model_source', {
        task_id: taskId, agent: target, provider_id: providerId, model_id: modelId,
        ...(!draft && { replace_unavailable: true }),
      })
      setPreparedTask(taskId)
    } catch (error) {
      finishSourceSwitch(key)
      if (taskRef.current === taskId) fail(error)
    }
  }, [taskId, draft, statuses, fail, finishSourceSwitch])

  useEffect(() => {
    if (!taskId || !draft || !agent) return
    const key = pairKey(taskId, agent)
    if (configRequests.current.has(key)) return
    const target = configPreferenceToApply(configs[key], 'mode', readAgentConfigPreference(localStorage, agent, 'mode'))
    if (!target) return
    const syncKey = `${key}:mode:${target.configId}:${target.value}`
    if (configPreferenceSync.current.has(syncKey)) return
    configPreferenceSync.current.add(syncKey)
    void setConfig(agent, target.configId, target.value)
  }, [agent, configs, draft, setConfig, taskId])

  const resolvePermission = useCallback(
    async (optionId: string | null): Promise<boolean> => {
      if (!permission) return false
      const delivery = await deliverPending(permission, { option_id: optionId })
      if (!delivery.ok && delivery.reason === 'unavailable') return false
      setPermissions(previous => removePending(previous, permission.request.request_id))
      if (!delivery.ok) setError(t('permission.card.closed'))
      return true
    },
    [permission, t],
  )

  const resolveElicitation = useCallback(
    async (response: ElicitationResponse): Promise<boolean> => {
      if (!elicitation) return false
      const delivery = await deliverPending(elicitation, response)
      if (!delivery.ok && delivery.reason === 'unavailable') return false
      setElicitations(previous => removePending(previous, elicitation.request.request_id))
      if (!delivery.ok) setError(t('permission.card.closed'))
      return true
    },
    [elicitation, t],
  )

  const draftProjectId = draft ? (task?.project_id ?? null) : null
  const allLocalTasks = useMemo(() => Object.values(tasksByProject).flat(), [tasksByProject])
  const recoveryView = useMemo(
    () => sessionRecoveryView(recoveryStatus, allLocalTasks, t('sessionRecovery.untitled')),
    [allLocalTasks, recoveryStatus, t],
  )
  useEffect(() => {
    if (activeView !== AppView.Chat || cloudOpen) return
    const selectedTaskId = task && !draft ? task.id : null
    const projectId = task?.project_id ?? draftProjectId ?? null
    const signature = `${selectedTaskId ?? ''}:${projectId ?? ''}`
    if (recoverySelection.current === signature) return
    recoverySelection.current = signature
    void window.linksense.sessionRecoverySelect({ taskId: selectedTaskId, projectId }).catch(() => {})
  }, [activeView, cloudOpen, draft, draftProjectId, task])
  const project = task?.project_id ? projects.find(project => project.id === task.project_id) : undefined
  const projectPath = project?.path ?? null

  // Load linked/project skills for the slash menu without waiting for a turn to run.
  useEffect(() => {
    if (cloudVisible || activeView !== AppView.Chat) return
    let live = true
    window.linksense.skillCommands(taskId, agent)
      .then(items => { if (live) setLocalSkills(items) })
      .catch(() => { if (live) setLocalSkills([]) })
    return () => { live = false }
  }, [cloudVisible, activeView, taskId, projectPath, agent])

  // Merge session commands with skill commands so both `/name` and `$name` find skills.
  const mergedCommands = useMemo(() => {
    const session = agent && taskId ? commands[pairKey(taskId, agent)] ?? [] : []
    const map = new Map(session.map(command => [command.name, command]))
    for (const skill of localSkills) {
      if (!map.has(skill.name)) map.set(skill.name, skill)
    }
    return [...map.values()]
  }, [commands, taskId, agent, localSkills])
  const contextUsage = useMemo(() => selectLocalContextUsage(messages, backgroundEvents, taskId, preferred),
    [messages, backgroundEvents, taskId, preferred])
  const lastCompactionAt = useMemo(() => selectLocalCompaction(messages, backgroundEvents, taskId, preferred),
    [messages, backgroundEvents, taskId, preferred])
  const contextCompactions = useMemo(() => selectStandaloneCompactions(messages, backgroundEvents, taskId),
    [messages, backgroundEvents, taskId])
  const compactionStartedAt = taskId && agent ? compactingSessions.get(pairKey(taskId, agent)) : undefined
  const compacting = compactionStartedAt !== undefined
  const showCompacting = compacting && (!lastCompactionAt || Date.parse(lastCompactionAt) < compactionStartedAt)
  const preferredName = agents.find(item => item.id === preferred)?.name
  function chooseDraftAgent(next: AgentId) {
    if (!draft || !taskId || taskRef.current !== taskId) return
    if (agent && next !== agent && modelOption?.type === 'select') {
      const providerId = modelSources[pairKey(taskId, agent)]
      const provider = modelProviders?.providers.find(item => item.id === providerId)
      const current = configuredModels(provider).find(candidate =>
        candidate.id === modelOption.current_value)
      if (current) void chooseModelSource(next, providerId, current.id)
    }
    chooseDefaultProvider(next)
    setDraftAgent(next)
    setPreparedTask(taskId)
    setError(null)
  }

  function showSetup(id: AgentId, draftId?: string) {
    const target = agents.find(item => item.id === id)
    if (target?.runtime?.source === 'builtin') {
      if (!target.available) return
      updateProviderEnabled(id, true)
      if (draftId && taskRef.current === draftId && draft) {
        chooseDraftAgent(id)
      }
    } else if (target?.runtime) setSetup({ agent: target, draftId })
    else void openProviderSetup(id).catch(fail)
  }

  useEffect(() => {
    agentRef.current = agent
  }, [agent])

  const [preparedTask, setPreparedTask] = useState<string | null>(null)
  useEffect(() => {
    if (!taskId || !agent || taskId !== preparedTask || configRequests.current.has(pairKey(taskId, agent))) return
    request('agent.connect', { task_id: taskId, agent }).catch(fail)
  }, [taskId, agent, preparedTask, fail])

  // A rejected gateway left no live worker to refresh when settings were saved.
  const reconnectGateway = useEffectEvent(() => {
    if (!taskId || !agent || taskId !== preparedTask || cloudOpen) return
    const status = statuses[pairKey(taskId, agent)]
    if (status?.state === 'exited' && (magpieFailureSchema.safeParse(splitFailureMessage(status.detail ?? '').code).success ||
        status.detail?.startsWith('MODEL_PROVIDER_'))) {
      request('agent.connect', { task_id: taskId, agent }).catch(fail)
    }
  })
  useEffect(() => {
    if (activeView === AppView.Chat) reconnectGateway()
  }, [activeView, modelProviders])

  const updateSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpen(open)
    try {
      localStorage.setItem(SIDEBAR_KEY, open ? 'open' : 'closed')
    } catch {
      // Per-viewer convenience only.
    }
  }, [])
  const toggleSidebar = () => updateSidebarOpen(!sidebarOpen)
  const settingsSearch = useSettingsSearch(activeView === AppView.Settings, sidebarOpen, updateSidebarOpen)
  // Keep only the latest destination while the current form decides whether
  // it can close. Even reselecting the current item supersedes an earlier click.
  const pendingNavigation = useRef<(() => void) | null>(null)
  const [draftState, setDraftState] = useState<DraftState>('clean')
  const [discardOpen, setDiscardOpen] = useState(false)
  const leaveSettings = (proceed: () => void) => {
    if (activeView === AppView.Settings && draftState !== 'clean') {
      if (draftState === 'saving') return
      pendingNavigation.current = proceed
      setDiscardOpen(true)
      return
    }
    if (activeView !== AppView.Settings || !account) {
      proceed()
      return
    }
    const checking = pendingNavigation.current !== null
    pendingNavigation.current = proceed
    if (checking) return
    void window.linksense.canLeaveSettings().then(allowed => {
      const latest = pendingNavigation.current
      pendingNavigation.current = null
      if (allowed && account === accountRef.current) latest?.()
    }, error => {
      pendingNavigation.current = null
      fail(error)
    })
  }
  const changeSettings = (next: SettingsCategory) => {
    if (next !== settingsCategory || pendingNavigation.current) leaveSettings(() => setSettingsCategory(next))
  }

  const currentTask = useCallback(
    () =>
      Object.values(tasksRef.current)
        .flat()
        .find((t) => t.id === taskRef.current) ?? null,
    [],
  )

  const rememberedProjectId = useCallback(() => {
    const saved = readPreferredProjectId(localStorage)
    return saved && projectsRef.current.some(project => project.id === saved) ? saved : null
  }, [])

  const newChat = useCallback((request: NewChatRequest = {}) => {
    setCloudOpen(false)
    setActiveView(AppView.Chat)
    const current = currentTask()
    const explicitProject = Object.prototype.hasOwnProperty.call(request, 'projectId')
    const projectId = explicitProject
      ? request.projectId ?? null
      : request.keepCurrentDraft
        ? isDraft(current) ? current?.project_id ?? null : rememberedProjectId()
        : current?.project_id ?? rememberedProjectId()
    if (current && isDraft(current) && current.project_id === projectId) {
      if (!request.fromHistory) recordNavigation({ kind: AppHistoryKind.LocalNew, projectId })
      return
    }
    if (!request.fromHistory) recordNavigation({ kind: AppHistoryKind.LocalNew, projectId })
    dropIfDraft(taskRef.current)
    setEditingMessage(null)
    void openDraft(projectId).catch(fail)
  }, [currentTask, dropIfDraft, fail, openDraft, recordNavigation, rememberedProjectId])

  const selectTask = useCallback(
    (id: string, fromHistory = false) => {
      setCloudOpen(false)
      setActiveView(AppView.Chat)
      ++draftSequence.current
      if (!fromHistory) {
        const selected = Object.values(tasksRef.current).flat().find(task => task.id === id)
        recordNavigation(isDraft(selected)
          ? { kind: AppHistoryKind.LocalNew, projectId: selected?.project_id ?? null }
          : { kind: AppHistoryKind.LocalTask, taskId: id })
      }
      if (id === taskRef.current) return
      dropIfDraft(taskRef.current)
      setCancelling(false)
      setEditingMessage(null)
      if (!composerDrafts.current.has(id)) {
        const saved = readDraft(localStorage, draftKey('local', id))
        composerDrafts.current.set(id, {
          text: saved?.text ?? '', attachments: [], missingFiles: saved?.fileNames, quotes: saved?.quotes, mentions: saved?.mentions,
        })
      }
      taskRef.current = id
      setTaskId(id)
      setMessages([])
    },
    [dropIfDraft, recordNavigation],
  )
  selectTaskRef.current = selectTask

  const acknowledgeRecovery = useCallback(async (taskIdToAck?: string) => {
    try {
      const next = await window.linksense.sessionRecoveryAcknowledge(taskIdToAck)
      if (next) setRecoveryStatus(next)
    } catch {
      // Recovery acknowledgement is best effort; the banner stays usable.
    }
  }, [])

  const openRecoveredTask = useCallback((recovered: RecoveredLocalTask) => {
    if (recovered.projectId) {
      savePreferredProjectId(localStorage, recovered.projectId)
      setRecentProjectId(recovered.projectId)
    }
    selectTask(recovered.id)
    void acknowledgeRecovery(recovered.id)
  }, [acknowledgeRecovery, selectTask])

  const importCliSession = useCallback(async (input: AgentSessionImportInput) => {
    const result = await window.linksense.importAgentSession(input)
    if (result.project) {
      setProjects(previous => previous.some(project => project.id === result.project?.id)
        ? previous : [...previous, result.project as Project])
    }
    dropIfDraft(taskRef.current)
    await loadTasks(result.task.project_id)
    if (result.task.project_id) {
      savePreferredProjectId(localStorage, result.task.project_id)
      setRecentProjectId(result.task.project_id)
    }
    setSessionHistoryOpen(false)
    selectTask(result.task.id, true)
  }, [dropIfDraft, loadTasks, selectTask])

  const openNotifiedTask = useEffectEvent((id: string) => leaveSettings(() => selectTask(id)))
  useEffect(() => window.linksense.onOpenTask(id => openNotifiedTask(id)), [])
  const handleNativeToggleSidebarShortcut = useEffectEvent(() => { toggleSidebar() })
  useEffect(() => window.linksense.onToggleSidebarShortcut(() => handleNativeToggleSidebarShortcut()), [])

  const selectProject = useCallback(
    (pid: string | null, fromHistory = false) => {
      setCloudOpen(false)
      setActiveView(AppView.Chat)
      if (!fromHistory) {
        savePreferredProjectId(localStorage, pid)
        setRecentProjectId(pid)
        recordNavigation({ kind: AppHistoryKind.LocalNew, projectId: pid })
      }
      const current = currentTask()
      if (current && isDraft(current) && current.project_id === pid) return
      dropIfDraft(taskRef.current)
      setCancelling(false)
      setEditingMessage(null)
      void openDraft(pid).catch(fail)
    },
    [currentTask, dropIfDraft, fail, openDraft, recordNavigation],
  )

  const addProject = useCallback(async () => {
    setActiveView(AppView.Chat)
    const dir = await window.linksense.pickDirectory()
    if (!dir) return
    setCloudOpen(false)
    try {
      const p = await request<Project>('project.create', { name: basename(dir), path: dir })
      setProjects((prev) => [...prev, p])
      setTasksByProject((prev) => ({ ...prev, [p.id]: [] }))
      dropIfDraft(taskRef.current)
      await openDraft(p.id, [])
      savePreferredProjectId(localStorage, p.id)
      setRecentProjectId(p.id)
      recordNavigation({ kind: AppHistoryKind.LocalNew, projectId: p.id })
    } catch (err) {
      fail(err)
    }
  }, [dropIfDraft, fail, openDraft, recordNavigation])

  const updateProject = useCallback(
    async (id: string, name: string, path: string) => {
      try {
        setError(null)
        const updated = await request<Project>('project.update', { project_id: id, name, path })
        setProjects((prev) => prev.map((project) => (project.id === id ? updated : project)))
      } catch (err) {
        fail(err)
        throw err
      }
    },
    [fail],
  )

  const openChatRename = (location: 'local' | 'cloud', id: string, title: string) => {
    if (location === 'local') setRenameTarget({ location, id, title })
    else if (account) setRenameTarget({ location, id, title, account })
  }

  const saveChatTitle = async (target: ChatRenameTarget, title: string): Promise<void> => {
    if (target.location === 'cloud') {
      const renamed = await window.linksense.linksenseCloudRename(target.id, title, target.account)
      if (accountRef.current === target.account) cloudHistory.add(renamed)
      return
    }
    const renamed = await request<Task>('task.rename', { task_id: target.id, title })
    const bucket = taskBucket(renamed.project_id)
    setTasksByProject(previous => ({
      ...previous,
      [bucket]: (previous[bucket] ?? []).map(task => task.id === renamed.id ? { ...task, title: renamed.title } : task),
    }))
  }

  const setPinned = useCallback(async (location: 'local' | 'cloud', id: string, pinned: boolean) => {
    try {
      if (location === 'cloud') {
        if (!account) return
        const updated = await window.linksense.linksenseCloudSetPinned(id, pinned, account)
        cloudHistory.updatePinned(id, updated.pinned_at ?? null)
        return
      }
      const updated = await request<Task>('task.set_pinned', { task_id: id, pinned })
      setTasksByProject(previous => {
        const bucket = taskBucket(updated.project_id)
        return {
          ...previous,
          [bucket]: (previous[bucket] ?? [])
            .map(task => task.id === updated.id ? { ...task, pinned: updated.pinned } : task)
            .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || b.updated_at.localeCompare(a.updated_at)),
        }
      })
    } catch (err) {
      fail(err)
    }
  }, [account, cloudHistory.updatePinned, fail])

  const persistAutomaticTitle = async (id: string, title: string, expectedTitle: string): Promise<void> => {
    const renamed = await request<Task>('task.rename', { task_id: id, title, expected_title: expectedTitle })
    const bucket = taskBucket(renamed.project_id)
    setTasksByProject(previous => ({
      ...previous,
      [bucket]: (previous[bucket] ?? []).map(task =>
        task.id === id && task.title === title ? { ...task, title: renamed.title } : task),
    }))
  }

  const deleteProject = useCallback(
    async (id: string) => {
      const deletedTasks = tasksRef.current[id] ?? []
      const deletedIds = new Set(deletedTasks.map((task) => task.id))
      const selectedWillClose = !!taskRef.current && deletedIds.has(taskRef.current)
      try {
        setError(null)
        await request('project.delete', { project_id: id })
        if (readPreferredProjectId(localStorage) === id) {
          savePreferredProjectId(localStorage, null)
          setRecentProjectId(null)
        }

        const remainingProjects = projectsRef.current.filter((project) => project.id !== id)
        const nextTasks = { ...tasksRef.current }
        delete nextTasks[id]
        projectsRef.current = remainingProjects
        tasksRef.current = nextTasks
        setProjects(remainingProjects)
        setTasksByProject(nextTasks)
        setStatuses((prev) =>
          Object.fromEntries(
            Object.entries(prev).filter(([key]) => ![...deletedIds].some((taskId) => key.startsWith(`${taskId}/`))),
          ),
        )
        setConfigs((prev) =>
          Object.fromEntries(
            Object.entries(prev).filter(([key]) => ![...deletedIds].some((taskId) => key.startsWith(`${taskId}/`))),
          ),
        )
        setWorkingTasks((prev) => {
          const next = new Set(prev)
          for (const taskId of deletedIds) next.delete(taskId)
          return next
        })
        setWorkbench((prev) => removeTaskWorkbenchTabs(prev, deletedIds))
        void forgetReviews(deletedIds).catch(fail)
        for (const deletedId of deletedIds) {
          localStorage.removeItem(draftKey('local', deletedId))
          composerDrafts.current.delete(deletedId)
          threadPositions.current.delete(deletedId)
        }

        if (permission && deletedIds.has(permission.request.task_id)) {
          void permission.respond(null)
          setPermissions(previous => removePending(previous, permission.request.request_id))
        }
        if (elicitation && deletedIds.has(elicitation.request.task_id)) {
          void elicitation.respond({ action: 'cancel' })
          setElicitations(previous => removePending(previous, elicitation.request.request_id))
        }
        if (!selectedWillClose) return
        taskRef.current = null
        setTaskId(null)
        setMessages([])
        setEditingMessage(null)
        setCancelling(false)
        await openDraft(null, nextTasks[PROJECTLESS_TASKS] ?? [])
        replaceCurrentDestination({ kind: AppHistoryKind.LocalNew, projectId: null })
      } catch (err) {
        fail(err)
        throw err
      }
    },
    [elicitation, fail, openDraft, permission, replaceCurrentDestination],
  )

  const deleteTask = useCallback(
    async (id: string) => {
      const task = Object.values(tasksRef.current)
        .flat()
        .find((candidate) => candidate.id === id)
      if (!task) return
      const bucket = taskBucket(task.project_id)
      const selectedWillClose = taskRef.current === id
      try {
        setError(null)
        await request('task.delete', { task_id: id })
        const remaining = (tasksRef.current[bucket] ?? []).filter(
          (candidate) => candidate.id !== id,
        )
        const nextTasks = { ...tasksRef.current, [bucket]: remaining }
        tasksRef.current = nextTasks
        setTasksByProject(nextTasks)
        setStatuses((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith(`${id}/`))),
        )
        setConfigs((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith(`${id}/`))),
        )

        markTaskWorking(id, false)
        setWorkbench((prev) => removeTaskWorkbenchTabs(prev, new Set([id])))
        void forgetReviews(new Set([id])).catch(fail)
        localStorage.removeItem(draftKey('local', id))
        composerDrafts.current.delete(id)
        threadPositions.current.delete(id)
        if (permission?.request.task_id === id) {
          void permission.respond(null)
          setPermissions(previous => removePending(previous, permission.request.request_id))
        }
        if (elicitation?.request.task_id === id) {
          void elicitation.respond({ action: 'cancel' })
          setElicitations(previous => removePending(previous, elicitation.request.request_id))
        }
        if (!selectedWillClose) return
        taskRef.current = null
        setTaskId(null)
        setMessages([])
        setEditingMessage(null)
        setCancelling(false)
        await openDraft(task.project_id, remaining)
        replaceCurrentDestination({ kind: AppHistoryKind.LocalNew, projectId: task.project_id })
      } catch (err) {
        fail(err)
        throw err
      }
    },
    [elicitation, fail, markTaskWorking, openDraft, permission, replaceCurrentDestination],
  )



  const activeResponse = messages.findLast(message => message.status === 'streaming')
  const canGuide = (attachmentCount: number) => canSteerLocal({
    agent, messageId: activeResponse?.id, parts: activeResponse?.parts ?? [],
    blocked: !!permission || !!elicitation || cancelling, attachmentCount,
  })

  // Not memoized: the React Compiler lint cannot prove `agent` stable across the
  // attachment handling below, and nothing downstream is memoized anyway.
  const send = async (
    text: string,
    attachments: Attachment[],
    delivery: MessageDelivery = 'send',
  ): Promise<boolean> => {
    nextStepSuggestion.clear()
    const id = taskRef.current
    if (!agent || !id || configRequests.current.has(pairKey(id, agent))) return false
    if (delivery === 'queue') {
      setError(null)
      try {
        await request('chat.queue', { task_id: id, agent, text, attachments })
        return true
      } catch (error) {
        if (taskRef.current === id) setError(userErrorMessage(error, t, t(String(error).includes('QUEUE_FULL')
          ? 'runningMessages.queueFull' : 'runningMessages.queueFailed')))
        return false
      }
    }
    if (delivery === 'steer') {
      if (!activeResponse || !canGuide(attachments.length)) return false
      try {
        const update = await request<ChatUpdate>('chat.steer', {
          task_id: id, assistant_message_id: activeResponse.id, text,
        })
        if (taskRef.current === id) {
          const frame: UpdateFrame = new Map()
          collectUpdate(frame, update)
          setMessages(previous => previous.some(message => message.id === update.message_id)
            ? applyUpdates(previous, frame, id, agent) : previous)
        }
        return true
      } catch (error) {
        if (taskRef.current === id) setError(userErrorMessage(error, t, t('start.steerFailed')))
        return false
      }
    }
    if (activeResponse || workingTasks.has(id)) return false
    const originalTask = currentTask()
    const firstMessage = isDraft(originalTask)
    const priorIds = new Set(messages.map((message) => message.id))
    const optimisticKey = ++optimisticSequence.current
    const temporaryUserId = `optimistic-user-${optimisticKey}`
    const temporaryAssistantId = `optimistic-assistant-${optimisticKey}`
    const now = new Date().toISOString()
    const parts = partsFrom(text, attachments)
    const optimisticTitle = firstMessage ? localPromptTitle(parts, t('app.newChat'), t('chat.imageTitle')) : undefined

    // Echo the message immediately. Besides feeling faster, this closes the tiny window
    // where a second Enter could start a concurrent run before chat.send returns.
    setError(null)
    setCancelling(false)
    markTaskWorking(id, true)
    setMessages((prev) => [
      ...prev,
      {
        id: temporaryUserId,
        task_id: id,
        role: 'user',
        agent,
        parts,
        created_at: now,
        status: 'done',
      },
      {
        id: temporaryAssistantId,
        task_id: id,
        role: 'assistant',
        agent,
        parts: [],
        created_at: now,
        status: 'streaming',
      },
    ])
    if (optimisticTitle && originalTask) {
      const bucket = taskBucket(originalTask.project_id)
      setTasksByProject((prev) => ({
        ...prev,
        [bucket]: (prev[bucket] ?? []).map((t) =>
          t.id === id ? { ...t, title: optimisticTitle } : t,
        ),
      }))
    }
    bumpTask(id, 2, agent)

    const finishAcceptedBookkeeping = () => {
      if (firstMessage) replaceCurrentDestination({ kind: AppHistoryKind.LocalTask, taskId: id })
      if (optimisticTitle && originalTask) {
        saveDraft(localStorage, draftKey('local', null), { text: '', fileNames: [] })
        void persistAutomaticTitle(id, optimisticTitle, originalTask.title).catch(fail)
      }
    }

    try {
      const r = await request<{ user_message_id: string; assistant_message_id: string }>(
        'chat.send',
        attachments.length ? { task_id: id, agent, text, attachments } : { task_id: id, agent, text },
      )
      setMessages((prev) =>
        reconcileSentMessages(
          prev,
          temporaryUserId,
          temporaryAssistantId,
          r.user_message_id,
          r.assistant_message_id,
          agent,
        ),
      )
      finishAcceptedBookkeeping()
      return true
    } catch (err) {
      // A dropped reply does not mean the turn was refused: the core may have
      // accepted and persisted it. Reconcile against the transcript journal
      // before restoring the draft, so the user is never nudged into a duplicate send.
      let failure = classifySendFailure(err)
      if (failure === 'unknown') {
        try {
          const history = await request<Message[]>('chat.history', { task_id: id })
          const delivered = findDeliveredUserMessage(history, priorIds, parts)
          if (delivered) {
            setMessages((prev) =>
              mergeLoadedHistory(
                history,
                prev.filter((m) => m.id !== temporaryUserId && m.id !== temporaryAssistantId),
              ),
            )
            finishAcceptedBookkeeping()
            return true
          }
          // The durable journal has no such turn: it was genuinely rejected.
          failure = 'rejected'
        } catch {
          // Neither the send reply nor history is reachable; keep the warning honest.
        }
      }
      setMessages((prev) =>
        prev.filter((m) => m.id !== temporaryUserId && m.id !== temporaryAssistantId),
      )
      if (originalTask) {
        const bucket = taskBucket(originalTask.project_id)
        setTasksByProject((prev) => ({
          ...prev,
          [bucket]: (prev[bucket] ?? []).map((t) =>
            t.id === id ? { ...originalTask, title: t.title === optimisticTitle ? originalTask.title : t.title } : t,
          ),
        }))
      }
      markTaskWorking(id, false)
      if (failure === 'unknown') setError(userErrorMessage(err, t, t('start.deliveryUnknown')))
      else if (String(err).includes('QUEUE_ADVANCING')) setError(userErrorMessage(err, t, t('start.wait')))
      else fail(err)
      return false
    }
  }





  const optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>> = taskId
    ? Object.fromEntries(available.map((a) => [a.id, configs[pairKey(taskId, a.id)] ?? null]))
    : {}
  const modelOption = agent ? optionsByAgent[agent]?.find(option => option.type === 'select' && option.category === 'model') : undefined
  const sessionModel = agent && modelOption?.type === 'select' ? displayedCurrentModel(modelOption) : undefined
  const compactionOption = agent === 'claude' && taskId
    ? configs[pairKey(taskId, agent)]?.find(option => option.type === 'select' && option.id === 'auto_compact_window')
    : undefined
  const statusByAgent: Partial<Record<AgentId, AgentStatus | null>> = taskId
    ? Object.fromEntries(available.map((a) => [a.id, statuses[pairKey(taskId, a.id)] ?? null]))
    : {}
  const providerStatusByAgent: Partial<Record<AgentId, AgentStatus | null>> = taskId && agent && !cloudOpen
    ? { [agent]: statuses[pairKey(taskId, agent)] ?? null }
    : {}
  const defaultModelProvider = modelProviders
    ? modelProviders.providers.find(item => item.id === modelProviders.activeId) ?? null
    : undefined
  const streaming = !!activeResponse || (!!taskId && workingTasks.has(taskId))
  useEffect(() => {
    if (taskId && !draft && messages.length > 0) setPreparedTask(taskId)
  }, [taskId, draft, messages.length])
  const notice = coreExited ?? error

  const updateFilePreview = useCallback((tab: WorkbenchTab, target: number | WorkbenchTab) => {
    if (typeof target !== 'number') {
      setWorkbench(current => refreshOpenWorkbenchTab(current, target, tab))
      return
    }
    browser.deactivate()
    setWorkbench(current => openWorkbenchTab(current, tab, target === previewRequestSequence.current))
  }, [browser.deactivate, setWorkbench])

  const previewArtifact = useCallback(async (reference: ArtifactReference, retryTab?: WorkbenchTab) => {
    const openingTaskId = retryTab?.taskId ?? taskId
    if (!openingTaskId) return
    if (!reference.path) {
      if (reference.url) await browser.open(reference.url).catch(fail)
      return
    }
    const target = retryTab ?? ++previewRequestSequence.current
    try {
      const preview = await window.linksense.inspectArtifact(openingTaskId, reference)
      updateFilePreview(artifactTab(openingTaskId, preview), target)
    } catch (err) {
      if (!retryTab || activeTabForTask(appWorkbenchStore.getState(), taskRef.current) === retryTab) fail(err)
    }
  }, [browser.open, fail, taskId, updateFilePreview])

  const previewProjectFile = useCallback(async (reference: ProjectFileReference, retryTab?: WorkbenchTab) => {
    const openingTaskId = retryTab?.taskId ?? taskId
    if (!openingTaskId) return
    const target = retryTab ?? ++previewRequestSequence.current
    try {
      const preview = reference.attachment
        ? await window.linksense.inspectAttachment(openingTaskId, reference.path)
        : await window.linksense.inspectProjectFile(openingTaskId, reference)
      if (preview) updateFilePreview(projectFileTab(openingTaskId, preview), target)
    } catch (err) {
      if (retryTab && activeTabForTask(appWorkbenchStore.getState(), taskRef.current) !== retryTab) return
      if (reference.attachment) setError(t('chat.message.attachmentPreviewUnavailable'))
      else fail(err)
    }
  }, [fail, t, taskId, updateFilePreview])

  useEffect(() => {
    if (!taskId) return
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message.task_id !== taskId || message.role !== 'assistant') continue
      const latest = fileOutputsFromParts(message.parts).findLast(({ reference }) => shouldAutoPreviewArtifact(reference))
      if (!latest) continue
      const key = [taskId, message.id, latest.key].join(':')
      if (autoPreviewedFiles.current.has(key)) break
      autoPreviewedFiles.current.add(key)
      if (latest.kind === 'artifact') void previewArtifact(latest.reference)
      else if (latest.reference.path) void previewProjectFile({ path: latest.reference.path })
      break
    }
  }, [messages, previewArtifact, previewProjectFile, taskId])

  const taskWorkbenchTabs = tabsForTask(workbench, taskId)
  const activeTaskWorkbenchTab = activeTabForTask(workbench, taskId)
  const selectedTaskWorkbenchTab = selectedTabForTask(workbench, taskId)
  const browserTab = useMemo(() => browserWorkbenchTab(t('inAppBrowser.title')), [t])
  const browserVisible = browser.scopeId === browserScope && browser.visible
  const displayWorkbenchTabs = browserVisible ? [...taskWorkbenchTabs, browserTab] : taskWorkbenchTabs
  const activeWorkbenchTab = browserVisible && browser.tabActive
    ? browserTab
    : activeTaskWorkbenchTab ?? (browserVisible ? browserTab : null)
  // Kept mounted while the panel is hidden so open tabs do not lose their state.
  const workbenchPanelTab = activeWorkbenchTab ?? selectedTaskWorkbenchTab
  const workbenchOpen = activeWorkbenchTab !== null
  const browserActive = activeWorkbenchTab?.kind === 'browser'
  const workspaceShellRef = useRef<HTMLDivElement | null>(null)
  const attachWorkspaceShell = useCallback((node: HTMLDivElement | null) => {
    workspaceShellRef.current = node
    setReviewHost(node)
  }, [])
  const workspaceSplit = useWorkspaceSplit({
    shellRef: workspaceShellRef,
    open: workbenchOpen,
    panelKey: activeWorkbenchTab?.key ?? null,
    label: t('workbench.resizePanel'),
  })
  const previewToggleRef = useRef<HTMLButtonElement>(null)
  const changeOrigin = useRef<HTMLButtonElement | undefined>(undefined)
  const openChanges = (messageId?: string, path?: string, trigger?: HTMLButtonElement) => {
    if (!taskId) return
    browser.deactivate()
    changeOrigin.current = trigger
    const revision = ++previewRequestSequence.current
    setWorkbench(current => openWorkbenchTab(current, changeWorkbenchTab({
      taskId, label: t('changeReview.title'), messageId, path, revision,
    })))
  }
  const openSideChat = (source: SideChatSource) => {
    if (!taskId || (agent !== 'codex' && agent !== 'claude')) return
    browser.deactivate()
    ++previewRequestSequence.current
    const key = `${taskId}:side-chat:${source.messageId}`
    const existing = taskWorkbenchTabs.find(tab => tab.key === key && tab.kind === 'side-chat' && tab.target.source.text === source.text)
    if (existing) {
      setWorkbench(current => activateWorkbenchTab(current, key))
      return
    }
    const tabKey = taskWorkbenchTabs.some(tab => tab.key === key) ? `${key}:${crypto.randomUUID()}` : key
    const effortOption = optionsByAgent[agent]?.find(option => option.category === 'thought_level' && option.type === 'select')
    setWorkbench(current => openWorkbenchTab(current, {
      kind: 'side-chat', taskId, key: tabKey, label: t('conversationActions.sideChat'),
      target: {
        location: 'local', taskId, source, agent,
        model: sessionModel?.value === 'default' ? undefined : sessionModel?.value,
        effort: effortOption?.type === 'select' ? effortOption.current_value : undefined,
      },
    }))
  }
  const closePreviewTab = (key: string) => {
    if (key === browserWorkbenchTabKey) {
      void browser.hide().catch(fail)
      return
    }
    if (activeWorkbenchTab?.key === key && taskWorkbenchTabs.length === 1) {
      if (browserVisible) browser.activate()
      requestAnimationFrame(() => {
        const origin = changeOrigin.current
        if (origin?.isConnected) origin.focus({ preventScroll: true })
        changeOrigin.current = undefined
      })
    }
    setWorkbench(current => closeWorkbenchTab(current, key))
  }
  const selectWorkbenchTab = (key: string) => {
    if (key === browserWorkbenchTabKey) {
      browser.activate()
      return
    }
    browser.deactivate()
    setWorkbench(current => activateWorkbenchTab(current, key))
  }
  const hideWorkbench = () => {
    if (browserVisible) void browser.hide().catch(fail)
    if (taskId) setWorkbench(previous => setWorkbenchVisibility(previous, taskId, false))
    previewToggleRef.current?.focus()
  }
  const bringSideChatToMain = (text: string) => {
    const message = sideChatMessageForMain(t('conversationActions.sideChatOrigin'), text)
    if (!taskId || !message) return
    setLocalDraftTransfer({ text: message, append: true })
  }
  const deliverSideChatToMain = async (text: string): Promise<boolean> => {
    const message = sideChatMessageForMain(t('conversationActions.sideChatOrigin'), text)
    if (!taskId || !agent || !message) return false
    const delivery = runningMessageDelivery(streaming, runningMessageAction, canGuide(0))
    if (!delivery) return false
    return send(message, [], delivery)
  }
  const toggleWorkbench = () => {
    if (workbenchOpen) {
      hideWorkbench()
      return
    }
    if (taskId) setWorkbench(previous => setWorkbenchVisibility(previous, taskId, true))
  }
  const openCloud = (id: string | null, text?: string, resource?: CloudResource, fromHistory = false) => {
    if (account !== accountRef.current) return
    setEditingMessage(null)
    setActiveView(AppView.Chat)
    setCloudTaskId(id)
    if (!fromHistory) recordNavigation({ kind: AppHistoryKind.Cloud, conversationId: id })
    setCloudDraftTransfer(account && (text || resource) ? { account, text, resource } : null)
    setCloudMounted(true)
    setCloudOpen(true)
  }
  const consumeCloudDraft = useCallback(() => {
    if (cloudDraftTransfer?.text && taskId && cloudDraftTransfer.account === accountRef.current) {
      const source = composerDrafts.current.get(taskId)
      if (source && source.text === cloudDraftTransfer.text) {
        composerDrafts.current.set(taskId, { ...source, text: '', mentions: undefined })
        saveDraft(localStorage, draftKey('local', null), {
          text: '', fileNames: source.attachments.map(file => file.name), projectId: draftProjectId ?? undefined,
          agent: source.agent,
        })
      }
    }
    setCloudDraftTransfer(null)
  }, [cloudDraftTransfer, draftProjectId, taskId])
  const compaction = useMemo(() => {
    if (agent !== 'claude' || !taskId || compactionOption?.type !== 'select') return undefined
    return {
      option: compactionOption,
      disabled: configuringSessions.has(pairKey(taskId, 'claude')),
      onChange: (value: string) => { void setConfig('claude', 'auto_compact_window', value) },
    }
  }, [agent, compactionOption, configuringSessions, setConfig, taskId])
  const useInCloud = (resource: CloudResource) => {
    if (account && !resource.checking && !resource.unavailable) openCloud(null, undefined, resource)
  }
  const startTask = () => {
    if (cloudOpen && account) openCloud(null)
    else newChat()
  }
  const backToApp = () => leaveSettings(() => {
    recordNavigation(cloudOpen
      ? { kind: AppHistoryKind.Cloud, conversationId: cloudTaskId }
      : draft
        ? { kind: AppHistoryKind.LocalNew, projectId: task?.project_id ?? null }
        : taskId ? { kind: AppHistoryKind.LocalTask, taskId } : { kind: AppHistoryKind.LocalNew, projectId: null })
    setActiveView(AppView.Chat)
  })

  const openDesktopSettings = (category: SettingsCategory, fromHistory = false) => {
    setEditingMessage(null)
    setSettingsCategory(category)
    if (!fromHistory) recordNavigation({ kind: AppHistoryKind.Settings })
    setActiveView(AppView.Settings)
  }
  const recoverAgent = (target: AgentId, action: AgentRecoveryAction) => {
    switch (action) {
      case 'models':
        if (activeView === AppView.Settings) changeSettings('models')
        else openDesktopSettings('models')
        break
      case 'retry': {
        if (!taskId || taskRef.current !== taskId || agent !== target || cloudOpen || workingTasks.has(taskId)) return
        const key = pairKey(taskId, target)
        if (statuses[key]?.state === 'starting' || connectionRetries.current.has(key) || configuringSessions.has(key)) return
        connectionRetries.current.add(key)
        setError(null)
        void request('agent.connect', { task_id: taskId, agent: target })
          .catch(fail)
          .finally(() => connectionRetries.current.delete(key))
        break
      }
    }
  }
  const openPage = (view: AppHistoryPage) => {
    setEditingMessage(null)
    recordNavigation({ kind: AppHistoryKind.Page, view })
    setActiveView(view)
  }
  const destinationIsAvailable = (destination: AppHistoryDestination) => {
    if (destination.kind === AppHistoryKind.Cloud) return Boolean(account)
    if (destination.kind === AppHistoryKind.LocalNew) {
      return destination.projectId === null ||
        projectsRef.current.some(project => project.id === destination.projectId)
    }
    if (destination.kind === AppHistoryKind.LocalTask) {
      return Object.values(tasksRef.current)
        .some(tasks => tasks.some(task => task.id === destination.taskId && task.message_count > 0))
    }
    return true
  }
  const applyHistoryDestination = (destination: AppHistoryDestination) => {
    switch (destination.kind) {
      case AppHistoryKind.LocalTask: selectTask(destination.taskId, true); break
      case AppHistoryKind.LocalNew:
        if (destination.projectId) selectProject(destination.projectId, true)
        else newChat({ projectId: null, fromHistory: true })
        break
      case AppHistoryKind.Cloud: openCloud(destination.conversationId, undefined, undefined, true); break
      case AppHistoryKind.Settings: setEditingMessage(null); setActiveView(AppView.Settings); break
      case AppHistoryKind.Page: setEditingMessage(null); setActiveView(destination.view); break
    }
  }
  const moveHistory = (direction: -1 | 1) => leaveSettings(() => {
    const step = findAppHistoryStep(historyRef.current, direction, destinationIsAvailable)
    if (!step) return
    publishHistory(step.history)
    applyHistoryDestination(step.destination)
  })
  const exportLocalMarkdown = async () => {
    if (!taskId) return
    if (!messages.length) {
      notifyStatus(t('rewind.nothingToCopy'))
      return
    }
    try {
      const markdown = sessionMarkdown(
        messages,
        {
          title: task?.title || t('app.newChat'),
          source: 'local',
          taskId,
          project: project?.name ?? projectPath,
          agent: preferredName,
          model: sessionModel?.value === 'default' ? t('chat.model.defaultModel') : sessionModel?.name,
          exportedAt: new Date().toISOString(),
        },
        t,
        i18n.language,
      )
      const saved = await window.linksense.saveMarkdown(
        markdown,
        sessionMarkdownFileName(task?.title || t('sessionExport.untitled')),
      )
      if (saved) notifyStatus(t('sessionExport.saved'))
    } catch (err) {
      fail(err)
    }
  }
  const rewindOptions = useMemo(
    () => rewindOpen ? listRewindOptions(messages) : [],
    [rewindOpen, messages],
  )
  const rewindPriorIds = useMemo(
    () => rewindOpen ? priorHistoryMessageIds(messages) : new Set<string>(),
    [rewindOpen, messages],
  )
  const openRewind = useCallback((preselectMessageId?: string | null) => {
    if (!taskId || !task || draft) {
      notifyStatus(t('rewind.noConversation'))
      return
    }
    if (streaming || compacting) {
      notifyStatus(t('rewind.busy'))
      return
    }
    const options = listRewindOptions(messages)
    if (!options.length) {
      notifyStatus(t('rewind.nothingToCopy'))
      return
    }
    setRewindTargetId(preselectMessageId ?? options[options.length - 1].messageId)
    setRewindOpen(true)
  }, [taskId, task, draft, streaming, compacting, messages, notifyStatus, t])

  const executeRewindBranch = async (mode: RewindMode, targetMessageId: string) => {
    if (!taskId || !task) return
    const plan = buildRewindPlan(messages, targetMessageId, mode)
    if (!plan) return
    setRewindBusy(true)
    try {
      const projectId = task.project_id ?? null
      const title = branchTaskTitle(
        task.title,
        plan.prefillText || task.title || '',
        t('rewind.branchSuffix'),
        t('sessionExport.untitled'),
      )
      if (plan.messages.length > 0) {
        const branchAgent = branchAgentFor(task.agent ?? agent, draftAgent)
        const newTask = await request<Task>('task.import_history', {
          project_id: projectId,
          title,
          agent: branchAgent,
          messages: plan.messages,
        })
        await inheritBranchModelSource(
          (method, params) => request(method, params),
          task.id,
          newTask.id,
          branchAgent,
        )
        if (plan.prefillText) {
          composerDrafts.current.set(newTask.id, { text: plan.prefillText, attachments: [] })
        }
        await loadTasks(newTask.project_id ?? null)
        if (newTask.project_id) {
          savePreferredProjectId(localStorage, newTask.project_id)
          setRecentProjectId(newTask.project_id)
        }
        setRewindOpen(false)
        selectTask(newTask.id, true)
        notifyStatus(t('rewind.branchCreated'))
      } else {
        // Branching before the very first turn has no prior transcript to import:
        // open a fresh local draft in the same project with the prompt prefilled.
        dropIfDraft(taskRef.current)
        unsent.current = { text: plan.prefillText, attachments: [] }
        setRewindOpen(false)
        await openDraft(projectId)
        notifyStatus(t('rewind.prefilledNew'))
      }
    } catch (err) {
      fail(err)
    } finally {
      setRewindBusy(false)
    }
  }

  const forkLocalTask = async (source: Task, sourceMessages: readonly Message[]) => {
    if (sourceMessages.some(message => message.status === 'streaming')) {
      notifyStatus(t('rewind.busy'))
      return
    }
    const entries = buildForkEntries(sourceMessages)
    if (!entries.length) {
      notifyStatus(t('rewind.nothingToCopy'))
      return
    }
    const projectId = source.project_id ?? null
    const title = branchTaskTitle(source.title, '', t('rewind.forkSuffix'), t('sessionExport.untitled'))
    const branchAgent = branchAgentFor(source.agent ?? agent, draftAgent)
    const newTask = await request<Task>('task.import_history', {
      project_id: projectId,
      title,
      agent: branchAgent,
      messages: entries,
    })
    await inheritBranchModelSource(
      (method, params) => request(method, params),
      source.id,
      newTask.id,
      branchAgent,
    )
    await loadTasks(newTask.project_id ?? null)
    if (newTask.project_id) {
      savePreferredProjectId(localStorage, newTask.project_id)
      setRecentProjectId(newTask.project_id)
    }
    selectTask(newTask.id, true)
    notifyStatus(t('rewind.branchCreated'))
  }

  const forkTask = async (id: string) => {
    const source = Object.values(tasksRef.current).flat().find(task => task.id === id)
    if (!source) return
    if (workingTasks.has(id)) {
      notifyStatus(t('rewind.busy'))
      return
    }
    try {
      const history = id === taskRef.current && !draft
        ? messages
        : await request<Message[]>('chat.history', { task_id: id })
      await forkLocalTask(source, history)
    } catch (err) {
      fail(err)
    }
  }

  const handleAppShortcut = useEffectEvent((event: KeyboardEvent) => {
    const action = appShortcut(event)
    if (!action) return
    if (document.querySelector('[data-slot="dialog-content"], [aria-modal=true], [role=menu], [data-popup-open]:not([data-slot="tooltip-trigger"]), .inline-editor')) return
    if (action === 'command-palette') {
      event.preventDefault()
      setCommandPaletteOpen(true)
      return
    }
    if (action === 'settings') {
      event.preventDefault()
      if (activeView !== AppView.Settings) openDesktopSettings(settingsCategory)
      return
    }
    if (action === 'toggle-sidebar') {
      event.preventDefault()
      toggleSidebar()
      return
    }
    if (action === 'quick-open' && taskId && activeView === AppView.Chat) {
      event.preventDefault()
      setCloudOpen(false)
      setQuickOpenOpen(true)
    }
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => handleAppShortcut(event)
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const handleDoubleEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) {
      lastEscAt.current = 0
      return
    }
    if (activeView !== AppView.Chat || cloudOpen || !taskId || draft || streaming || compacting) {
      lastEscAt.current = 0
      return
    }
    if (document.querySelector('[data-slot="dialog-content"], [aria-modal="true"], [role="menu"], [data-popup-open]:not([data-slot="tooltip-trigger"]), .inline-editor')) {
      lastEscAt.current = 0
      return
    }
    if ((composerDrafts.current.get(taskId)?.text ?? '').trim()) {
      lastEscAt.current = 0
      return
    }
    const target = event.target as HTMLElement | null
    if (target?.closest('input, textarea') && !target.closest('.composer')) {
      lastEscAt.current = 0
      return
    }
    const now = Date.now()
    if (now - lastEscAt.current <= 600) {
      lastEscAt.current = 0
      event.preventDefault()
      openRewind()
      return
    }
    lastEscAt.current = now
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => handleDoubleEscape(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleDesktopCommand = (command: DesktopCommand, argument: string): boolean => {
    switch (command.action) {
      case 'compact': {
        if (!taskId || !agent || (agent !== 'claude' && agent !== 'codex')) return false
        if (compacting) return true
        if (streaming) {
          fail(new Error(t('commands.compactBusy')))
          return true
        }
        if (agent === 'codex' && argument) {
          fail(new Error(t('commands.compactNoArguments')))
          return true
        }
        const key = pairKey(taskId, agent)
        setError(null)
        const startedAt = Date.now()
        setCompactingSessions(previous => new Map(previous).set(key, startedAt))
        void request('chat.command', {
          task_id: taskId, agent, command: 'compact', arguments: argument,
        }).catch(error => {
          if (taskRef.current === taskId) fail(error)
        }).finally(() => {
          setCompactingSessions(previous => {
            const next = new Map(previous)
            next.delete(key)
            return next
          })
        })
        return true
      }
      case 'rename':
        if (!task || draft) return false
        openChatRename('local', task.id, task.title)
        return true
      case 'resume':
        setCommandPaletteOpen(true)
        return true
      case 'skills':
      case 'mcp':
        openDesktopSettings('device')
        return true
      case 'settings':
        openDesktopSettings('general')
        return true
      case 'theme':
        openDesktopSettings('appearance')
        return true
      case 'diff':
        if (!taskId) return false
        openChanges()
        return true
      case 'new-chat':
        if (task?.project_id) selectProject(task.project_id)
        else newChat({ keepCurrentDraft: true })
        return true
      case 'export':
        void exportLocalMarkdown()
        return true
      case 'rewind':
        openRewind()
        return true
      case 'fork':
        if (!taskId || !task || draft) return false
        if (streaming || compacting) {
          notifyStatus(t('rewind.busy'))
          return true
        }
        void forkLocalTask(task, messages).catch(fail)
        return true
      default:
        return false
    }
  }
  const openConnectionSettings = () => openDesktopSettings('connection')
  const browseKnowledge = () => openPage(AppHistoryPage.Knowledge)
  const projectPicker = draft && <ProjectPicker projects={projects} selectedId={draftProjectId}
    onChoose={selectProject} onAdd={addProject} />
  const mainTitle = activeView === AppView.Settings ? t('app.settings')
    : activeView === AppView.Capabilities ? t('capabilities.title')
      : activeView === AppView.Automations ? t('automations.title')
        : activeView === AppView.Knowledge ? t('knowledge.title')
          : task && !draft ? task.title : t('app.newChat')
  const canGoBack = findAppHistoryStep(appHistory, -1, destinationIsAvailable) !== null
  const canGoForward = findAppHistoryStep(appHistory, 1, destinationIsAvailable) !== null
  const titlebarNavigation = {
    canGoBack,
    canGoForward,
    onBack: () => moveHistory(-1),
    onForward: () => moveHistory(1),
  }
  const mainTitlebar = (
    <DesktopTitlebar
      title={mainTitle}
      pageHeading={activeView !== AppView.Chat && activeView !== AppView.Settings}
      renameKey={taskId ?? 'none'}
      onRename={activeView === AppView.Chat && task && !draft ? async nextTitle => {
        await saveChatTitle({ location: 'local', id: task.id, title: task.title }, nextTitle)
      } : undefined}
      sidebarOpen={sidebarOpen}
      onOpenSidebar={() => updateSidebarOpen(true)}
      navigation={titlebarNavigation}
      mode={activeView === AppView.Chat && !draft && account && taskId && (
        <span className="execution-mode-badge">
          <HandoffStatus key={account + taskId} taskId={taskId} />
        </span>
      )}
      actions={activeView === AppView.Settings && !sidebarOpen ? (
        <Button bare type="button" className="settings-back-action inline-flex items-center gap-1.5 min-h-8 px-2 rounded-lg text-muted text-[13px] hover:text-ink hover:bg-hover" onClick={backToApp}>
          <ArrowLeftIcon size={16} aria-hidden="true" />
          {t('nav.backToApp')}
        </Button>
      ) : activeView === AppView.Chat && <>
        {taskId && !draft && (
          <Tooltip label={t('transcriptView.menuLabel')}>
            <TranscriptViewMenu
              onExport={messages.length ? () => void exportLocalMarkdown() : undefined}
              onOpenRewind={!streaming && !compacting ? () => openRewind() : undefined}
            />
          </Tooltip>
        )}
        {taskId && (
          <Tooltip label={t('workspace.reviewTitle')}>
            <SessionReview key={taskId} source="local" taskId={taskId} title={mainTitle} messages={messages}
              host={reviewHost} previewOpen={workbenchOpen}
              projectPath={projectPath} projectName={project?.name} agentName={preferredName}
              modelName={sessionModel?.value === 'default' ? t('chat.model.defaultModel') : sessionModel?.name}
              onOpenChanges={(path, trigger) => openChanges(undefined, path, trigger)}
              onOpen={file => {
                if (file.kind === 'artifact') void previewArtifact(file.reference)
                if (file.kind === 'file') void previewProjectFile({ path: file.path })
              }} />
          </Tooltip>
        )}
        <Tooltip label={t('inAppBrowser.title')}>
          <IconButton
            type="button"
            className="browser-toggle"
            aria-label={t('inAppBrowser.title')}
            aria-pressed={browserActive}
            onClick={() => void browser.toggle().catch(fail)}
          >
            <Globe size={17} aria-hidden="true" />
          </IconButton>
        </Tooltip>
        {taskId && taskWorkbenchTabs.length > 0 && !browserActive && (
          <Tooltip label={t('workbench.panelLabel.file')}>
            <IconButton
              type="button"
              className="preview-toggle"
              ref={previewToggleRef}
              aria-label={t('workbench.panelLabel.file')}
              aria-pressed={workbenchOpen}
              onClick={toggleWorkbench}
            ><IconSidebarToggle open={workbenchOpen} className="preview-toggle-icon" size={17} /></IconButton>
          </Tooltip>
        )}
      </>}
    />
  )

  const attentionLocalTasks = useMemo(() => Object.values(tasksByProject).flat(), [tasksByProject])
  const attentionItems = useMemo(() => visibleAttentionItems(buildAttentionItems({
    localTasks: attentionLocalTasks,
    localProjects: projects,
    unreadTaskIds: unreadTasks,
    permissions: permissions.map(entry => entry.request),
    elicitations: elicitations.map(entry => entry.request),
    cloudTasks: cloudHistory.items,
  }), attentionPreferences), [
    attentionLocalTasks,
    projects,
    unreadTasks,
    permissions,
    elicitations,
    cloudHistory.items,
    attentionPreferences,
  ])
  useEffect(() => {
    void window.linksense.setAttentionBadge(attentionItems.length).catch(() => undefined)
  }, [attentionItems.length])
  const toggleMutedId = (values: string[], id: string) =>
    values.includes(id) ? values.filter(value => value !== id) : [...values, id]
  const toggleAttentionKind = (kind: AttentionKind) => {
    setAttentionPreferences(previous => ({
      ...previous,
      mutedKinds: previous.mutedKinds.includes(kind)
        ? previous.mutedKinds.filter(value => value !== kind)
        : [...previous.mutedKinds, kind],
    }))
  }
  const openAttentionItem = (item: AttentionItem) => {
    setAttentionOpen(false)
    if (item.source === 'cloud') openCloud(item.taskId)
    else selectTask(item.taskId)
  }

  return (
    <div className={`app${activeView === AppView.Settings ? ' settings-active' : ''}`}>
      {setup && <RuntimeSetup
        agent={setup.agent}
        onClose={() => setSetup(null)}
        onGuide={() => {
          const id = setup.agent.id
          const guide = setup.agent.runtime?.source === 'missing-bash'
            ? browser.open('https://git-scm.com/download/win') : openProviderSetup(id)
          void guide.then(() => setSetup(null), fail)
        }}
        onReady={async rescan => {
          const id = setup.agent.id
          const found = await loadProviders(rescan)
          if (!found.some(item => item.id === id && item.available)) return false
          if (!enabledProviders[id]) updateProviderEnabled(id, true)
          if (setup.draftId && taskRef.current === setup.draftId && draft) {
            chooseDraftAgent(id)
          }
          setSetup(null)
          setError(null)
          return true
        }}
      />}
      <Sidebar
        open={sidebarOpen}
        onToggle={toggleSidebar}
        navigation={titlebarNavigation}
        settingsOpen={activeView === AppView.Settings}
        settingsNavigation={sidebarOpen && (
          <SettingsNavigation category={settingsCategory} onChange={changeSettings} searchInput={settingsSearch} />
        )}
        capabilitiesOpen={activeView === AppView.Capabilities}
        automationsOpen={activeView === AppView.Automations}
        knowledgeOpen={activeView === AppView.Knowledge}
        onOpenCapabilities={() => openPage(AppHistoryPage.Capabilities)}
        onOpenAutomations={() => openPage(AppHistoryPage.Automations)}
        onOpenKnowledge={browseKnowledge}
        onOpenSettings={() => openDesktopSettings(settingsCategory)}
        onOpenSearch={() => setCommandPaletteOpen(true)}
        attentionCount={attentionItems.length}
        onOpenAttention={() => setAttentionOpen(true)}
        onBackToApp={backToApp}
        projects={projects}
        tasksByProject={tasksByProject}
        workingTaskIds={workingTasks}
        unreadTaskIds={unreadTasks}
        selectedTaskId={activeView === AppView.Chat && !cloudOpen ? taskId : null}
        selectedCloudId={cloudVisible ? cloudTaskId : null}
        waitingTaskIds={new Set([...permissions, ...elicitations].map(item => item.request.task_id))}
        draft={activeView === AppView.Chat && (cloudOpen ? !cloudTaskId : draft)}
        draftProjectId={cloudOpen ? null : draftProjectId}
        onNewChat={startTask}
        onNewProjectChat={selectProject}
        cloudHistory={cloudHistory}
        onSelectCloudTask={openCloud}
        onSelectTask={selectTask}
        onAddProject={addProject}
        onUpdateProject={updateProject}
        onDeleteProject={deleteProject}
        recentProjectId={recentProjectId}
        onRenameChat={async (location, id, nextTitle) => {
          if (location === 'cloud') {
            if (!account) throw new Error(t('nav.renameChatFailed'))
            await saveChatTitle({ location, id, title: nextTitle, account }, nextTitle)
          } else {
            await saveChatTitle({ location, id, title: nextTitle }, nextTitle)
          }
        }}
        onSetPinned={setPinned}
        onDeleteTask={deleteTask}
        onForkTask={forkTask}
      />
      {!cloudVisible && (
      <main className={`main${activeView !== AppView.Chat ? ' settings-open bg-[var(--bg)]' : ''}`}>
        {mainTitlebar}
        {activeView === AppView.Settings ? (
          <Suspense fallback={<PageLoading />}>
            <Settings
              agents={agents}
              localDefault={localDefault}
              runningMessageAction={runningMessageAction}
              onRunningMessageActionChange={changeRunningMessageAction}
              nextStepSuggestionsEnabled={nextStepSuggestionsEnabled}
              onNextStepSuggestionsChange={changeNextStepSuggestions}
              onChooseDefault={chooseDefaultProvider}
              enabled={enabledProviders}
              category={settingsCategory}
              onDraftStateChange={setDraftState}
              fallbackNavigation={!sidebarOpen && (
                <SettingsNavigation category={settingsCategory} onChange={changeSettings} compact />
              )}
              onConnect={() => setSettingsCategory('connection')}
              statusByAgent={providerStatusByAgent}
              defaultModelProvider={defaultModelProvider}
              onRecoverAgent={recoverAgent}
              scanning={scanningProviders}
              providerChangesLocked={workingTasks.size > 0}
              theme={theme}
              onEnabledChange={updateProviderEnabled}
              onRescan={() => void rescanProviders()}
              onOpenSetup={id => showSetup(id)}
              onThemeChange={updateTheme}
              projectPath={projectPath}
            />
          </Suspense>
        ) : activeView === AppView.Capabilities ? (
          <Suspense fallback={<PageLoading />}>
            <CapabilitiesPage
              key={account ?? 'signed-out'}
              tab={capabilityTab}
              onTabChange={tab => {
                const page = { kind: AppHistoryKind.Page, view: AppHistoryPage.Capabilities, tab } as const
                if (entry) replaceCurrentDestination(page)
                else publishHistory(pushAppHistory(emptyAppHistory, page))
              }}
              onOpenCloudTask={openCloud}
              onUseInCloud={useInCloud}
              onOpenSettings={openConnectionSettings}
            />
          </Suspense>
        ) : activeView === AppView.Automations ? (
          <Suspense fallback={<PageLoading />}>
            <AutomationsPage
              key={account ?? 'signed-out'}
              onOpenCloudTask={openCloud}
              onOpenSettings={openConnectionSettings}
            />
          </Suspense>
        ) : activeView === AppView.Knowledge ? (
          <Suspense fallback={<PageLoading />}>
            <KnowledgePage
              key={account ?? 'signed-out'}
              onUseInCloud={useInCloud}
              onOpenSettings={openConnectionSettings}
            />
          </Suspense>
        ) : (
          <ProjectFileReferenceProvider taskId={taskId} onOpen={previewProjectFile}>
            {recoveryView.interrupted.length > 0 && (
              <SessionRecoveryBanner
                interrupted={recoveryView.interrupted}
                currentTaskId={taskId}
                onOpen={openRecoveredTask}
                onDismiss={() => void acknowledgeRecovery()}
              />
            )}
            <div
              ref={attachWorkspaceShell}
              className={`workspace-shell flex-1 min-h-0 grid relative [--workspace-splitter-size:6px] grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]${workbenchOpen ? ' has-workbench' : ''}${workspaceSplit.customWidth ? ' has-custom-workbench' : ''}`}
              style={workspaceSplit.style}
            >
              <ChatSurface
                draft={draft}
                ariaLabel={t('chat.surfaceAria')}
                thread={
                  <Thread
                    key={`thread-${taskId ?? NO_TASK}`}
                    visible={!cloudOpen}
                    savedScrollTop={taskId ? threadPositions.current.get(taskId) : undefined}
                    onRememberScroll={rememberThreadScroll}
                    backgroundParts={backgroundParts}
                    messages={messages}
                    contextCompactions={contextCompactions}
                    compacting={showCompacting}
                    compactingAt={compactionStartedAt}
                    projectPath={projectPath}
                    agents={agents}
                    busy={streaming}
                    permission={permission}
                    elicitation={elicitation}
                    onPermission={resolvePermission}
                    onElicitation={resolveElicitation}
                    editingMessage={editingMessage}
                    onEdit={setEditingMessage}
                    onCancelEdit={() => setEditingMessage(null)}
                    onSubmitEdit={editAndResend}
                    onRetry={(message) => void retry(message)}
                    onContinue={() =>
                      void send(t('chat.continuePrompt'), [])
                    }
                    onOpenArtifact={(path) => void previewArtifact(path)}
                    onOpenFile={(reference) => void previewProjectFile(reference)}
                    onOpenUrl={(url) => browser.open(url).catch(fail)}
                    onManageModels={() => openDesktopSettings('models')}
                    onOpenChanges={openChanges}
                    onSideChat={agent === 'codex' || agent === 'claude' ? openSideChat : undefined}
                    onQuote={taskId && !editingMessage ? quote => {
                      if ((composerDrafts.current.get(taskId)?.quotes?.length ?? 0) < quoteCount)
                        setLocalQuote({ taskId, quote })
                    } : undefined}
                    empty={draft ? <TaskWelcome /> : null}
                  />
                }
                composer={
                  !editingMessage ? (
                    <Composer
                      key={taskId ?? NO_TASK}
                      taskId={taskId}
                      savedDraft={taskId ? composerDrafts.current.get(taskId) : undefined}
                      onRememberDraft={rememberComposerDraft}
                      draft={draft}
                      draftStorageKey={taskId ? draftKey('local', draft ? null : taskId) : null}
                      onChooseCloud={text => openCloud(null, text)}
                      onBrowseKnowledge={browseKnowledge}
                      onManageModels={() => openDesktopSettings('models')}
                      onManageAgents={() => openDesktopSettings('device')}
                      onRecoverAgent={recoverAgent}
                      onSetupAgent={id => showSetup(id, draft && taskId ? taskId : undefined)}
                      onPrepare={() => setPreparedTask(taskId)}
                      canSteer={canGuide(0)}
                      runningMessageAction={runningMessageAction}
                      queuedMessages={localQueue && localQueue.taskId === taskId ? localQueue.items : []}
                      promptHistory={promptHistory}
                      onRecallQueued={id => request<Part[]>('chat.queue.recall', { task_id: taskId, pending_id: id })}
                      incomingDraft={localDraftTransfer}
                      onReceiveDraft={consumeLocalDraftTransfer}
                      hasChat={task !== null}
                      projectPicker={projectPicker}
                      projectName={project?.name}
                      incomingQuote={localQuote?.taskId === taskId ? localQuote?.quote : undefined}
                      onReceiveQuote={receiveLocalQuote}
                      browserAnnotations={browserAnnotationDrafts.annotations}
                      onBrowserAnnotationNote={browserAnnotationDrafts.updateNote}
                      onBrowserAnnotationRemove={browserAnnotationDrafts.remove}
                      onBrowserAnnotationIncluded={browserAnnotationDrafts.setIncluded}
                      onBrowserAnnotationsClear={browserAnnotationDrafts.removeSent}
                      suggestion={nextStepSuggestion.suggestion}
                      onSuggestionDismiss={nextStepSuggestion.clear}
                      onSuggestionAccepted={nextStepSuggestion.clear}
                      contextIndicator={!draft && <ContextUsageIndicator usage={contextUsage}
                        lastCompactedAt={lastCompactionAt}
                        compaction={compaction} />}
                      draftProjectId={draftProjectId}
                      agents={composerAgents}
                      agent={agent}
                      preferredName={preferredName}
                      draftAgent={draft ? draftAgent ?? undefined : undefined}
                      onChooseAgent={next => { if (isAvailable(next)) chooseDraftAgent(next) }}
                      optionsByAgent={optionsByAgent}
                      sharedProviders={modelProviders?.providers ?? []}
                      sharedProviderId={agent && taskId ? modelSources[pairKey(taskId, agent)] : undefined}
                      onChooseModelSource={chooseModelSource}
                      statusByAgent={statusByAgent}
                      configuring={!!(taskId && agent && configuringSessions.has(pairKey(taskId, agent)))}
                      onSetConfig={setConfig}
                      commands={mergedCommands}
                      onCommand={handleDesktopCommand}
                      compacting={compacting}
                      streaming={streaming}
                      activePermissionMode={activeLocalPermissionMode(activeResponse?.parts)}
                      cancelling={cancelling}
                      onSend={send}
                      onCancel={cancel}
                    />
                  ) : undefined
                }
              />
              {workbenchPanelTab && (
                <>
                  {workbenchOpen && workspaceSplit.handleProps && (
                    <div className="workspace-splitter" {...workspaceSplit.handleProps} />
                  )}
                  <ErrorBoundary
                    resetKeys={[taskId, workbenchPanelTab.key]}
                    onReset={() => {
                      if (activeWorkbenchTab?.kind === 'browser') void browser.hide().catch(fail)
                      else if (activeWorkbenchTab) closePreviewTab(activeWorkbenchTab.key)
                    }}
                    fallback={(_error, reset) => (
                      <aside className="workbench-panel preview-pane [container-name:file-preview] [container-type:inline-size] min-w-0 min-h-0 flex flex-col overflow-hidden border-l border-edge bg-canvas" role="alert">
                        <div className="workbench-crash flex flex-col items-start gap-2.5 p-6 text-muted [&_strong]:text-ink">
                          <strong>{t('renderError.panelTitle')}</strong>
                          <p>{t('renderError.panelDescription')}</p>
                          <Button type="button" onClick={reset}>{t('renderError.closePanel')}</Button>
                        </div>
                      </aside>
                    )}
                  >
                    <Suspense fallback={<aside className="workbench-panel preview-pane [container-name:file-preview] [container-type:inline-size] min-w-0 min-h-0 flex flex-col overflow-hidden border-l border-edge bg-canvas" hidden={!workbenchOpen} />}>
                      <WorkbenchPanel
                        hidden={!workbenchOpen}
                        tabs={displayWorkbenchTabs}
                        active={workbenchPanelTab}
                        messages={messages}
                        projectPath={projectPath}
                        onOpenChangedFile={path => void previewProjectFile({ path })}
                        onHide={hideWorkbench}
                        onBringToMain={bringSideChatToMain}
                        onSendToMain={deliverSideChatToMain}
                        commands={mergedCommands}
                        onCommand={handleDesktopCommand}
                        onRequestRevision={text => {
                          setEditingMessage(null)
                          addLocalReview(text)
                          hideWorkbench()
                        }}
                        onSelect={selectWorkbenchTab}
                        onClose={closePreviewTab}
                        onOpen={(tab) => {
                          const operation = tab.kind === 'artifact'
                            ? window.linksense.openArtifact(tab.taskId, tab.preview.path)
                            : window.linksense.openProjectFile(tab.taskId, tab.preview)
                          void operation.catch(fail)
                        }}
                        onRetry={(tab) => {
                          if (tab.kind === 'artifact') {
                            const { path, artifactId, sourceUrl, title, version } = tab.preview
                            void previewArtifact({ path, id: artifactId, url: sourceUrl, title, version }, tab)
                          } else {
                            const { path, line, column, attachment } = tab.preview
                            void previewProjectFile({ path, line, column, attachment }, tab)
                          }
                        }}
                        onReveal={(tab) => {
                          const operation = tab.kind === 'artifact'
                            ? window.linksense.revealArtifact(tab.taskId, tab.preview.path)
                            : window.linksense.revealProjectFile(tab.taskId, tab.preview)
                          void operation.catch(fail)
                        }}
                        onOpenPublished={(tab) => {
                          if (tab.kind === 'artifact' && tab.preview.sourceUrl) {
                            void browser.open(tab.preview.sourceUrl).catch(fail)
                          }
                        }}
                      />
                    </Suspense>
                  </ErrorBoundary>
                </>
              )}
            </div>
          </ProjectFileReferenceProvider>
        )}

        {notice && (
          <Toast tone={coreExited ? 'error' : 'default'}>
            <ToastText>{notice}</ToastText>
            {!coreExited && (
              <IconButton size="small"
                type="button"
                onClick={() => setError(null)}
                aria-label={t('chat.dismiss')}
              >
                <IconClose size={14} />
              </IconButton>
            )}
          </Toast>
        )}
      </main>
      )}
      {cloudMounted && (
        <Suspense fallback={<PageLoading />}>
          <CloudWorkspace
            key={account ?? 'signed-out'}
          initialConversationId={accountRef.current === account ? cloudTaskId : null}
          onCreated={id => {
            setCloudTaskId(id)
            replaceCurrentDestination({ kind: AppHistoryKind.Cloud, conversationId: id })
          }}
          connection={connection}
          runningMessageAction={runningMessageAction}
          nextStepSuggestionsEnabled={nextStepSuggestionsEnabled}
          history={cloudHistory}
          incomingDraft={cloudDraftTransfer?.account === account ? cloudDraftTransfer : null}
          onReceiveDraft={consumeCloudDraft}
          visible={cloudVisible}
          sidebarOpen={sidebarOpen}
          onSidebarOpenChange={updateSidebarOpen}
          navigation={titlebarNavigation}
          onBrowseKnowledge={browseKnowledge}
          onChooseLocal={text => {
            setCloudDraftTransfer(null)
            setLocalDraftTransfer(text ? { text } : null)
            newChat({ keepCurrentDraft: true })
          }}
          onOpenSettings={openConnectionSettings}
          onOpenUsage={() => openDesktopSettings('quota')}
          onRenameChat={async (id, nextTitle) => {
            if (!account) throw new Error(t('nav.renameChatFailed'))
            await saveChatTitle({ location: 'cloud', id, title: nextTitle, account }, nextTitle)
          }}
        />
        </Suspense>
      )}
      {browserVisible && browser.tabActive && activeView !== AppView.Chat && !cloudVisible && (
        <div className="browser-fallback" role="dialog" aria-label={t('inAppBrowser.title')}>
          <BrowserPanel onHide={() => void browser.hide().catch(fail)}
            unsentAnnotations={browserAnnotationDrafts.annotations.length} />
        </div>
      )}
      {renameTarget && (renameTarget.location === 'local' || renameTarget.account === account) && (
        <Suspense fallback={null}>
          <ChatRenameDialog key={`${renameTarget.location}:${renameTarget.id}`} title={renameTarget.title}
            onSave={title => saveChatTitle(renameTarget, title)}
            onClose={() => setRenameTarget(current => current === renameTarget ? null : current)} />
        </Suspense>
      )}
      <Dialog open={discardOpen} onOpenChange={next => {
        if (next) return
        pendingNavigation.current = null
        setDiscardOpen(false)
      }}>
        <DialogContent
          bare
          showCloseButton={false}
          aria-labelledby="discard-heading"
          aria-describedby="discard-message"
          overlayClassName="bg-[rgb(12_26_55_/_28%)]"
          className="confirm-dialog settings-discard z-50 fixed inset-0"
        >
          <h2 id="discard-heading">{t('leaveForm.unsavedChangesTitle')}</h2>
          <p id="discard-message">{t('leaveForm.unsavedFormDescription')}</p>
          <div className="confirm-actions">
            <Button type="button" onClick={() => {
              pendingNavigation.current = null
              setDiscardOpen(false)
            }}>{t('leaveForm.stayOnPage')}</Button>
            <Button type="button" variant="danger" onClick={() => {
              const next = pendingNavigation.current
              pendingNavigation.current = null
              setDiscardOpen(false)
              next?.()
            }}>{t('leaveForm.discardChanges')}</Button>
          </div>
        </DialogContent>
      </Dialog>
      {attentionOpen && (
        <Suspense fallback={null}>
          <AttentionCenterDialog
        items={attentionItems}
        preferences={attentionPreferences}
        onClose={() => setAttentionOpen(false)}
        onOpen={openAttentionItem}
        onToggleTaskMute={taskId => setAttentionPreferences(previous => ({
          ...previous,
          mutedTaskIds: toggleMutedId(previous.mutedTaskIds, taskId),
        }))}
        onToggleProjectMute={projectId => setAttentionPreferences(previous => ({
          ...previous,
          mutedProjectIds: toggleMutedId(previous.mutedProjectIds, projectId),
        }))}
        onToggleKind={toggleAttentionKind}
        onClearMutes={() => setAttentionPreferences(emptyAttentionPreferences())}
          />
        </Suspense>
      )}
      {sessionHistoryOpen && (
        <Suspense fallback={null}>
          <SessionHistoryDialog
            onClose={() => setSessionHistoryOpen(false)}
            onImport={importCliSession}
          />
        </Suspense>
      )}
      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <TaskSearch
        key={account}
        account={account}
        history={cloudHistory}
        tasks={tasksByProject}
        projects={projects}
        navigation={[
          { label: t('nav.newChat'), icon: <span className="nav-glyph nav-plus inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, action: () => leaveSettings(startTask) },
          { label: t('nav.automations'), icon: <span className="nav-glyph nav-automations inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, action: () => leaveSettings(() => openPage(AppHistoryPage.Automations)) },
          { label: t('nav.appsAndTools'), icon: <span className="nav-glyph nav-plugins inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, action: () => leaveSettings(() => openPage(AppHistoryPage.Capabilities)) },
          { label: t('nav.knowledge'), icon: <span className="nav-glyph nav-library inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, action: () => leaveSettings(() => openPage(AppHistoryPage.Knowledge)) },
          { label: t('sessionHistory.nav'), keywords: 'cli codex claude history session 会话历史', icon: <Clock3 size={16} aria-hidden="true" />, action: () => leaveSettings(() => setSessionHistoryOpen(true)) },
          { label: t('attentionCenter.open'), keywords: 'attention inbox notification bell 通知 未读 待办', icon: <Bell size={16} aria-hidden="true" />, action: () => leaveSettings(() => setAttentionOpen(true)) },
          { label: t('nav.settings'), shortcut: formatShortcutBadge('settings'), icon: <IconSettings size={16} aria-hidden="true" />, action: () => leaveSettings(() => openDesktopSettings(settingsCategory)) },
          ...[...desktopSettings, ...personalSettings].map(id => {
            const Icon = settingsIcons[id]
            return {
              label: t(`settings.categories.${id}`),
              hint: t('nav.settings'),
              keywords: settingsSearchText(id, t),
              whenSearching: true,
              icon: <Icon size={16} aria-hidden="true" />,
              action: () => activeView === AppView.Settings
                ? changeSettings(id)
                : leaveSettings(() => openDesktopSettings(id)),
            }
          }),
          {
            label: t('commands.toggleTheme'),
            keywords: 'dark light theme appearance color mode 深色 浅色 主题 切换 夜间 白天',
            whenSearching: true,
            icon: <Moon size={16} aria-hidden="true" />,
            action: () => updateTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
          },
          {
            label: t('commands.switchLanguage'),
            keywords: 'language chinese english zh en 语言 中文 英文 切换语言',
            whenSearching: true,
            icon: <Globe size={16} aria-hidden="true" />,
            action: () => void setAppLanguage(i18n.language.toLowerCase().startsWith('zh') ? 'en-US' : 'zh-CN'),
          },
          {
            label: t('transcriptView.shortcutLabel'),
            shortcut: formatShortcutBadge('view-cycle'),
            keywords: 'transcript view cycle ctrl o 详略 视图 切换',
            whenSearching: true,
            icon: <Clock3 size={16} aria-hidden="true" />,
            action: () => cycleTranscriptView(),
          },
          ...([
            ['normal', t('transcriptView.normal'), 'normal standard simple 标准 简洁'],
            ['thinking', t('transcriptView.thinking'), 'thinking reasoning thought 思考 推理'],
            ['verbose', t('transcriptView.verbose'), 'verbose detailed expand all tools 详细 展开 全部工具'],
          ] as const).map(([viewMode, viewLabel, keywords]) => ({
            label: `${t('transcriptView.section')} · ${viewLabel}`,
            keywords: `transcript view ${keywords} 详略 对话视图`,
            whenSearching: true,
            icon: <Clock3 size={16} aria-hidden="true" />,
            action: () => setTranscriptView(viewMode),
          })),
          ...(taskId && !cloudOpen ? [
            {
              label: t('quickOpen.label'),
              shortcut: formatShortcutBadge('quick-open'),
              keywords: 'file open quick search filename code file 快速打开 文件 查找文件 搜索文件',
              whenSearching: true,
              icon: <Search size={16} aria-hidden="true" />,
              action: () => leaveSettings(() => setQuickOpenOpen(true)),
            },
            {
              label: t('sessionExport.exportMarkdown'),
              keywords: 'export markdown save download md 导出 保存 下载 markdown',
              whenSearching: true,
              icon: <Download size={16} aria-hidden="true" />,
              action: () => leaveSettings(() => void exportLocalMarkdown()),
            },
            {
              label: t('rewind.openAction'),
              shortcut: formatShortcutBadge('rewind'),
              keywords: 'rewind branch fork undo checkpoint retry edit earlier prompt 分支 回退 撤销 重问 重来 对话分支',
              whenSearching: true,
              icon: <GitBranch size={16} aria-hidden="true" />,
              action: () => leaveSettings(() => openRewind()),
            },
          ] : []),
        ]}
        onTask={item => leaveSettings(() => {
          if (item.location === 'local') selectTask(item.task.id)
          else openCloud(item.task.id)
        })}
        onProject={id => leaveSettings(() => selectProject(id))}
        onClose={() => setCommandPaletteOpen(false)}
          />
        </Suspense>
      )}
      {quickOpenOpen && taskId && (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <QuickOpenFile
              taskId={taskId}
              onClose={() => setQuickOpenOpen(false)}
              onSelect={file => {
                const path = file.path
                setQuickOpenOpen(false)
                void previewProjectFile({ path })
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {rewindOpen && (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <RewindDialog
              title={task?.title || t('app.newChat')}
              options={rewindOptions}
              priorHistoryIds={rewindPriorIds}
              initialTargetId={rewindTargetId}
              busy={rewindBusy}
              onClose={() => { if (!rewindBusy) setRewindOpen(false) }}
              onConfirm={(mode, id) => void executeRewindBranch(mode, id)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  )
}

function applyDone(prev: Message[], d: ChatDone, agent: AgentId | null): Message[] {
  const idx = prev.findIndex((m) => m.id === d.message_id)
  if (idx === -1) {
    return [
      ...prev,
      {
        id: d.message_id,
        task_id: d.task_id,
        role: 'assistant',
        agent,
        parts: d.status === 'error' && d.error ? [{ type: 'error', message: d.error }] : [],
        created_at: new Date().toISOString(),
        status: d.status,
        duration_ms: d.duration_ms ?? null,
        stop_reason: d.stop_reason ?? null,
        usage: d.usage,
      },
    ]
  }
  const next = prev.slice()
  const message = next[idx]
  const hasError = message.parts.some((part) => part?.type === 'error')
  const parts =
    d.status === 'error' && d.error && !hasError
      ? [...message.parts, { type: 'error' as const, message: d.error }]
      : message.parts
  next[idx] = {
    ...message,
    status: d.status,
    parts,
    duration_ms: d.duration_ms ?? null,
    stop_reason: d.stop_reason ?? null,
    usage: d.usage,
  }
  return next
}

/** Merge the optimistic pair with core ids without losing an unusually early update/done. */
function reconcileSentMessages(
  prev: Message[],
  temporaryUserId: string,
  temporaryAssistantId: string,
  userMessageId: string,
  assistantMessageId: string,
  agent: AgentId,
): Message[] {
  const hasRealAssistant = prev.some((m) => m.id === assistantMessageId)
  return prev
    .filter((m) => m.id !== temporaryAssistantId || !hasRealAssistant)
    .map((m) => {
      if (m.id === temporaryUserId) return { ...m, id: userMessageId }
      if (m.id === temporaryAssistantId) return { ...m, id: assistantMessageId }
      if (m.id === assistantMessageId && !m.agent) return { ...m, agent }
      return m
    })
}

function reconcileAssistant(
  prev: Message[],
  temporaryAssistantId: string,
  assistantMessageId: string,
  agent: AgentId,
): Message[] {
  const revisions = prev.find((message) => message.id === temporaryAssistantId)?.revisions
  const hasRealAssistant = prev.some((message) => message.id === assistantMessageId)
  return prev
    .filter((message) => message.id !== temporaryAssistantId || !hasRealAssistant)
    .map((message) => {
      if (message.id === temporaryAssistantId) return { ...message, id: assistantMessageId }
      if (message.id === assistantMessageId) {
        return {
          ...message,
          agent: message.agent ?? agent,
          ...(revisions?.length && !message.revisions?.length ? { revisions } : {}),
        }
      }
      return message
    })
}

function partsFrom(text: string, attachments: Attachment[]): Message['parts'] {
  return [
    ...(text.trim() ? [{ type: 'text' as const, text }] : []),
    ...attachments.map((attachment): Message['parts'][number] =>
      attachment.type === 'image'
        ? { type: 'image', mime_type: attachment.mime_type, data: attachment.data }
        : { type: 'file', path: attachment.path, name: basename(attachment.path) },
    ),
  ]
}
