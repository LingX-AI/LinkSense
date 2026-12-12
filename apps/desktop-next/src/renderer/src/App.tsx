import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  ChatUpdate,
  ElicitationRequest,
  ElicitationResponse,
  Message,
  PermissionRequest,
  PermissionResponse,
  Project,
  ProjectFileReference,
  Task,
  ThemePreference,
} from '../../shared/protocol'
import { request } from './api'
import { Sidebar } from './Sidebar'
import { Thread } from './Thread'
import { Composer, type LocalComposerDraft } from './Composer'
import { ChatSurface } from './ChatSurface'
import { IconClose, IconSidebarToggle, IconDesktop } from './icons'
import type { BrowserState } from '../../shared/browser'
import type {
  LinkSenseCloudConversation,
  LinkSenseConnectionState,
} from '../../shared/linksense'
import { titleFrom } from './format'
import { ButtonTooltip } from './ButtonTooltip'
import { Settings, SettingsNavigation, type SettingsCategory } from './Settings'
import { CloudWorkspace } from './CloudWorkspace'
import { CapabilitiesPage } from './CapabilitiesPage'
import { SitesPage } from './SitesPage'
import { AutomationsPage } from './AutomationsPage'
import { KnowledgePage } from './KnowledgePage'
import { readThemePreference, resolveThemePreference, THEME_KEY } from './theme'
import { commandsFromEventData } from './commandPresentation'
import { shouldAutoPreviewArtifact } from './artifactPresentation'
import { fileOutputsFromParts } from './fileOutputPresentation'
import { ProjectFileReferenceProvider } from './MarkdownBlocks'
import { WorkbenchPanel } from './WorkbenchPanel'
import {
  activateWorkbenchTab,
  activeTabForTask,
  artifactTab,
  closeWorkbenchTab,
  emptyWorkbenchState,
  openWorkbenchTab,
  projectFileTab,
  removeTaskWorkbenchTabs,
  tabsForTask,
  syncBrowserTabs,
} from './workbenchTabs'

export interface PendingPermission {
  request: PermissionRequest
  resolve: (res: PermissionResponse | null) => void
}

export interface PendingElicitation {
  request: ElicitationRequest
  resolve: (res: ElicitationResponse | null) => void
}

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

const NO_TASK = '__none'
const PROJECTLESS_TASKS = '__projectless'
const SIDEBAR_KEY = 'linksense.sidebar'
const PROVIDERS_ENABLED_KEY = 'linksense.providers.enabled'
const DEFAULT_PROVIDER_KEY = 'linksense.providers.default'
const PROVIDER_SETUP_URLS: Record<AgentId, string> = {
  claude: 'https://docs.anthropic.com/en/docs/claude-code',
  codex: 'https://github.com/openai/codex',
}
const isMac = navigator.platform.startsWith('Mac')

function readEnabledProviders(): Record<AgentId, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(PROVIDERS_ENABLED_KEY) ?? '{}') as Partial<
      Record<AgentId, boolean>
    >
    return { claude: value.claude === true, codex: value.codex !== false }
  } catch {
    return { claude: false, codex: true }
  }
}

function readDefaultProvider(): AgentId {
  try {
    return localStorage.getItem(DEFAULT_PROVIDER_KEY) === 'claude' ? 'claude' : 'codex'
  } catch {
    return 'codex'
  }
}

