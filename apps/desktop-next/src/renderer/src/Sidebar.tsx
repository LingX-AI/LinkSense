import { conversationSchema } from '@linksense/shared'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeftIcon, ChevronRight, ChevronsUpDown as IconSort, Ellipsis as IconMore, Folder as IconFolder,
  FolderPlus as IconFolderPlus,
  Bell, Clock3, ListFilter,
  MessageSquare as IconChat, Pencil as IconEdit, Plus as IconPlus,
  Pin, PinOff, Settings2 as IconSettings, Trash2 as IconTrash, X as IconClose,
} from 'lucide-react'
import { DEFAULT_AI_HARNESS, type AiHarnessKind } from '@linksense/shared'
import type { Project, Task } from '../../shared/protocol'
import { cloudAgentName, mergeRecentTasks } from './taskStart'
import { cloudAttention, localAttention, matchesTaskFilter, taskIndicator, type TaskIndicator } from './taskAttention'
import { LocationIcon } from './ExecutionModeSwitch'
import type { CloudHistory } from './useCloudHistory'
import { ContextMenu, Menu, type MenuEntry } from './Menu'
import { SidebarTitlebar, type TitlebarNavigation } from './DesktopTitlebar'
import { nextRecentTask } from './workspaceShortcuts'
import { KeyboardShortcuts } from './KeyboardShortcuts'

type SortMode = 'recent' | 'name'
type Confirming =
  | { type: 'project'; id: string; name: string }
  | { type: 'task'; id: string; name: string }
type ProjectEditor = { project: Project; name: string; path: string; saving: boolean }
type ItemContextMenu = {
  type: 'project' | 'task'
  id: string
  name: string
  x: number
  y: number
  keyboard: boolean
}
type ChatRenameState = {
  location: 'local' | 'cloud'
  id: string
  original: string
  draft: string
  saving: boolean
  failed: boolean
}
type SidebarPreviewContent = { kind: 'project'; project: Project; taskCount: number; activeCount: number }
type SidebarPreview = SidebarPreviewContent & { left: number; top: number }

const SORT_KEY = 'linksense.sidebar.sort'
const COLLAPSED_PROJECTS_KEY = 'linksense.sidebar.collapsed-projects'
const COLLAPSED_SECTIONS_KEY = 'linksense.sidebar.collapsed-sections'
const SIDEBAR_WIDTH_KEY = 'linksense.sidebar.width'
const SIDEBAR_DEFAULT_WIDTH = 248
const SIDEBAR_MIN_WIDTH = 220
const SIDEBAR_MAX_WIDTH = 480

function clampSidebarWidth(value: number) {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(value)))
}

function readSidebarWidth() {
  try {
    const value = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
    return Number.isFinite(value) && value > 0
      ? clampSidebarWidth(value)
      : SIDEBAR_DEFAULT_WIDTH
  } catch {
    return SIDEBAR_DEFAULT_WIDTH
  }
}

function readCollapsedItems(key: string) {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
  } catch {
    return new Set<string>()
  }
}

function SidebarSection({ label, className, expanded, onToggle, actions, children }: {
  label: string
  className?: string
  expanded: boolean
  onToggle: () => void
  actions?: ReactNode
  children: ReactNode
}) {
  const contentId = useId()
  return (
    <section aria-label={label} className={className}>
      <div className="section-head flex items-center justify-between mt-[13px] mb-1 pe-[9px] text-[11.5px] font-semibold text-muted">
        <button type="button" className="sidebar-section-toggle flex flex-1 items-center gap-1 min-w-0 min-h-[26px] px-1.5 rounded-[var(--r-sm)] text-start hover:bg-hover hover:text-ink focus-visible:outline-offset-[-2px] [&>svg]:flex-none [&[aria-expanded='true']>svg]:rotate-90 [&>span]:truncate pointer-coarse:min-h-[var(--nav-row)]" aria-controls={contentId}
          aria-expanded={expanded} onClick={onToggle}>
          <ChevronRight size={13} aria-hidden="true" />
          <span>{label}</span>
        </button>
        {actions}
      </div>
      <div id={contentId} hidden={!expanded}>{children}</div>
    </section>
  )
}

function readSort(): SortMode {
  try {
    return localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'recent'
  } catch {
    return 'recent'
  }
}

function compactPath(value: string) {
  return value
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')
}

function clickTextOffset(target: HTMLElement, x: number, y: number): number | null {
  const documentWithCaret = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  const range = documentWithCaret.caretRangeFromPoint?.(x, y)
  if (range) {
    node = range.startContainer
    offset = range.startOffset
  } else {
    const position = documentWithCaret.caretPositionFromPoint?.(x, y)
    if (position) {
      node = position.offsetNode
      offset = position.offset
    }
  }
  if (!node || !target.contains(node)) return null
  if (node.nodeType === Node.TEXT_NODE) {
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
    let count = 0
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if (current === node) return count + offset
      count += current.textContent?.length ?? 0
    }
  }
  const prefix = document.createRange()
  prefix.selectNodeContents(target)
  prefix.setEnd(node, offset)
  return prefix.toString().length
}

function folderName(value: string) {
  const parts = value.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || value
}

interface Props {
  open: boolean
  onToggle: () => void
  navigation?: TitlebarNavigation
  settingsOpen: boolean
  settingsNavigation?: ReactNode
  capabilitiesOpen: boolean
  automationsOpen: boolean
  knowledgeOpen: boolean
  onOpenCapabilities: () => void
  onOpenAutomations: () => void
  onOpenKnowledge: () => void
  onOpenSettings: () => void
  onOpenSearch: () => void
  attentionCount: number
  onOpenAttention: () => void
  onBackToApp: () => void
  projects: Project[]
  tasksByProject: Record<string, Task[]>
  workingTaskIds: ReadonlySet<string>
  unreadTaskIds: ReadonlySet<string>
  selectedTaskId: string | null
  /** The selected chat has not started yet (or there is none). */
  draft: boolean
  /** Project the new chat lives in; highlighted while `draft`. */
  draftProjectId: string | null
  onNewChat: () => void
  onNewProjectChat: (projectId: string) => void
  cloudHistory: CloudHistory
  selectedCloudId: string | null
  waitingTaskIds: ReadonlySet<string>
  onSelectCloudTask: (id: string) => void
  onSelectTask: (id: string) => void
  onAddProject: () => void
  onUpdateProject: (id: string, name: string, path: string) => Promise<void>
  onDeleteProject: (id: string) => Promise<void>
  onRenameChat: (location: 'local' | 'cloud', id: string, title: string) => Promise<void>
  recentProjectId?: string | null
  onSetPinned: (location: 'local' | 'cloud', id: string, pinned: boolean) => void | Promise<void>
  onDeleteTask: (id: string) => Promise<void>
}