/** Remove Electron/RPC implementation details before an error reaches the UI. */
function userErrorMessage(err: unknown, t: (key: string) => string): string {
  const raw = err instanceof Error ? err.message : String(err)
  const message = raw
    .replace(/^Error:\s*/, '')
    .replace(/^Error invoking remote method 'core:request': Error:\s*/, '')
    .replace(/\s*\(code -?\d+\)\s*$/, '')
  if (/auto mode disabled by settings/i.test(message)) {
    return t('chat.autoModeDisabled')
  }
  return message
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
  const { t } = useTranslation()
  const [agents, setAgents] = useState<Agent[]>([])
  const [enabledProviders, setEnabledProviders] =
    useState<Record<AgentId, boolean>>(readEnabledProviders)
  const [defaultProvider, setDefaultProvider] = useState<AgentId>(readDefaultProvider)
  const [activeView, setActiveView] = useState<
    'chat' | 'settings' | 'capabilities' | 'sites' | 'automations' | 'knowledge'
  >('chat')
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>('connection')
  const [cloudOpen, setCloudOpen] = useState(false)
  const [cloudMounted, setCloudMounted] = useState(false)
  const [cloudTaskId, setCloudTaskId] = useState<string | null>(null)
  const [cloudDraftTransfer, setCloudDraftTransfer] = useState<{ text: string } | null>(null)
  const [localDraftTransfer, setLocalDraftTransfer] = useState<{ text: string } | null>(null)
  const consumeLocalDraftTransfer = useCallback(() => setLocalDraftTransfer(null), [])
  const [cloudTasks, setCloudTasks] = useState<LinkSenseCloudConversation[]>([])
  const [cloudTasksSignedIn, setCloudTasksSignedIn] = useState(false)
  const [settingsReturnToCloud, setSettingsReturnToCloud] = useState(false)
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference)
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  const [scanningProviders, setScanningProviders] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [tasksByProject, setTasksByProject] = useState<Record<string, Task[]>>({})
  const [taskId, setTaskId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [statuses, setStatuses] = useState<Record<string, AgentStatus>>({})
  const [configs, setConfigs] = useState<Record<string, AgentConfigOption[]>>({})
  const [commands, setCommands] = useState<Record<string, AvailableCommand[]>>({})
  const [settingConfig, setSettingConfig] = useState<string | null>(null)
  const [permissions, setPermissions] = useState<PendingPermission[]>([])
  const [elicitations, setElicitations] = useState<PendingElicitation[]>([])
  const [backgroundEvents, setBackgroundEvents] = useState<AgentEvent[]>([])
  const permission = permissions.find(p => p.request.task_id === taskId) ?? null
  const elicitation = elicitations.find(p => p.request.task_id === taskId) ?? null
  const [cancelling, setCancelling] = useState(false)
  const [editingMessage, setEditingMessage] = useState<Message | null>(null)
  const [workingTasks, setWorkingTasks] = useState<Set<string>>(() => new Set())
  const [coreExited, setCoreExited] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(readSidebar)
  const [workbench, setWorkbench] = useState(emptyWorkbenchState)
  const composerDrafts = useRef(new Map<string, LocalComposerDraft>())
  const threadPositions = useRef(new Map<string, number>())
  const rememberComposerDraft = useCallback((update: (previous: LocalComposerDraft) => LocalComposerDraft) => {
    if (!taskId) return
    const previous = composerDrafts.current.get(taskId)
    if (previous) composerDrafts.current.set(taskId, update(previous))
  }, [taskId])
  const rememberThreadScroll = useCallback((top: number | null) => {
    if (!taskId) return
    if (top === null) threadPositions.current.delete(taskId)
    else threadPositions.current.set(taskId, top)
  }, [taskId])
  const [browsers, setBrowsers] = useState<Record<string, BrowserState>>({})

  useEffect(() => {
    let active = true
    const apply = (state: LinkSenseConnectionState) => {
      if (active) setCloudTasksSignedIn(state.signedIn)
    }
    void window.linksense.linksenseStatus().then(apply).catch(() => undefined)
    const off = window.linksense.onLinkSenseStatus(apply)
    return () => {
      active = false
      off()
    }
  }, [])

  const refreshCloudTasks = useCallback(async () => {
    if (!cloudTasksSignedIn) {
      setCloudTasks([])
      return
    }
    try {
      const page = await window.linksense.linksenseCloudList({ limit: 50 })
      setCloudTasks(page.items)
    } catch {
      // The local sidebar still works when cloud tasks are unavailable.
    }
  }, [cloudTasksSignedIn])

  useEffect(() => {
    if (cloudOpen) return
    void refreshCloudTasks()
  }, [cloudOpen, refreshCloudTasks])

  useEffect(() => {
    if (!window.linksense.onBrowserState) return
    const previousActive = new Map<string, string | null>()
    const update = (state: BrowserState) => {
      setBrowsers(previous => ({ ...previous, [state.taskId]: state }))
      const changed = previousActive.get(state.taskId) !== state.activePageId
      previousActive.set(state.taskId, state.activePageId)
      setWorkbench(previous => {
        const next = syncBrowserTabs(previous, state)
        return changed && state.control === 'agent' && state.activePageId
          ? activateWorkbenchTab(next, `${state.taskId}:browser:${state.activePageId}`) : next
      })
    }
    const off = window.linksense.onBrowserState(update)
    void window.linksense.browserList().then(states => states.forEach(update)).catch(error => setError(String(error)))
    return off
  }, [])
  const autoPreviewedFiles = useRef(new Set<string>())
  const previewRequestSequence = useRef(0)

  // Latest values, readable from handlers and callbacks without re-creating them.
  const taskRef = useRef<string | null>(null)
  const setPermission = useCallback((pending: PendingPermission | null) => {
    setPermissions(previous => pending
      ? [...previous.filter(item => item.request.request_id !== pending.request.request_id), pending]
      : previous.filter((_, index) => index !== previous.findIndex(item => item.request.task_id === taskRef.current)))
  }, [])
  const setElicitation = useCallback((pending: PendingElicitation | null) => {
    setElicitations(previous => pending
      ? [...previous.filter(item => item.request.request_id !== pending.request.request_id), pending]
      : previous.filter((_, index) => index !== previous.findIndex(item => item.request.task_id === taskRef.current)))
  }, [])
  const agentRef = useRef<AgentId | null>(null)
  const optimisticSequence = useRef(0)
  const bootstrapped = useRef(false)
  const tasksRef = useRef<Record<string, Task[]>>({})
  const projectsRef = useRef<Project[]>([])
  useEffect(() => {
    taskRef.current = taskId
  }, [taskId])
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
    if (!enabled && defaultProvider === id) {
      const fallback = agents.find(
        (candidate) => candidate.id !== id && candidate.available && enabledProviders[candidate.id],
      )
      if (fallback) {
        setDefaultProvider(fallback.id)
        try {
          localStorage.setItem(DEFAULT_PROVIDER_KEY, fallback.id)
        } catch {
          // The preference still applies for this app session.
        }
      }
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
  }, [agents, defaultProvider, enabledProviders, fail])

  const rescanProviders = useCallback(async () => {
    const startedAt = performance.now()
    setScanningProviders(true)
    setError(null)
    try {
      setAgents(await request<Agent[]>('agent.list'))
    } catch (err) {
      fail(err)
    } finally {
      // Keep fast local scans visible long enough to register as feedback.
      const remaining = 450 - (performance.now() - startedAt)
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
      setScanningProviders(false)
    }
  }, [fail])

  const openProviderSetup = useCallback(
    (id: AgentId) => {
      void window.linksense.openExternal(PROVIDER_SETUP_URLS[id]).catch(fail)
    },
    [fail],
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
    setTasksByProject((prev) => ({ ...prev, [taskBucket(projectId)]: t }))
    return t
  }, [])

  /**
   * Open the chat a new message in `projectId` will start in, creating a draft task if
   * the project has none. Its sessions come up right away, so the picker shows real
   * models and effort levels before anything is sent.
   */
  const openDraft = useCallback(async (projectId: string | null, known?: Task[]) => {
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
    composerDrafts.current.set(task.id, { text: '', attachments: [] })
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
    composerDrafts.current.delete(task.id)
    threadPositions.current.delete(task.id)
    const bucket = taskBucket(task.project_id)
    setTasksByProject((prev) => ({
      ...prev,
      [bucket]: (prev[bucket] ?? []).filter((t) => t.id !== task.id),
    }))
    request('task.delete', { task_id: task.id }).catch(() => {})
  }, [])

  // Initial load: agents, projects, every project's tasks, then a new chat to start in.
  useEffect(() => {
    // React Strict Mode intentionally replays effects in development. Creating a draft
    // is not idempotent, so guard the one-time boot sequence explicitly.
    if (bootstrapped.current) return
    bootstrapped.current = true
    request<Agent[]>('agent.list').then(setAgents).catch(fail)
    request<Project[]>('project.list')
      .then(async (ps) => {
        setProjects(ps)
        const [projectless] = await Promise.all([
          loadTasks(null),
          ...ps.map((p) => loadTasks(p.id)),
        ])
        await openDraft(null, projectless)
      })
      .catch(fail)
  }, [fail, loadTasks, openDraft])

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
        if (live) setMessages(m)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [taskId, fail])

  // Session commands and skills are independent ACP events, not chat messages.
  useEffect(() => {
    if (!taskId) return
    let live = true
    request<AgentEvent[]>('chat.events', { task_id: taskId })
      .then((events) => {
        if (!live) return
        setBackgroundEvents(previous => [...new Map([...events, ...previous].map(event => [event.id, event])).values()])
        for (const event of events) applyCommandEvent(event)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [applyCommandEvent, fail, taskId])

  /** Move a task to the top of its project after activity, counting new messages. */
  const bumpTask = useCallback((id: string, added = 0) => {
    const now = new Date().toISOString()
    setTasksByProject((prev) => {
      const next = { ...prev }
      for (const pid of Object.keys(next)) {
        if (!next[pid].some((t) => t.id === id)) continue
        next[pid] = next[pid]
          .map((t) =>
            t.id === id ? { ...t, updated_at: now, message_count: t.message_count + added } : t,
          )
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      }
      return next
    })
  }, [])

  /** Replays can shorten a transcript, so update its count rather than applying a delta. */
  const setTaskActivity = useCallback((id: string, messageCount: number, title?: string) => {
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
                  title: title ?? t.title,
                  updated_at: now,
                  message_count: messageCount,
                }
              : t,
          )
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      }
      return next
    })
  }, [])

  // Core notifications, permission requests, and exit.
  useEffect(() => {
    const offNotification = window.linksense.onNotification((n) => {
      if (import.meta.env.DEV) console.log(`[rpc ⇠] ${n.method}`, JSON.stringify(n.params))
      switch (n.method) {
        case 'handoff.messages.accepted': {
          const { task_id: incomingTaskId } = n.params as { task_id: string }
          bumpTask(incomingTaskId, 2)
          if (incomingTaskId === taskRef.current) {
            void request<Message[]>('chat.history', { task_id: incomingTaskId }).then(history => {
              if (incomingTaskId !== taskRef.current) return
              setMessages(previous => {
                const current = new Map(previous.map(message => [message.id, message]))
                const known = new Set(history.map(message => message.id))
                return [...history.map(message => current.get(message.id) ?? message),
                  ...previous.filter(message => !known.has(message.id))]
              })
            }).catch(fail)
          }
          return
        }
        case 'runtime.request.closed': {
          const id = (n.params as { request_id: string }).request_id
          setPermissions(previous => previous.filter(p => p.request.request_id !== id))
          setElicitations(previous => previous.filter(p => p.request.request_id !== id))
          return
        }
        case 'chat.update': {
          const u = n.params as ChatUpdate
          markTaskWorking(u.task_id, true)
          if (u.task_id !== taskRef.current) return
          setMessages((prev) => applyUpdate(prev, u, agentRef.current))
          return
        }
        case 'chat.done': {
          const d = n.params as ChatDone
          markTaskWorking(d.task_id, false)
          bumpTask(d.task_id)
          if (d.task_id !== taskRef.current) return
          setCancelling(false)
          setMessages((prev) => applyDone(prev, d, agentRef.current))
          return
        }
        case 'chat.event': {
          const e = n.params as AgentEvent
          applyCommandEvent(e)
          if (e.task_id === taskRef.current) setBackgroundEvents(previous => [...previous, e])
          if (import.meta.env.DEV) {
            console.log(`[chat.event] ${e.agent} ${e.kind}`, e.task_id)
          }
          return
        }
        case 'agent.status': {
          const s = n.params as AgentStatus
          setStatuses((prev) => ({ ...prev, [pairKey(s.task_id, s.agent)]: s }))
          if (s.state === 'exited') {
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
          setConfigs((prev) => ({ ...prev, [pairKey(c.task_id, c.agent)]: c.options }))
          return
        }
      }
    })
    const offPermission = window.linksense.onPermissionRequest(
      (req) =>
        new Promise<PermissionResponse | null>((resolve) => {
          if (import.meta.env.DEV) console.log('[rpc ⇠] permission.request', JSON.stringify(req))
          setPermission({ request: req, resolve })
        }),
    )
    const offElicitation = window.linksense.onElicitationRequest(
      (req) =>
        new Promise<ElicitationResponse | null>((resolve) => {
          if (import.meta.env.DEV) console.log('[rpc ⇠] elicitation.request', JSON.stringify(req))
          setElicitation({ request: req, resolve })
        }),
    )
    const offExit = window.linksense.onCoreExited((exit) => {
      setPermissions([])
      setElicitations([])
      setWorkingTasks(new Set())
      setCoreExited(
        `Core exited (code ${exit.code ?? '-'}, signal ${exit.signal ?? '-'}). Restart LinkSense.`,
      )
    })
    const offRestarted = window.linksense.onCoreRestarted(() => {
      window.location.reload()
    })
    return () => {
      offNotification()
      offPermission()
      offElicitation()
      offExit()
      offRestarted()
    }
  }, [applyCommandEvent, bumpTask, markTaskWorking, setPermission, setElicitation])

  // Disabled providers remain visible in Settings but are neither started nor offered in
  // the composer. Keep the current session's runtime or use the device's default for a new task.
  const composerAgents = agents.map((candidate) => ({
    ...candidate,
    available: candidate.available && enabledProviders[candidate.id],
  }))
  const available = composerAgents.filter((candidate) => candidate.available)
  const isAvailable = (id: AgentId | null | undefined): id is AgentId =>
    !!id && available.some((a) => a.id === id)
  const lastUsed = messages.findLast(message => message.agent !== null)?.agent
  const agent: AgentId | null = lastUsed
    ? isAvailable(lastUsed) ? lastUsed : null
    : isAvailable(defaultProvider) ? defaultProvider : (available[0]?.id ?? null)

  useEffect(() => {
    agentRef.current = agent
  }, [agent])

  useEffect(() => {
    if (!taskId || !agent) return
    request('agent.connect', { task_id: taskId, agent }).catch(fail)
  }, [taskId, agent, fail])

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((o) => {
      try {
        localStorage.setItem(SIDEBAR_KEY, o ? 'closed' : 'open')
      } catch {
        // Per-viewer convenience only.
      }
      return !o
    })
  }, [])

  const currentTask = useCallback(
    () =>
      Object.values(tasksRef.current)
        .flat()
        .find((t) => t.id === taskRef.current) ?? null,
    [],
  )

  const newChat = useCallback(() => {
    setActiveView('chat')
    const current = currentTask()
    if (isDraft(current) && current?.project_id === null) return
    dropIfDraft(taskRef.current)
    setEditingMessage(null)
    void openDraft(null).catch(fail)
  }, [currentTask, dropIfDraft, openDraft, fail])

  const selectTask = useCallback(
    (id: string) => {
      setActiveView('chat')
      if (id === taskRef.current) return
      dropIfDraft(taskRef.current)
      setCancelling(false)
      setEditingMessage(null)
      if (!composerDrafts.current.has(id)) {
        composerDrafts.current.set(id, { text: '', attachments: [] })
      }
      setTaskId(id)
      setMessages([])
    },
    [dropIfDraft],
  )

  useEffect(() => {
    return window.linksense.onOpenTask(selectTask)
  }, [selectTask])

  const selectProject = useCallback(
    (pid: string | null) => {
      setActiveView('chat')
      const current = currentTask()
      if (current && isDraft(current) && current.project_id === pid) return
      dropIfDraft(taskRef.current)
      setCancelling(false)
      setEditingMessage(null)
      void openDraft(pid).catch(fail)
    },
    [currentTask, dropIfDraft, openDraft, fail],
  )

  const addProject = useCallback(async () => {
    setActiveView('chat')
    const dir = await window.linksense.pickDirectory()
    if (!dir) return
    try {
      const p = await request<Project>('project.create', { name: basename(dir), path: dir })
      setProjects((prev) => [...prev, p])
      setTasksByProject((prev) => ({ ...prev, [p.id]: [] }))
      dropIfDraft(taskRef.current)
      await openDraft(p.id, [])
    } catch (err) {
      fail(err)
    }
  }, [dropIfDraft, openDraft, fail])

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

  const renameTask = useCallback(
    async (id: string, title: string) => {
      try {
        setError(null)
        const renamed = await request<Task>('task.rename', { task_id: id, title })
        const bucket = taskBucket(renamed.project_id)
        setTasksByProject((prev) => ({
          ...prev,
          [bucket]: (prev[bucket] ?? []).map((task) =>
            task.id === id ? renamed : task,
          ),
        }))
      } catch (err) {
        fail(err)
        throw err
      }
    },
    [fail],
  )

  const deleteProject = useCallback(
    async (id: string) => {
      const deletedTasks = tasksRef.current[id] ?? []
      const deletedIds = new Set(deletedTasks.map((task) => task.id))
      const selectedWillClose = !!taskRef.current && deletedIds.has(taskRef.current)
      try {
        setError(null)
        await request('project.delete', { project_id: id })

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
        for (const deletedId of deletedIds) {
          composerDrafts.current.delete(deletedId)
          threadPositions.current.delete(deletedId)
        }

        if (permission && deletedIds.has(permission.request.task_id)) {
          permission.resolve(null)
          setPermission(null)
        }
        if (elicitation && deletedIds.has(elicitation.request.task_id)) {
          elicitation.resolve({ action: 'cancel' })
          setElicitation(null)
        }
        if (!selectedWillClose) return
        taskRef.current = null
        setTaskId(null)
        setMessages([])
        setEditingMessage(null)
        setCancelling(false)
        await openDraft(null, nextTasks[PROJECTLESS_TASKS] ?? [])
      } catch (err) {
        fail(err)
        throw err
      }
    },
    [elicitation, fail, openDraft, permission, setPermission, setElicitation],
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
        composerDrafts.current.delete(id)
        threadPositions.current.delete(id)
        if (permission?.request.task_id === id) {
          permission.resolve(null)
          setPermission(null)
        }
        if (elicitation?.request.task_id === id) {
          elicitation.resolve({ action: 'cancel' })
          setElicitation(null)
        }
        if (!selectedWillClose) return
        taskRef.current = null
        setTaskId(null)
        setMessages([])
        setEditingMessage(null)
        setCancelling(false)
        await openDraft(task.project_id, remaining)
      } catch (err) {
        fail(err)
        throw err
      }
    },
    [elicitation, fail, markTaskWorking, openDraft, permission, setPermission, setElicitation],
  )



  // Not memoized: the React Compiler lint cannot prove `agent` stable across the
  // attachment handling below, and nothing downstream is memoized anyway.
  const send = async (
    text: string,
    attachments: Attachment[],
    interrupt = false,
  ): Promise<boolean> => {
    const id = taskRef.current
    if (!agent || !id) return false
    const originalTask = currentTask()
    const firstMessage = isDraft(originalTask)
    const firstFile = attachments.find((a) => a.type === 'file')
    const optimisticTitle = text.trim()
      ? titleFrom(text, t('app.newChat'))
      : firstFile
        ? basename(firstFile.path)
        : t('chat.imageTitle')
    const optimisticKey = ++optimisticSequence.current
    const temporaryUserId = `optimistic-user-${optimisticKey}`
    const temporaryAssistantId = `optimistic-assistant-${optimisticKey}`
    const now = new Date().toISOString()
    const parts = partsFrom(text, attachments)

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
    if (firstMessage && originalTask) {
      const bucket = taskBucket(originalTask.project_id)
      setTasksByProject((prev) => ({
        ...prev,
        [bucket]: (prev[bucket] ?? []).map((t) =>
          t.id === id ? { ...t, title: optimisticTitle } : t,
        ),
      }))
    }
    bumpTask(id, 2)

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
      if (interrupt) {
        // Queue the correction first, then interrupt the active turn. The agent connection
        // keeps the new Job queued and starts it as soon as cancellation settles.
        if (permission) {
          permission.resolve(null)
          setPermission(null)
        }
        if (elicitation) {
          elicitation.resolve({ action: 'cancel' })
          setElicitation(null)
        }
        void request('chat.cancel', { task_id: id }).catch(fail)
      }
      if (firstMessage) {
        void request<Task>('task.rename', { task_id: id, title: optimisticTitle })
          .then((renamed) => {
            const bucket = taskBucket(renamed.project_id)
            setTasksByProject((prev) => ({
              ...prev,
              [bucket]: (prev[bucket] ?? []).map((t) =>
                t.id === id ? { ...t, title: renamed.title } : t,
              ),
            }))
          })
          .catch(fail)
      }
      return true
    } catch (err) {
      setMessages((prev) =>
        prev.filter((m) => m.id !== temporaryUserId && m.id !== temporaryAssistantId),
      )
      if (originalTask) {
        const bucket = taskBucket(originalTask.project_id)
        setTasksByProject((prev) => ({
          ...prev,
          [bucket]: (prev[bucket] ?? []).map((t) =>
            t.id === id ? originalTask : t,
          ),
        }))
      }
      markTaskWorking(id, false)
      fail(err)
      return false
    }
  }



  /** Replace a user turn and replay from there. Later transcript turns are intentionally
   * replaced; working-tree edits are not rolled back. */
  const editAndResend = async (
    source: Message,
    text: string,
    attachments: Attachment[],
  ): Promise<boolean> => {
    const id = taskRef.current
    if (!agent || !id || source.task_id !== id) return false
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
    const firstTurn = prefix.length === 0
    const firstFile = attachments.find((attachment) => attachment.type === 'file')
    const nextTitle = firstTurn
      ? text.trim()
        ? titleFrom(text, t('app.newChat'))
        : firstFile
          ? basename(firstFile.path)
          : t('chat.imageTitle')
      : undefined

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
      if (nextTitle) {
        void request<Task>('task.rename', { task_id: id, title: nextTitle }).catch(fail)
      }
      return true
    } catch (err) {
      markTaskWorking(id, false)
      setMessages(originalMessages)
      setTaskActivity(id, originalMessages.length, originalTask?.title)
      fail(err)
      return false
    }
  }

  const retry = async (source: Message): Promise<void> => {
    const id = taskRef.current
    const targetAgent = agent ?? source.agent
    if (!targetAgent || !id || source.task_id !== id || source.role !== 'assistant') return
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
      permission.resolve(null)
      setPermission(null)
    }
    if (elicitation) {
      elicitation.resolve({ action: 'cancel' })
      setElicitation(null)
    }
    request('chat.cancel', { task_id: taskId }).catch((err) => {
      setCancelling(false)
      fail(err)
    })
  }, [taskId, cancelling, elicitation, permission, fail, setPermission, setElicitation])

  const setConfig = useCallback(
    async (target: AgentId, configId: string, value: string | boolean) => {
      if (!taskId) return
      setSettingConfig(configId)
      setError(null)
      try {
        await request('agent.set_config', {
          task_id: taskId,
          agent: target,
          config_id: configId,
          value,
        })
        setError(null)
      } catch (err) {
        fail(err)
      } finally {
        setSettingConfig(null)
      }
    },
    [taskId, fail],
  )

  const resolvePermission = useCallback(
    (optionId: string | null) => {
      permission?.resolve({ option_id: optionId })
      setPermission(null)
    },
    [permission, setPermission],
  )

  const resolveElicitation = useCallback(
    (response: ElicitationResponse) => {
      elicitation?.resolve(response)
      setElicitation(null)
    },
    [elicitation, setElicitation],
  )

  const task = taskId
    ? (Object.values(tasksByProject)
        .flat()
        .find((t) => t.id === taskId) ?? null)
    : null
  const draft = !task || isDraft(task)
  const draftProjectId = draft ? (task?.project_id ?? null) : null
  const projectPath = task?.project_id
    ? projects.find((project) => project.id === task.project_id)?.path ?? null
    : null

  const optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>> = taskId
    ? Object.fromEntries(available.map((a) => [a.id, configs[pairKey(taskId, a.id)] ?? null]))
    : {}
  const statusByAgent: Partial<Record<AgentId, AgentStatus | null>> = taskId
    ? Object.fromEntries(available.map((a) => [a.id, statuses[pairKey(taskId, a.id)] ?? null]))
    : {}
  const providerStatusByAgent: Partial<Record<AgentId, AgentStatus | null>> = taskId
    ? Object.fromEntries(agents.map((a) => [a.id, statuses[pairKey(taskId, a.id)] ?? null]))
    : {}
  const streaming = messages.some((m) => m.status === 'streaming')
  const notice = coreExited ?? error

  const previewArtifact = useCallback(async (reference: ArtifactReference) => {
    if (!taskId) return
    if (!reference.path) {
      if (reference.url) await window.linksense.openExternal(reference.url).catch(fail)
      return
    }
    const openingTaskId = taskId
    const sequence = ++previewRequestSequence.current
    try {
      const preview = await window.linksense.inspectArtifact(openingTaskId, reference)
      setWorkbench((current) => openWorkbenchTab(
        current,
        artifactTab(openingTaskId, preview),
        sequence === previewRequestSequence.current,
      ))
    } catch (err) {
      fail(err)
    }
  }, [fail, taskId])

  const previewProjectFile = useCallback(async (reference: ProjectFileReference) => {
    if (!taskId) return
    const openingTaskId = taskId
    const sequence = ++previewRequestSequence.current
    try {
      const preview = await window.linksense.inspectProjectFile(openingTaskId, reference)
      setWorkbench((current) => openWorkbenchTab(
        current,
        projectFileTab(openingTaskId, preview),
        sequence === previewRequestSequence.current,
      ))
    } catch (err) {
      fail(err)
    }
  }, [fail, taskId])

  useEffect(() => {
    if (!taskId) return
    const declarations = messages.filter(message => message.task_id === taskId).flatMap((message) =>
      fileOutputsFromParts(message.parts).map((item) => ({
        ...item,
        key: `${taskId}:${message.id}:${item.key}`,
      })),
    )
    const latest = declarations.findLast(({ reference }) => shouldAutoPreviewArtifact(reference))
    if (!latest || autoPreviewedFiles.current.has(latest.key)) return
    autoPreviewedFiles.current.add(latest.key)
    if (latest.kind === 'artifact') void previewArtifact(latest.reference)
    else if (latest.reference.path) void previewProjectFile({ path: latest.reference.path })
  }, [messages, previewArtifact, previewProjectFile, taskId])

  const mainTitlebar = (
    <header
      className={`titlebar main-titlebar${!sidebarOpen && isMac ? ' with-traffic-lights' : ''}`}
    >
      {!sidebarOpen && (
        <button
          type="button"
          className="icon-btn no-drag"
          onClick={toggleSidebar}
          title={t('nav.openSidebar')}
          aria-label={t('nav.openSidebar')}
        >
          <IconSidebarToggle open={false} size={18} />
        </button>
      )}
      {activeView === 'chat' && task && !draft && (
        <span className="execution-mode-badge">{t('mode.local')}</span>
      )}
      <div className="main-title">
        {activeView === 'settings'
          ? t('app.settings')
          : activeView === 'capabilities'
            ? t('capabilities.title')
            : activeView === 'sites'
              ? t('sites.title')
              : activeView === 'automations'
                ? t('automations.title')
                : activeView === 'knowledge'
                  ? t('knowledge.title')
                  : task && !draft
                    ? task.title
                    : t('app.newChat')}
      </div>
      {taskId && activeView === 'chat' && <button type="button" className="icon-btn no-drag" aria-label={t('chat.openBrowser')} title={t('chat.openTaskBrowser')} onClick={() => {
        const browser = tabsForTask(workbench, taskId).find(tab => tab.kind === 'browser')
        if (browser) setWorkbench(previous => activateWorkbenchTab(previous, browser.key))
        else void window.linksense.browserCreate(taskId).catch(fail)
      }}><IconDesktop size={17} /></button>}
    </header>
  )
  const taskWorkbenchTabs = tabsForTask(workbench, taskId)
  const activeWorkbenchTab = activeTabForTask(workbench, taskId)
  const workbenchOpen = activeWorkbenchTab !== null

  return (
    <>
    <div
      className={`app${cloudOpen ? ' is-hidden' : ''}`}
      aria-hidden={cloudOpen}
    >
      <Sidebar
        open={sidebarOpen}
        onToggle={toggleSidebar}
        settingsOpen={activeView === 'settings'}
        settingsNavigation={sidebarOpen && (
          <SettingsNavigation category={settingsCategory} onChange={setSettingsCategory} />
        )}
        capabilitiesOpen={activeView === 'capabilities'}
        sitesOpen={activeView === 'sites'}
        automationsOpen={activeView === 'automations'}
        knowledgeOpen={activeView === 'knowledge'}
        onOpenCapabilities={() => {
          setEditingMessage(null)
          setActiveView('capabilities')
        }}
        onOpenSites={() => {
          setEditingMessage(null)
          setActiveView('sites')
        }}
        onOpenAutomations={() => {
          setEditingMessage(null)
          setActiveView('automations')
        }}
        onOpenKnowledge={() => {
          setEditingMessage(null)
          setActiveView('knowledge')
        }}
        onOpenSettings={() => {
          setSettingsReturnToCloud(false)
          setEditingMessage(null)
          setActiveView('settings')
        }}
        onBackToApp={() => {
          setActiveView('chat')
          if (settingsReturnToCloud) {
            setSettingsReturnToCloud(false)
            setCloudMounted(true)
            setCloudOpen(true)
          }
        }}
        projects={projects}
        tasksByProject={tasksByProject}
        workingTaskIds={workingTasks}
        selectedTaskId={activeView === 'chat' ? taskId : null}
        draft={activeView === 'chat' && draft}
        draftProjectId={draftProjectId}
        onNewChat={newChat}
        cloudTasks={cloudTasks}
        cloudTasksSignedIn={cloudTasksSignedIn}
        onSelectCloudTask={(id) => {
          setSettingsReturnToCloud(false)
          setEditingMessage(null)
          setCloudTaskId(id)
          setCloudMounted(true)
          setCloudOpen(true)
        }}
        onSelectTask={selectTask}
        onAddProject={addProject}
        onUpdateProject={updateProject}
        onDeleteProject={deleteProject}
        onRenameTask={renameTask}
        onDeleteTask={deleteTask}
      />
      <main
        className={`main${activeView !== 'chat' ? ' settings-open' : ''}`}
      >
        {activeView === 'settings' ? (
          <>
            {mainTitlebar}
            <Settings
              agents={agents}
              enabled={enabledProviders}
              category={settingsCategory}
              fallbackNavigation={!sidebarOpen && (
                <SettingsNavigation category={settingsCategory} onChange={setSettingsCategory} />
              )}
              statusByAgent={providerStatusByAgent}
              scanning={scanningProviders}
              providerChangesLocked={workingTasks.size > 0}
              theme={theme}
              onEnabledChange={updateProviderEnabled}
              onRescan={() => void rescanProviders()}
              onOpenSetup={openProviderSetup}
              onThemeChange={updateTheme}
              projectPath={projectPath}
            />
          </>
        ) : activeView === 'capabilities' ? (
          <>
            {mainTitlebar}
            <CapabilitiesPage
              onOpenSettings={() => {
                setEditingMessage(null)
                setActiveView('settings')
              }}
            />
          </>
        ) : activeView === 'sites' ? (
          <>
            {mainTitlebar}
            <SitesPage
              onOpenSettings={() => {
                setEditingMessage(null)
                setActiveView('settings')
              }}
            />
          </>
        ) : activeView === 'automations' ? (
          <>
            {mainTitlebar}
            <AutomationsPage
              onOpenSettings={() => {
                setEditingMessage(null)
                setActiveView('settings')
              }}
            />
          </>
        ) : activeView === 'knowledge' ? (
          <>
            {mainTitlebar}
            <KnowledgePage
              onOpenSettings={() => {
                setEditingMessage(null)
                setActiveView('settings')
              }}
            />
          </>
        ) : (
          <ProjectFileReferenceProvider taskId={taskId} onOpen={previewProjectFile}>
            <div className={`workspace-shell${workbenchOpen ? ' has-workbench' : ''}`}>
              <ChatSurface
                titlebar={mainTitlebar}
                draft={draft}
                ariaLabel={t('chat.surfaceAria')}
                thread={
                  <Thread
                    key={`thread-${taskId ?? NO_TASK}`}
                    visible={!cloudOpen}
                    savedScrollTop={taskId ? threadPositions.current.get(taskId) : undefined}
                    onRememberScroll={rememberThreadScroll}
                    backgroundParts={backgroundEvents.filter(event => event.task_id === taskId).map(event => ({ type: 'event', kind: event.kind, data: event.data }))}
                    messages={messages}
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
                    empty={
                      draft ? (
                        <div className="hero">
                          <h1>{t('chat.hero')}</h1>
                        </div>
                      ) : null
                    }
                  />
                }
                composer={
                  !editingMessage ? (
                    <Composer
                      key={taskId ?? NO_TASK}
                      savedDraft={taskId ? composerDrafts.current.get(taskId) : undefined}
                      onRememberDraft={rememberComposerDraft}
                      draft={draft}
                      incomingDraft={localDraftTransfer}
                      onReceiveDraft={consumeLocalDraftTransfer}
                      onChooseCloud={(text) => {
                        setCloudTaskId(null)
                        setCloudDraftTransfer({ text })
                        setCloudMounted(true)
                        setCloudOpen(true)
                      }}
                      hasChat={task !== null}
                      projects={projects}
                      draftProjectId={draftProjectId}
                      onChooseProject={selectProject}
                      onAddProject={addProject}
                      agents={composerAgents}
                      agent={agent}
                      optionsByAgent={optionsByAgent}
                      statusByAgent={statusByAgent}
                      settingConfig={settingConfig}
                      onSetConfig={setConfig}
                      commands={agent && taskId ? commands[pairKey(taskId, agent)] ?? [] : []}
                      streaming={streaming}
                      cancelling={cancelling}
                      onSend={send}
                      onCancel={cancel}
                    />
                  ) : undefined
                }
              />
              {activeWorkbenchTab && workbenchOpen && (
                <WorkbenchPanel
                  tabs={taskWorkbenchTabs}
                  active={activeWorkbenchTab}
                  browserState={taskId ? browsers[taskId] : undefined}
                  onHide={() => { if (taskId) setWorkbench(previous => ({ ...previous, hiddenByTask: { ...previous.hiddenByTask, [taskId]: true } })) }}
                  onNewBrowser={() => { if (taskId) void window.linksense.browserCreate(taskId).catch(fail) }}
                  onSelect={(key) => setWorkbench((current) => activateWorkbenchTab(current, key))}
                  onClose={(key) => {
                    const tab = taskWorkbenchTabs.find(tab => tab.key === key)
                    if (tab?.kind === 'browser') {
                      void window.linksense.browserCommand(tab.taskId, { type: 'close', pageId: tab.pageId }).catch(fail)
                    } else setWorkbench((current) => closeWorkbenchTab(current, key))
                  }}
                  onOpen={(tab) => {
                    if (tab.kind === 'browser') return
                    const operation = tab.kind === 'artifact'
                      ? window.linksense.openArtifact(tab.taskId, tab.preview.path)
                      : window.linksense.openProjectFile(tab.taskId, tab.preview)
                    void operation.catch(fail)
                  }}
                  onReveal={(tab) => {
                    if (tab.kind === 'browser') return
                    const operation = tab.kind === 'artifact'
                      ? window.linksense.revealArtifact(tab.taskId, tab.preview.path)
                      : window.linksense.revealProjectFile(tab.taskId, tab.preview)
                    void operation.catch(fail)
                  }}
                  onOpenPublished={(tab) => {
                    if (tab.kind === 'artifact' && tab.preview.sourceUrl) {
                      void window.linksense.openExternal(tab.preview.sourceUrl).catch(fail)
                    }
                  }}
                />
              )}
            </div>
          </ProjectFileReferenceProvider>
        )}

        {notice && (
          <div className={`toast${coreExited ? ' toast-error' : ''}`} role="alert">
            <span className="toast-text">{notice}</span>
            {!coreExited && (
              <button
                type="button"
                className="icon-btn small"
                onClick={() => setError(null)}
                aria-label={t('chat.dismiss')}
              >
                <IconClose size={14} />
              </button>
            )}
          </div>
        )}
      </main>
      <ButtonTooltip />
    </div>
    {cloudMounted && (
      <CloudWorkspace
        initialConversationId={cloudTaskId}
        incomingDraft={cloudDraftTransfer}
        visible={cloudOpen}
        onChooseLocal={(text) => {
          setCloudOpen(false)
          setLocalDraftTransfer({ text })
          newChat()
        }}
        onBackToLocal={() => {
          setCloudOpen(false)
          setActiveView('chat')
        }}
        onOpenSettings={() => {
          setSettingsReturnToCloud(true)
          setSettingsCategory('connection')
          setCloudOpen(false)
          setEditingMessage(null)
          setActiveView('settings')
        }}
      />
    )}
    </>
  )
}

function applyUpdate(prev: Message[], u: ChatUpdate, agent: AgentId | null): Message[] {
  const idx = prev.findIndex((m) => m.id === u.message_id)
  if (idx === -1) {
    const parts: Message['parts'] = []
    parts[u.part_index] = u.part
    return [
      ...prev,
      {
        id: u.message_id,
        task_id: u.task_id,
        role: 'assistant',
        agent,
        parts,
        created_at: new Date().toISOString(),
        status: 'streaming',
      },
    ]
  }
  const m = prev[idx]
  const parts = m.parts.slice()
  parts[u.part_index] = u.part
  const next = prev.slice()
  next[idx] = { ...m, parts }
  return next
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
  const hasRealAssistant = prev.some((message) => message.id === assistantMessageId)
  return prev
    .filter((message) => message.id !== temporaryAssistantId || !hasRealAssistant)
    .map((message) => {
      if (message.id === temporaryAssistantId) return { ...message, id: assistantMessageId }
      if (message.id === assistantMessageId && !message.agent) return { ...message, agent }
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