export function Sidebar({
  open,
  onToggle,
  navigation,
  settingsOpen,
  settingsNavigation,
  capabilitiesOpen,
  automationsOpen,
  knowledgeOpen,
  onOpenCapabilities,
  onOpenAutomations,
  onOpenKnowledge,
  onOpenSettings,
  onOpenSearch,
  attentionCount,
  onOpenAttention,
  onBackToApp,
  projects,
  tasksByProject,
  workingTaskIds,
  unreadTaskIds,
  selectedTaskId,
  draft,
  draftProjectId,
  onNewChat,
  onNewProjectChat,
  cloudHistory,
  selectedCloudId,
  waitingTaskIds,
  onSelectCloudTask,
  onSelectTask,
  onAddProject,
  onUpdateProject,
  onDeleteProject,
  onRenameChat,
  recentProjectId = null,
  onSetPinned,
  onDeleteTask,
}: Props) {
  const { t } = useTranslation()
  const [sort, setSort] = useState<SortMode>(readSort)
  const [collapsedProjects, setCollapsedProjects] = useState(() => readCollapsedItems(COLLAPSED_PROJECTS_KEY))
  const [collapsedSections, setCollapsedSections] = useState(() => readCollapsedItems(COLLAPSED_SECTIONS_KEY))
  const recentsExpanded = !collapsedSections.has('recents')
  const projectsExpanded = !collapsedSections.has('projects')
  const [projectEditor, setProjectEditor] = useState<ProjectEditor | null>(null)
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  const [resizing, setResizing] = useState(false)
  const [itemContextMenu, setItemContextMenu] = useState<ItemContextMenu | null>(null)
  const [sidebarPreview, setSidebarPreview] = useState<SidebarPreview | null>(null)
  const [renamingChat, setRenamingChat] = useState<ChatRenameState | null>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const renameSaving = useRef(false)
  const renameClosing = useRef(false)
  const renameKey = renamingChat ? `${renamingChat.location}:${renamingChat.id}` : null
  const renameCaret = useRef<number | null>(null)
  const previewTimer = useRef<number | null>(null)
  const previewHideTimer = useRef<number | null>(null)
  const sidebarWidthRef = useRef(sidebarWidth)
  const sidebarResizeRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
  } | null>(null)

  const clearPreviewTimer = useCallback(() => {
    if (previewTimer.current === null) return
    window.clearTimeout(previewTimer.current)
    previewTimer.current = null
  }, [])

  const clearPreviewHideTimer = useCallback(() => {
    if (previewHideTimer.current === null) return
    window.clearTimeout(previewHideTimer.current)
    previewHideTimer.current = null
  }, [])

  const hideSidebarPreview = useCallback(() => {
    clearPreviewTimer()
    clearPreviewHideTimer()
    setSidebarPreview(null)
  }, [clearPreviewHideTimer, clearPreviewTimer])

  useLayoutEffect(() => {
    if (!renamingChat || renamingChat.saving) return
    const field = renameInput.current
    if (!field) return
    field.focus({ preventScroll: true })
    const caret = renameCaret.current === null
      ? field.value.length
      : Math.max(0, Math.min(renameCaret.current, field.value.length))
    renameCaret.current = null
    field.setSelectionRange(caret, caret)
  }, [renameKey, renamingChat?.saving])

  const updateSidebarWidth = (value: number) => {
    const next = clampSidebarWidth(value)
    sidebarWidthRef.current = next
    setSidebarWidth(next)
    return next
  }

  const persistSidebarWidth = (value: number) => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(value))
    } catch {
      // Resizing remains functional when local persistence is unavailable.
    }
  }

  const finishSidebarResize = () => {
    if (!sidebarResizeRef.current) return
    sidebarResizeRef.current = null
    setResizing(false)
    document.body.classList.remove('sidebar-resize-active')
    persistSidebarWidth(sidebarWidthRef.current)
  }

  const beginSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    hideSidebarPreview()
    sidebarResizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: sidebarWidthRef.current,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    document.body.classList.add('sidebar-resize-active')
    setResizing(true)
  }

  const moveSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const resize = sidebarResizeRef.current
    if (!resize || resize.pointerId !== event.pointerId) return
    updateSidebarWidth(resize.startWidth + event.clientX - resize.startX)
  }

  const resizeSidebarFromKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16
    let next: number | null = null
    if (event.key === 'ArrowLeft') next = sidebarWidthRef.current - step
    if (event.key === 'ArrowRight') next = sidebarWidthRef.current + step
    if (event.key === 'Home') next = SIDEBAR_MIN_WIDTH
    if (event.key === 'End') next = SIDEBAR_MAX_WIDTH
    if (next === null) return
    event.preventDefault()
    persistSidebarWidth(updateSidebarWidth(next))
  }

  const schedulePreviewHide = useCallback(
    (delay: number) => {
      clearPreviewTimer()
      clearPreviewHideTimer()
      previewHideTimer.current = window.setTimeout(() => {
        previewHideTimer.current = null
        setSidebarPreview(null)
      }, delay)
    },
    [clearPreviewHideTimer, clearPreviewTimer],
  )

  const showSidebarPreview = useCallback(
    (
      anchor: HTMLButtonElement,
      content: SidebarPreviewContent,
      delay: number,
      estimatedHeight: number,
    ) => {
      clearPreviewTimer()
      clearPreviewHideTimer()
      const rect = anchor.getBoundingClientRect()
      const preview = {
        ...content,
        left: Math.max(
          8,
          Math.min(rect.right + (content.kind === 'project' ? 6 : 8), window.innerWidth - 328),
        ),
        top: Math.max(8, Math.min(rect.top - 1, window.innerHeight - estimatedHeight - 8)),
      }
      if (delay === 0) {
        setSidebarPreview(preview)
        return
      }
      previewTimer.current = window.setTimeout(() => {
        previewTimer.current = null
        setSidebarPreview(preview)
      }, delay)
    },
    [clearPreviewHideTimer, clearPreviewTimer],
  )

  useEffect(() => {
    if (!confirming && !projectEditor) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (confirming && !deleting) setConfirming(null)
      else if (projectEditor && !projectEditor.saving) setProjectEditor(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [confirming, deleting, projectEditor])

  useEffect(() => {
    const dismiss = () => hideSidebarPreview()
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('resize', dismiss)
      clearPreviewTimer()
      clearPreviewHideTimer()
    }
  }, [clearPreviewHideTimer, clearPreviewTimer, hideSidebarPreview])

  useEffect(
    () => () => {
      document.body.classList.remove('sidebar-resize-active')
    },
    [],
  )

  const chooseSort = (next: SortMode) => {
    setSort(next)
    try {
      localStorage.setItem(SORT_KEY, next)
    } catch {
      // Sorting is a local convenience; persistence is optional.
    }
  }

  const toggleProject = (projectId: string) => {
    hideSidebarPreview()
    setCollapsedProjects((current) => {
      const next = new Set(current)
      if (next.has(projectId)) next.delete(projectId)
      else next.add(projectId)
      try {
        localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...next]))
      } catch {
        // Collapsing remains functional when local persistence is unavailable.
      }
      return next
    })
  }

  const toggleSection = (section: 'recents' | 'projects') => {
    hideSidebarPreview()
    setItemContextMenu(null)
    const next = new Set(collapsedSections)
    if (next.has(section)) next.delete(section)
    else next.add(section)
    setCollapsedSections(next)
    try {
      localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify([...next]))
    } catch {
      // Collapsing remains functional when local persistence is unavailable.
    }
  }

  const orderedProjects = useMemo(() => {
    const projectActivity = (project: Project) => {
      const latest = (tasksByProject[project.id] ?? []).reduce(
        (value, task) =>
          task.message_count > 0 && task.updated_at > value ? task.updated_at : value,
        '',
      )
      return latest || project.created_at
    }
    return [...projects].sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      const recent = Number(b.id === recentProjectId) - Number(a.id === recentProjectId)
      return recent || projectActivity(b).localeCompare(projectActivity(a))
    })
  }, [projects, tasksByProject, sort, recentProjectId])
  const orderedTasksByProject = useMemo(() => {
    const ordered: Record<string, Task[]> = {}
    for (const [projectId, tasks] of Object.entries(tasksByProject)) {
      ordered[projectId] = [...tasks]
        .filter((task) => task.message_count > 0)
        .sort((a, b) =>
          (Number(b.pinned) - Number(a.pinned)) ||
          (sort === 'name'
            ? a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
            : b.updated_at.localeCompare(a.updated_at)),
        )
    }
    return ordered
  }, [tasksByProject, sort])
  const orderedTasks = (projectId: string) => orderedTasksByProject[projectId] ?? []
  const [recentLimit, setRecentLimit] = useState(12)
  const [taskFilter, setTaskFilter] = useState<'all' | 'active' | 'needs-input' | 'unread'>('all')
  const [agentFilter, setAgentFilter] = useState<AiHarnessKind | null>(null)
  const recents = useMemo(
    () => mergeRecentTasks(tasksByProject, cloudHistory.items, '', sort),
    [tasksByProject, cloudHistory.items, sort],
  )
  const agentChoices = useMemo(() => {
    const seen = new Set<AiHarnessKind>()
    for (const row of recents) {
      const agent = row.location === 'local' ? row.task.agent : row.task.ai_harness ?? DEFAULT_AI_HARNESS
      if (agent) seen.add(agent)
    }
    return [...seen].sort((a, b) => cloudAgentName[a].localeCompare(cloudAgentName[b]))
  }, [recents])
  const filteredRecents = useMemo(() => recents.filter(row => {
    const local = row.location === 'local' ? row.task : null
    const cloud = row.location === 'cloud' ? row.task : null
    const agent = local ? local.agent : cloud?.ai_harness ?? DEFAULT_AI_HARNESS
    if (agentFilter && agent !== agentFilter) return false
    const attention = local
      ? localAttention(local.id, { working: workingTaskIds, waiting: waitingTaskIds, unread: unreadTaskIds })
      : cloudAttention(cloud)
    return matchesTaskFilter(taskFilter, attention)
  }), [recents, agentFilter, taskFilter, workingTaskIds, waitingTaskIds, unreadTaskIds])
  const chooseTaskFilter = (next: typeof taskFilter) => {
    if (!recentsExpanded) toggleSection('recents')
    setTaskFilter(next)
  }
  const filterEntries: MenuEntry[] = [
    { id: 'all', label: t('runningMessages.all'), checked: taskFilter === 'all', onSelect: () => setTaskFilter('all') },
    { id: 'active', label: t('runningMessages.active'), checked: taskFilter === 'active', onSelect: () => chooseTaskFilter('active') },
    { id: 'needs-input', label: t('runningMessages.needsInput'), checked: taskFilter === 'needs-input', onSelect: () => chooseTaskFilter('needs-input') },
    { id: 'unread', label: t('runningMessages.unread'), checked: taskFilter === 'unread', onSelect: () => chooseTaskFilter('unread') },
    ...(agentChoices.length ? [
      { section: t('runningMessages.agentFilter') },
      { id: 'agent:all', label: t('runningMessages.allAgents'), checked: agentFilter === null, onSelect: () => setAgentFilter(null) },
      ...agentChoices.map(agent => ({
        id: 'agent:' + agent,
        label: cloudAgentName[agent],
        checked: agentFilter === agent,
        onSelect: () => setAgentFilter(current => current === agent ? null : agent),
      })),
    ] : []),
  ]
  const visibleRecents = filteredRecents.slice(0, recentLimit)
  const selectedInRecents = recentsExpanded && visibleRecents.some(item => item.location === 'local' && item.task.id === selectedTaskId)
  const goTo = (item: typeof recents[number]) => {
    hideSidebarPreview()
    if (item.location === 'local') onSelectTask(item.task.id)
    else onSelectCloudTask(item.task.id)
  }
  const cycleTask = (direction: 1 | -1) => {
    const selected = selectedCloudId ? 'cloud:' + selectedCloudId : selectedTaskId ? 'local:' + selectedTaskId : null
    const target = nextRecentTask(visibleRecents, selected, direction)
    if (target) goTo(target)
  }
  const taskRowItemClasses = (indicator: TaskIndicator) => {
    const resting = indicator === 'needs-input' ? 'pr-[114px]' : indicator ? 'pr-[38px]' : ''
    return `${resting} group-hover/nav:pr-11 group-focus-within/nav:pr-11 group-has-[.pill-open]/nav:pr-11`
  }
  const navItems = [
    { label: t('nav.automations'), action: onOpenAutomations, icon: <span className="nav-glyph nav-automations inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, active: automationsOpen },
    { label: t('nav.appsAndTools'), action: onOpenCapabilities, icon: <span className="nav-glyph nav-plugins inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, active: capabilitiesOpen },
    { label: t('nav.knowledge'), action: onOpenKnowledge, icon: <span className="nav-glyph nav-library inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, active: knowledgeOpen },
  ]
  useEffect(() => {
    if (settingsOpen) return
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.metaKey === event.ctrlKey || event.altKey || event.shiftKey || event.isComposing ||
          event.repeat || event.keyCode === 229 || event.defaultPrevented ||
          document.querySelector('dialog[open], [aria-modal=true], [role=menu], [data-popup-open], .inline-editor')) return
      if (event.key.toLowerCase() !== 'n') return
      event.preventDefault()
      onNewChat()
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [settingsOpen, onNewChat])

  const closeItemContextMenu = useCallback(() => setItemContextMenu(null), [])

  const startChatRename = (location: 'local' | 'cloud', id: string, title: string, caret: number | null = null) => {
    if (renameSaving.current) return
    hideSidebarPreview()
    closeItemContextMenu()
    renameClosing.current = false
    renameCaret.current = caret
    setRenamingChat({
      location,
      id,
      original: title,
      draft: title,
      saving: false,
      failed: false,
    })
  }

  const cancelChatRename = () => {
    if (renameSaving.current) return
    renameClosing.current = true
    setRenamingChat(null)
  }

  const commitChatRename = async (fromBlur = false) => {
    const current = renamingChat
    if (!current || renameSaving.current || renameClosing.current) return
    const next = current.draft.trim()
    if (!next) {
      if (fromBlur) cancelChatRename()
      return
    }
    if (next === current.original) {
      renameClosing.current = true
      setRenamingChat(null)
      return
    }
    renameSaving.current = true
    setRenamingChat(state => state ? { ...state, saving: true, failed: false } : state)
    try {
      await onRenameChat(current.location, current.id, next)
      renameClosing.current = true
      setRenamingChat(null)
    } catch {
      setRenamingChat(state => state && state.location === current.location && state.id === current.id
        ? { ...state, saving: false, failed: true }
        : state)
    } finally {
      renameSaving.current = false
    }
  }

  const renameInputHandlers = {
    value: renamingChat?.draft ?? '',
    maxLength: conversationSchema.shape.title.maxLength ?? undefined,
    readOnly: renamingChat?.saving,
    'aria-label': t('nav.chatName'),
    'aria-invalid': renamingChat?.failed || undefined,
    'aria-busy': renamingChat?.saving || undefined,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.value
      setRenamingChat(state => state ? { ...state, draft: value, failed: false } : state)
    },
    onBlur: () => void commitChatRename(true),
    onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        void commitChatRename()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelChatRename()
      }
    },
  }

  const handleChatActionKey = (event: ReactKeyboardEvent<HTMLElement>, location: 'local' | 'cloud', id: string, title: string) => {
    if (event.key === 'F2') {
      event.preventDefault()
      startChatRename(location, id, title)
    } else if (location === 'local') {
      openKeyboardItemMenu(event, 'task', id, title)
    }
  }

  const startChatRenameFromLabel = (
    event: ReactMouseEvent<HTMLSpanElement>,
    selected: boolean,
    location: 'local' | 'cloud',
    id: string,
    title: string,
  ) => {
    if (!selected) return
    event.preventDefault()
    event.stopPropagation()
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && selection.focusNode &&
        event.currentTarget.contains(selection.anchorNode) && event.currentTarget.contains(selection.focusNode)) return
    const caret = clickTextOffset(event.currentTarget, event.clientX, event.clientY)
    startChatRename(location, id, title, caret)
  }

  const openProjectEditor = (project: Project) => {
    hideSidebarPreview()
    closeItemContextMenu()
    setProjectEditor({ project, name: project.name, path: project.path, saving: false })
  }

  const openItemContextMenu = (
    event: ReactMouseEvent<HTMLElement>,
    type: ItemContextMenu['type'],
    id: string,
    original: string,
  ) => {
    if ((event.target as HTMLElement).closest('input, textarea')) return
    event.preventDefault()
    event.stopPropagation()
    hideSidebarPreview()
    setItemContextMenu({
      type,
      id,
      name: original,
      x: event.clientX,
      y: event.clientY,
      keyboard: false,
    })
  }

  const openKeyboardItemMenu = (
    event: ReactKeyboardEvent<HTMLElement>,
    type: ItemContextMenu['type'],
    id: string,
    original: string,
  ) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    event.stopPropagation()
    hideSidebarPreview()
    const rect = event.currentTarget.getBoundingClientRect()
    setItemContextMenu({
      type,
      id,
      name: original,
      x: rect.right - 8,
      y: rect.top + 8,
      keyboard: true,
    })
  }

  const itemEntries = (type: ItemContextMenu['type'], id: string, name: string): MenuEntry[] => {
    const entries: MenuEntry[] = [{
      id: 'rename',
      label: type === 'project' ? t('nav.edit') : t('nav.rename'),
      icon: <IconEdit size={14} />,
      onSelect: () => {
        if (type === 'project') {
          const project = projects.find((candidate) => candidate.id === id)
          if (project) openProjectEditor(project)
        } else {
          startChatRename('local', id, name)
        }
      },
    }]
    if (type === 'task') {
      const pinned = Object.values(tasksByProject).flat().find(task => task.id === id)?.pinned === true
      entries.push({
        id: pinned ? 'unpin' : 'pin',
        label: t(pinned ? 'nav.unpinChat' : 'nav.pinChat'),
        icon: pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onSelect: () => void onSetPinned('local', id, !pinned),
      })
    }
    entries.push(
      { separator: 'before-delete' },
      {
        id: 'delete',
        label: type === 'project' ? t('nav.deleteProject') : t('nav.deleteChat'),
        icon: <IconTrash size={14} />,
        danger: true,
        onSelect: () => setConfirming({ type, id, name }),
      },
    )
    return entries
  }

  const confirmDelete = async () => {
    if (!confirming || deleting) return
    setDeleting(true)
    try {
      if (confirming.type === 'project') await onDeleteProject(confirming.id)
      else await onDeleteTask(confirming.id)
      if (confirming.type === 'project' && projectEditor?.project.id === confirming.id) {
        setProjectEditor(null)
      }
      setConfirming(null)
    } catch {
      // The app-level error toast carries the failure; keep the dialog open for retry.
    } finally {
      setDeleting(false)
    }
  }

  const closeProjectEditor = () => {
    if (!projectEditor?.saving) setProjectEditor(null)
  }

  const chooseProjectFolder = async () => {
    if (!projectEditor || projectEditor.saving) return
    const path = await window.linksense.pickDirectory()
    if (path) setProjectEditor((current) => (current ? { ...current, path } : current))
  }

  const saveProject = async (event: FormEvent) => {
    event.preventDefault()
    if (!projectEditor || projectEditor.saving) return
    const name = projectEditor.name.trim()
    const path = projectEditor.path.trim()
    if (!name || !path) return
    if (name === projectEditor.project.name && path === projectEditor.project.path) {
      setProjectEditor(null)
      return
    }
    setProjectEditor((current) => (current ? { ...current, saving: true } : current))
    try {
      await onUpdateProject(projectEditor.project.id, name, path)
      setProjectEditor(null)
    } catch {
      setProjectEditor((current) => (current ? { ...current, saving: false } : current))
    }
  }

  return (
    <aside
      className={`sidebar relative w-[var(--sidebar)] flex-none overflow-hidden bg-[color-mix(in_srgb,var(--ls-sidebar)_97%,var(--ls-text))] ${open ? '' : ' collapsed w-0'}${resizing ? ' resizing transition-none' : ''}`}
      aria-hidden={!open}
      data-ls-palette="web"
      style={{ '--sidebar': `${sidebarWidth}px` } as CSSProperties}
    >
      <div className="sidebar-inner [--nav-row:34px] [--compact-nav-row:28px] [--nav-inset:12px] w-[var(--sidebar)] h-full flex flex-col text-ui pointer-coarse:[--nav-row:44px] pointer-coarse:[--compact-nav-row:44px]" inert={!open}>
        <SidebarTitlebar open={open} onClose={onToggle} navigation={navigation} />

        <div
          className={`sidebar-scroll flex-1 min-h-0 px-[var(--nav-inset)] ${settingsOpen ? ' sidebar-settings-navigation flex flex-col overflow-hidden pt-[9px] pb-0' : ' overflow-y-auto pt-[6px] pb-[14px]'}`}
          onScroll={hideSidebarPreview}
        >
          {settingsOpen ? (
            <>
              <button
                type="button"
                className="nav-item sidebar-back-to-app w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] flex-none min-h-[var(--nav-row)] mb-0.5"
                onClick={() => {
                  hideSidebarPreview()
                  onBackToApp()
                }}
              >
                <ArrowLeftIcon size={16} aria-hidden="true" />
                <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{t('nav.backToApp')}</span>
              </button>
              {settingsNavigation}
            </>
          ) : (
            <>
              <div className="new-task-actions">
                <button
                  type="button"
                  className={`nav-item new-task-button w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] font-medium ${draft && draftProjectId === null ? ' selected' : ''}`}
                  onClick={onNewChat}
                >
                  <span className="nav-glyph nav-plus inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
                  <span className="nav-label">{t('nav.newChat')}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn task-search-trigger"
                  aria-keyshortcuts="Meta+K Control+K"
                  aria-haspopup="dialog"
                  aria-label={t('start.search')}
                  onClick={onOpenSearch}
                >
                  <span className="nav-glyph nav-search inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`icon-btn attention-trigger${attentionCount > 0 ? ' has-attention' : ''}`}
                  aria-haspopup="dialog"
                  aria-label={attentionCount > 0
                    ? t('attentionCenter.openWithCount', { count: attentionCount })
                    : t('attentionCenter.open')}
                  onClick={() => { hideSidebarPreview(); onOpenAttention() }}
                >
                  <Bell size={16} aria-hidden="true" />
                  {attentionCount > 0 && (
                    <span className="attention-badge" aria-hidden="true">
                      {attentionCount > 99 ? '99+' : attentionCount}
                    </span>
                  )}
                </button>
              </div>

              {navItems.length > 0 && (
                <p className="workspace-heading mx-0 mt-[13px] mb-1 px-[7px] py-0 text-muted text-[11.5px] font-semibold leading-[1.4]">{t('nav.workspace')}</p>
              )}
              {navItems.length > 0 && (
                <nav className="workspace-navigation grid grid-cols-[minmax(0,1fr)] gap-px" aria-label="LinkSense">
                  {navItems.map(({ label, action, active, icon }) => (
                    <button
                      key={label}
                      type="button"
                      className="nav-item w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px]"
                      aria-current={active ? 'page' : undefined}
                      aria-label={label}
                      tabIndex={open ? 0 : -1}
                      onClick={() => { hideSidebarPreview(); action() }}
                    >
                      {icon}
                      <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{label}</span>
                    </button>
                  ))}
                </nav>
              )}
          <SidebarSection label={t('nav.projects')} expanded={projectsExpanded}
            onToggle={() => toggleSection('projects')} actions={
            <div className="section-actions flex items-center gap-px">
              <Menu
                plain
                side="bottom"
                align="end"
                className="sidebar-sort"
                triggerClassName="icon-btn small"
                trigger={<IconSort size={14} />}
                ariaLabel={t('nav.sort')}
                entries={[
                  {
                    id: 'recent',
                    label: t('nav.recentActivity'),
                    checked: sort === 'recent',
                    onSelect: () => chooseSort('recent'),
                  },
                  {
                    id: 'name',
                    label: t('nav.nameAZ'),
                    checked: sort === 'name',
                    onSelect: () => chooseSort('name'),
                  },
                ]}
              />
              <button
                type="button"
                className="icon-btn small"
                onClick={onAddProject}
                aria-label={t('nav.addProject')}
              >
                <IconPlus size={14} />
              </button>
            </div>
          }>
          {projectsExpanded && orderedProjects.map((project) => {
            const collapsed = collapsedProjects.has(project.id)
            const shownTasks = collapsed
              ? !selectedInRecents && selectedTaskId
                ? orderedTasks(project.id).filter(task => task.id === selectedTaskId)
                : []
              : orderedTasks(project.id)
            return (
            <div
              key={project.id}
              className={`project mb-1 ${collapsed && !shownTasks.length ? ' is-collapsed' : ''}`}
            >
              <div
                className="nav-row relative flex items-center project-nav-row"
                onContextMenu={(event) =>
                  openItemContextMenu(event, 'project', project.id, project.name)
                }
              >
                <button
                  type="button"
                  className={`nav-item pr-[68px] w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] ${draft && draftProjectId === project.id ? ' selected' : ''}`}
                  id={`sidebar-project-${project.id}`}
                  aria-expanded={!collapsed}
                  aria-controls={`project-tasks-${project.id}${
                    sidebarPreview?.kind === 'project' && sidebarPreview.project.id === project.id
                      ? ' sidebar-project-preview'
                      : ''
                  }`}
                  onClick={() => toggleProject(project.id)}
                  onMouseEnter={(event) => {
                    const tasks = orderedTasks(project.id)
                    showSidebarPreview(
                      event.currentTarget,
                      {
                        kind: 'project',
                        project,
                        taskCount: tasks.length,
                        activeCount: tasks.filter((task) => workingTaskIds.has(task.id)).length,
                      },
                      360,
                      142,
                    )
                  }}
                  onMouseLeave={() => schedulePreviewHide(120)}
                  onFocus={(event) => {
                    const tasks = orderedTasks(project.id)
                    showSidebarPreview(
                      event.currentTarget,
                      {
                        kind: 'project',
                        project,
                        taskCount: tasks.length,
                        activeCount: tasks.filter((task) => workingTaskIds.has(task.id)).length,
                      },
                      0,
                      142,
                    )
                  }}
                  onBlur={() => schedulePreviewHide(120)}
                  onKeyDown={(event) =>
                    openKeyboardItemMenu(event, 'project', project.id, project.name)
                  }
                >
                  <IconFolder size={16} />
                  <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{project.name}</span>
                </button>
                <button
                  type="button"
                  className="nav-more project-new-chat w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] [&.pill-open]:text-ink [&.pill-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] absolute z-[3] top-1/2 right-9 -translate-y-1/2"
                  aria-label={t('nav.newProjectChat', { name: project.name })}
                  onMouseEnter={hideSidebarPreview}
                  onFocus={hideSidebarPreview}
                  onClick={() => {
                    hideSidebarPreview()
                    closeItemContextMenu()
                    onNewProjectChat(project.id)
                  }}
                >
                  <IconPlus size={14} aria-hidden="true" />
                </button>
                <Menu
                    plain
                    side="bottom"
                    align="end"
                    className="nav-actions"
                    triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] [&.pill-open]:text-ink [&.pill-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                    trigger={<IconMore size={14} />}
                    ariaLabel={t('nav.projectItemActions', {
                      name: project.name,
                    })}
                    entries={itemEntries('project', project.id, project.name)}
                    compact
                    onOpenChange={(isOpen) => {
                      if (!isOpen) return
                      hideSidebarPreview()
                      closeItemContextMenu()
                    }}
                  />
              </div>

              <div
                id={`project-tasks-${project.id}`}
                className="project-tasks-shell"
                aria-hidden={collapsed && !shownTasks.length}
              >
                <div className="project-tasks-inner">
                  {shownTasks.map((task) => {
                    const selected = !selectedInRecents && task.id === selectedTaskId
                    const rename = !selectedInRecents && renamingChat?.location === 'local' && renamingChat.id === task.id
                      ? renamingChat
                      : null
                    const indicator = taskIndicator(localAttention(
                      task.id,
                      { working: workingTaskIds, waiting: waitingTaskIds, unread: unreadTaskIds },
                      selected,
                    ))
                    return (
                    <div
                      key={task.id}
                      className="nav-row relative flex items-center nav-task-row group/nav"
                      onContextMenu={(event) =>
                        openItemContextMenu(event, 'task', task.id, task.title)
                      }
                    >
                      {rename ? (
                        <div
                          className={`nav-item nav-task is-editing w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] pl-[30px] ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
                          aria-current={selected ? 'page' : undefined}
                        >
                          <span className="task-location-icon" aria-hidden="true"><LocationIcon location="local" /></span>
                          <input
                            ref={renameInput}
                            className="nav-title-input flex-1 min-w-0 w-full h-auto p-0 border-0 rounded-none outline-0 appearance-none bg-transparent shadow-none text-inherit caret-[var(--text)] [font:inherit] select-text truncate"
                            {...renameInputHandlers}
                          />
                          {rename.failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className={`nav-item nav-task w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] pl-[30px] ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
                          aria-current={selected ? 'page' : undefined}
                          aria-keyshortcuts="F2"
                          onClick={event => {
                            if (event.detail > 1) return
                            hideSidebarPreview()
                            onSelectTask(task.id)
                          }}
                          onKeyDown={(event) =>
                            handleChatActionKey(event, 'local', task.id, task.title)
                          }
                        >
                          <span className="task-location-icon" aria-hidden="true"><LocationIcon location="local" /></span>
                          {task.pinned && <Pin size={12} className="task-pin" role="img" aria-label={t('nav.pinnedChat')} />}
                          <span className={`nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate ${selected ? ' is-renameable' : ''}`}
                            onClick={event => startChatRenameFromLabel(
                              event, selected, 'local', task.id, task.title,
                            )}>
                            {task.title}
                          </span>
                        </button>
                      )}
                      {indicator === 'needs-input' ? (
                        <span role="status" className="nav-attention" aria-label={t('start.needsInput')}>{t('start.needsInput')}</span>
                      ) : indicator === 'working' ? (
                        <span
                          className="nav-working absolute top-1/2 right-[14px] w-4 h-4 inline-flex items-center justify-center text-brand -translate-y-1/2 pointer-events-none transition-opacity duration-[120ms] ease-[ease]"
                          role="status"
                          aria-label={t('nav.working', { title: task.title })}
                        >
                          <span className="nav-working-spinner" aria-hidden="true" />
                        </span>
                      ) : indicator === 'unread' ? (
                        <span className="nav-unread" role="status" aria-label={t('start.unread')} />
                      ) : null}
                      <Menu
                          plain
                          side="bottom"
                          align="end"
                          className="nav-actions"
                          triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] [&.pill-open]:text-ink [&.pill-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                          trigger={<IconMore size={14} />}
                          ariaLabel={t('nav.chatItemActions', {
                            title: task.title,
                          })}
                          entries={itemEntries('task', task.id, task.title)}
                          compact
                          onOpenChange={(isOpen) => {
                            if (!isOpen) return
                            hideSidebarPreview()
                            closeItemContextMenu()
                          }}
                        />
                    </div>
                    )
                  })}
                </div>
              </div>
            </div>
            )
          })}
          </SidebarSection>

              {(recents.length > 0 || cloudHistory.failed || cloudHistory.hasMore) && (
                <SidebarSection label={t('nav.recents')} className="recent-tasks"
                  expanded={recentsExpanded} onToggle={() => toggleSection('recents')}
                  actions={<Menu plain compact side="bottom" align="end" className="recent-filter"
                    triggerClassName={`nav-more${taskFilter !== 'all' || agentFilter ? ' recent-filter-active' : ''}`}
                    trigger={<ListFilter size={14} aria-hidden="true" />}
                    ariaLabel={t('runningMessages.filter')}
                    entries={filterEntries}
                  />}>
                  {recentsExpanded && visibleRecents.map(row => {
                    const { task, location } = row
                    const local = row.location === 'local' ? row.task : null
                    const cloud = row.location === 'cloud' ? row.task : null
                    const selected = task.id === (local ? selectedTaskId : selectedCloudId)
                    const attention = local
                      ? localAttention(local.id, { working: workingTaskIds, waiting: waitingTaskIds, unread: unreadTaskIds }, selected)
                      : cloudAttention(cloud, selected)
                    const indicator = taskIndicator(attention)
                    const project = local?.project_id ? projects.find(item => item.id === local.project_id) ?? null : null
                    const pinned = local ? local.pinned : cloud?.pinned_at != null
                    const label = t(`mode.${location}`)
                    const title = [task.title, label, project?.name].filter(Boolean).join(' · ')
                    const rename = renamingChat?.location === location && renamingChat.id === task.id
                      ? renamingChat
                      : null
                    return (
                      <div
                        key={row.key}
                        className="nav-row relative flex items-center nav-task-row recent-task group/nav"
                        onContextMenu={local ? event => openItemContextMenu(event, 'task', task.id, task.title) : undefined}
                      >
                        {rename ? (
                          <div
                            className={`nav-item is-editing w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
                            data-location={location}
                            aria-current={selected ? 'page' : undefined}
                          >
                            <span className="task-location-icon" aria-hidden="true"><LocationIcon location={location} /></span>
                            <input
                              ref={renameInput}
                              className="nav-title-input flex-1 min-w-0 w-full h-auto p-0 border-0 rounded-none outline-0 appearance-none bg-transparent shadow-none text-inherit caret-[var(--text)] [font:inherit] select-text truncate"
                              {...renameInputHandlers}
                            />
                            {rename.failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
                          </div>
                        ) : (
                          <button
                            type="button"
                            className={`nav-item w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
                            data-location={location}
                            aria-current={selected ? 'page' : undefined}
                            aria-label={title}
                            aria-keyshortcuts="F2"
                            onClick={event => {
                              if (event.detail > 1) return
                              goTo(row)
                            }}
                            onKeyDown={event => handleChatActionKey(event, location, task.id, task.title)}
                          >
                            <span className="task-location-icon" aria-hidden="true"><LocationIcon location={location} /></span>
                            {pinned && <Pin size={12} className="task-pin" role="img" aria-label={t('nav.pinnedChat')} />}
                            <span className={`nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate ${selected ? ' is-renameable' : ''}`}
                              onClick={event => startChatRenameFromLabel(
                                event, selected, location, task.id, task.title,
                              )}>
                              {task.title}
                            </span>
                          </button>
                        )}
                        {indicator === 'needs-input' ? (
                          <span role="status" className="nav-attention" aria-label={t('start.needsInput')}>{t('start.needsInput')}</span>
                        ) : indicator === 'working' || indicator === 'scheduled' ? (
                          <span className="nav-working absolute top-1/2 right-[14px] w-4 h-4 inline-flex items-center justify-center text-brand -translate-y-1/2 pointer-events-none transition-opacity duration-[120ms] ease-[ease]" role="status"
                            aria-label={t(indicator === 'working' ? 'nav.working' : 'runningMessages.scheduled', { title: task.title })}>
                            {indicator === 'scheduled'
                              ? <Clock3 size={14} aria-hidden="true" />
                              : <span className="nav-working-spinner" aria-hidden="true" />}
                          </span>
                        ) : indicator === 'unread' ? (
                          <span className="nav-unread" role="status" aria-label={t('start.unread')} />
                        ) : null}
                        {local && (
                          <Menu
                            plain compact side="bottom" align="end"
                            className="nav-actions"
                            triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] [&.pill-open]:text-ink [&.pill-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                            trigger={<IconMore size={14} />}
                            ariaLabel={t('nav.chatItemActions', { title: task.title })}
                            entries={itemEntries('task', task.id, task.title)}
                            onOpenChange={isOpen => {
                              if (isOpen) {
                                hideSidebarPreview()
                                closeItemContextMenu()
                              }
                            }}
                          />
                        )}
                        {cloud && (
                          <Menu
                            plain compact side="bottom" align="end"
                            className="nav-actions"
                            triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] [&.pill-open]:text-ink [&.pill-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                            trigger={<IconMore size={14} />}
                            ariaLabel={t('nav.chatItemActions', { title: task.title })}
                            entries={[{
                              id: cloud.pinned_at ? 'unpin' : 'pin',
                              label: t(cloud.pinned_at ? 'nav.unpinChat' : 'nav.pinChat'),
                              icon: cloud.pinned_at ? <PinOff size={14} /> : <Pin size={14} />,
                              onSelect: () => void onSetPinned('cloud', cloud.id, !cloud.pinned_at),
                            }]}
                            onOpenChange={isOpen => {
                              if (isOpen) {
                                hideSidebarPreview()
                                closeItemContextMenu()
                              }
                            }}
                          />
                        )}
                      </div>
                    )
                  })}
                  {recentsExpanded && (cloudHistory.failed ? (
                    <div className="cloud-list-error grid gap-[7px] m-2 p-[9px] border border-[color-mix(in_srgb,var(--danger)_34%,var(--border))] rounded-[9px] text-danger text-[11.5px] [overflow-wrap:anywhere] [&_button]:justify-self-start [&_button]:text-ink [&_button]:underline" role="alert">
                      {t('start.loadFailed')}
                      <button type="button" onClick={() => void cloudHistory.refresh()}>{t('cloud.list.retry')}</button>
                    </div>
                  ) : (filteredRecents.length > recentLimit || cloudHistory.hasMore) ? (
                    <button
                      type="button"
                      className="block mx-auto mt-0.5 mb-2 px-2.5 py-1 rounded-md border-0 bg-transparent text-xs leading-[1.4] text-subtle hover:enabled:bg-hover hover:enabled:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-muted focus-visible:text-ink disabled:cursor-default disabled:opacity-60"
                      disabled={cloudHistory.loading}
                      onClick={() => {
                        setRecentLimit(limit => limit + 20)
                        if (cloudHistory.hasMore) void cloudHistory.refresh(true)
                      }}
                    >
                      {t(cloudHistory.loading ? 'cloud.list.loadingMore' : 'cloud.list.loadMore')}
                    </button>
                  ) : (taskFilter !== 'all' || agentFilter) && visibleRecents.length === 0 ? (
                    <p className="recent-empty mx-[10px] mt-1 mb-2 text-muted text-xs">{t('runningMessages.emptyFiltered')}</p>
                  ) : null)}
                </SidebarSection>
              )}

            </>
          )}
        </div>

        {!settingsOpen && (
          <footer className="desktop-sidebar-footer flex-none grid gap-[3px] mx-[var(--nav-inset)] pt-[9px] pb-[11px] border-t border-edge">
            <button
              type="button"
              className="nav-item sidebar-settings-trigger w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px]"
              onClick={() => {
                hideSidebarPreview()
                onOpenSettings()
              }}
              aria-label={t('nav.openSettings')}
              tabIndex={open ? 0 : -1}
            >
              <IconSettings size={16} />
              <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{t('nav.settings')}</span>
            </button>
            <KeyboardShortcuts onCycle={cycleTask} />
          </footer>
        )}

        {itemContextMenu && (
          <ContextMenu
            entries={itemEntries(
              itemContextMenu.type,
              itemContextMenu.id,
              itemContextMenu.name,
            )}
            x={itemContextMenu.x}
            y={itemContextMenu.y}
            compact
            autoFocus={itemContextMenu.keyboard}
            className="nav-context-menu"
            onClose={closeItemContextMenu}
          />
        )}

        {sidebarPreview?.kind === 'project' &&
          createPortal(
            <div
              id="sidebar-project-preview"
              className="nav-project-preview fixed z-[90] w-[320px] p-1.5 rounded-2xl text-ink bg-[color-mix(in_srgb,var(--bg-elevated)_98%,transparent)] shadow-[0_14px_36px_rgba(0,0,0,0.32),0_0_0_1px_var(--border)] [animation:nav-project-preview-in_0.12s_cubic-bezier(0.2,0.8,0.2,1)]"
              role="group"
              aria-label={`Project details for ${sidebarPreview.project.name}`}
              style={{ left: sidebarPreview.left, top: sidebarPreview.top }}
              onMouseEnter={clearPreviewHideTimer}
              onMouseLeave={hideSidebarPreview}
            >
              <div className="nav-project-preview-heading min-w-0 flex items-center gap-[9px] p-[3px_4px] [&_svg]:flex-none [&_svg]:text-subtle [&_strong]:min-w-0 [&_strong]:truncate [&_strong]:text-section-title [&_strong]:font-[550]">
                <IconFolder size={18} />
                <strong>{sidebarPreview.project.name}</strong>
              </div>
              <div className="nav-project-preview-stat min-w-0 flex items-center gap-[9px] p-[3px_4px] text-muted text-ui [&_svg]:flex-none [&_svg]:text-subtle [&_span]:min-w-0 [&_span]:truncate">
                <IconChat size={16} />
                <span>
                  {sidebarPreview.taskCount} {sidebarPreview.taskCount === 1 ? 'task' : 'tasks'} ·{' '}
                  {sidebarPreview.activeCount} active
                </span>
              </div>
              <div className="nav-project-preview-separator h-px my-1 bg-edge" />
              <div className="nav-project-preview-path min-w-0 flex items-center gap-[9px] p-[3px_4px] text-muted text-ui [&_svg]:flex-none [&_svg]:text-subtle [&_span]:min-w-0 [&_span]:truncate">
                <IconFolder size={16} />
                <span>{compactPath(sidebarPreview.project.path)}</span>
              </div>
              <div className="nav-project-preview-separator h-px my-1 bg-edge" />
              <button
                type="button"
                className="nav-project-preview-edit min-w-0 w-full flex items-center gap-[9px] p-[3px_4px] rounded-lg text-ink text-ui text-left hover:bg-hover hover:outline-none focus-visible:outline-none focus-visible:bg-hover [&_svg]:flex-none [&_svg]:text-subtle [&_span]:min-w-0 [&_span]:truncate"
                onClick={() => openProjectEditor(sidebarPreview.project)}
              >
                <IconSettings size={17} />
                <span>{t('nav.editProject')}</span>
              </button>
            </div>,
            document.body,
          )}

        {projectEditor &&
          createPortal(
            <div
              className="editor-backdrop fixed z-[120] inset-0 flex items-center justify-center p-[10px] bg-[rgba(0,0,0,0.46)] backdrop-blur-[2px] [animation:confirm-fade-in_0.12s_ease-out]"
              role="presentation"
              onMouseDown={closeProjectEditor}
            >
              <form
                className="editor-modal project-editor max-h-[calc(100vh-24px)] overflow-y-auto border border-edge rounded-[var(--r-md)] bg-elevated shadow-[0_24px_72px_rgba(0,0,0,0.44)] [animation:confirm-dialog-in_0.16s_cubic-bezier(0.2,0.8,0.2,1)] w-[min(520px,calc(100vw-20px))] p-4"
                role="dialog"
                aria-modal="true"
                aria-labelledby="project-editor-title"
                onSubmit={(event) => void saveProject(event)}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <header className="editor-header flex items-center justify-between min-h-[34px]">
                  <h2 className="m-0 text-[15px] leading-[22px] font-semibold" id="project-editor-title">{t('nav.editProject')}</h2>
                  <button
                    type="button"
                    className="editor-close grid w-[30px] h-[30px] -mr-1 rounded-lg text-muted place-items-center hover:not-disabled:bg-hover hover:not-disabled:text-ink"
                    aria-label={t('nav.closeProjectEditor')}
                    disabled={projectEditor.saving}
                    onClick={closeProjectEditor}
                  >
                    <IconClose size={17} />
                  </button>
                </header>

                <label className="project-editor-name flex h-[34px] mt-[10px] overflow-hidden border border-edge rounded-lg bg-[color-mix(in_srgb,var(--bg)_36%,var(--bg-elevated))] focus-within:border-[var(--text-secondary)]">
                  <span className="project-editor-name-icon grid flex-[0_0_34px] border-r border-edge text-muted place-items-center">
                    <IconFolder size={17} />
                  </span>
                  <input
                    className="min-w-0 flex-1 px-[10px] py-0 border-0 outline-0 bg-transparent text-ink [font:inherit] text-ui select-text disabled:opacity-60"
                    autoFocus
                    value={projectEditor.name}
                    aria-label={t('nav.projectName')}
                    disabled={projectEditor.saving}
                    onChange={(event) =>
                      setProjectEditor((current) =>
                        current ? { ...current, name: event.target.value } : current,
                      )
                    }
                  />
                </label>

                <div className="project-editor-section-title mt-3 mb-1.5 text-ui font-semibold">
                  {t('nav.sourceFolder')}
                </div>
                <div className="project-editor-sources overflow-hidden border border-edge rounded-[12px]">
                  {projectEditor.path && (
                    <div className="project-editor-source flex w-full min-w-0 min-h-[38px] items-center gap-2 px-[10px] py-1 text-left text-ink [&>svg]:flex-none [&>svg]:text-muted [&>span]:min-w-0 [&>span]:flex-1 [&>span]:truncate">
                      <IconFolder size={17} />
                      <span>{folderName(projectEditor.path)}</span>
                      <button
                        type="button"
                        className="project-editor-remove-folder grid flex-none w-7 h-7 -mr-[7px] rounded-[7px] text-subtle place-items-center hover:not-disabled:bg-hover hover:not-disabled:text-ink"
                        aria-label={t('nav.removeSourceFolder')}
                        disabled={projectEditor.saving}
                        onClick={() =>
                          setProjectEditor((current) =>
                            current ? { ...current, path: '' } : current,
                          )
                        }
                      >
                        <IconClose size={14} />
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    className="project-editor-add-folder flex w-full min-w-0 min-h-[38px] items-center gap-2 px-[10px] py-1 text-left border-t border-edge hover:not-disabled:bg-hover"
                    disabled={projectEditor.saving}
                    onClick={() => void chooseProjectFolder()}
                  >
                    <span className="project-editor-add-icon grid flex-none w-[18px] h-[18px] text-muted place-items-center" aria-hidden="true">
                      <IconFolderPlus size={17} />
                    </span>
                    <span>{t('nav.addFolder')}</span>
                  </button>
                </div>

                <footer className="editor-footer project-editor-footer flex items-center justify-between gap-[10px] mt-[14px]">
                  <button
                    type="button"
                    className="project-editor-remove min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium bg-[color-mix(in_srgb,var(--danger)_13%,transparent)] text-danger hover:not-disabled:bg-[color-mix(in_srgb,var(--danger)_19%,transparent)]"
                    disabled={projectEditor.saving}
                    onClick={() =>
                      setConfirming({
                        type: 'project',
                        id: projectEditor.project.id,
                        name: projectEditor.name.trim() || projectEditor.project.name,
                      })
                    }
                  >
                    Remove local project
                  </button>
                  <div className="editor-actions flex items-center gap-2">
                    <button
                      type="button"
                      className="editor-cancel min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink"
                      disabled={projectEditor.saving}
                      onClick={closeProjectEditor}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="editor-save min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium min-w-[67px] bg-accent text-accent-fg hover:not-disabled:opacity-[0.9]"
                      disabled={
                        projectEditor.saving ||
                        !projectEditor.name.trim() ||
                        !projectEditor.path.trim()
                      }
                    >
                      {projectEditor.saving ? t('nav.saving') : t('nav.save')}
                    </button>
                  </div>
                </footer>
              </form>
            </div>,
            document.body,
          )}

        {confirming && (
          <div className="confirm-backdrop" role="presentation" onMouseDown={() => setConfirming(null)}>
            <div
              className="confirm-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-title"
              aria-describedby="delete-description"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <h2 id="delete-title">
                {confirming.type === 'project'
                  ? t('nav.deleteProjectQuestion')
                  : t('nav.deleteChatQuestion')}
              </h2>
              <p id="delete-description">
                {confirming.type === 'project'
                  ? `“${confirming.name}” and all of its chats will be removed from LinkSense. Files on disk stay unchanged.`
                  : `“${confirming.name}” and its conversation history will be removed.`}
              </p>
              <div className="confirm-actions">
                <button
                  autoFocus
                  type="button"
                  className="btn"
                  onClick={() => setConfirming(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={deleting}
                  onClick={() => void confirmDelete()}
                >
                  {deleting
                    ? t('nav.deleting')
                    : confirming.type === 'project'
                      ? t('nav.deleteProject')
                      : t('nav.deleteChat')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      <div
        className="sidebar-resize-handle"
        role="separator"
        aria-label={t('nav.resizeSidebar')}
        aria-orientation="vertical"
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={sidebarWidth}
        aria-valuetext={`${sidebarWidth} pixels`}
        tabIndex={open ? 0 : -1}
        onPointerDown={beginSidebarResize}
        onPointerMove={moveSidebarResize}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
          finishSidebarResize()
        }}
        onPointerCancel={finishSidebarResize}
        onLostPointerCapture={finishSidebarResize}
        onKeyDown={resizeSidebarFromKeyboard}
        onDoubleClick={() => {
          persistSidebarWidth(updateSidebarWidth(SIDEBAR_DEFAULT_WIDTH))
        }}
      />
    </aside>
  )
}
