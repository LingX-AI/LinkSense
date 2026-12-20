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
  Clock3, ListFilter, ListChecks,
  MessageSquare as IconChat, Monitor as IconDesktop, Pencil as IconEdit, Plus as IconPlus,
  Settings2 as IconSettings, Trash2 as IconTrash, X as IconClose,
} from 'lucide-react'
import type { Project, Task } from '../../shared/protocol'
import { mergeRecentTasks } from './taskStart'
import { LocationIcon } from './ExecutionModeSwitch'
import type { CloudHistory } from './useCloudHistory'
import { ContextMenu, Menu, type MenuEntry } from './Menu'
import { SidebarTitlebar, type TitlebarNavigation } from './DesktopTitlebar'
import { nextRecentTask } from './workspaceShortcuts'
import { KeyboardShortcuts } from './KeyboardShortcuts'
import { TaskSearch } from './TaskSearch'

type SortMode = 'recent' | 'name'
type Confirming =
  | { type: 'project'; id: string; name: string }
  | { type: 'task'; id: string; name: string }
  | { type: 'tasks'; ids: string[] }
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
type SidebarPreviewContent =
  | { kind: 'task'; task: Task; project: Project | null }
  | { kind: 'project'; project: Project; taskCount: number; activeCount: number }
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
      <div className="section-head">
        <button type="button" className="sidebar-section-toggle" data-tooltip-ignore="true" aria-controls={contentId}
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

function relativeTime(value: string) {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return ''
  const elapsed = Math.max(0, Date.now() - timestamp)
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  if (days < 35) return `${Math.floor(days / 7)}w`
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(
    new Date(value),
  )
}

function compactPath(value: string) {
  return value
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')
}

function folderName(value: string) {
  const parts = value.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || value
}

interface Props {
  open: boolean
  onToggle: () => void
  navigation?: TitlebarNavigation
  taskSearchRequest?: number
  settingsOpen: boolean
  settingsNavigation?: ReactNode
  capabilitiesOpen: boolean
  sitesOpen: boolean
  automationsOpen: boolean
  knowledgeOpen: boolean
  onOpenCapabilities: () => void
  onOpenSites: () => void
  onOpenAutomations: () => void
  onOpenKnowledge: () => void
  onOpenSettings: () => void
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
  account: string | null
  waitingTaskIds: ReadonlySet<string>
  onSelectCloudTask: (id: string) => void
  onSelectTask: (id: string) => void
  onChooseDraftProject?: (id: string) => void
  onAddProject: () => void
  onUpdateProject: (id: string, name: string, path: string) => Promise<void>
  onDeleteProject: (id: string) => Promise<void>
  onRenameChat: (location: 'local' | 'cloud', id: string, title: string) => Promise<void>
  onDeleteTask: (id: string) => Promise<void>
}

export function Sidebar({
  open,
  onToggle,
  navigation,
  taskSearchRequest = 0,
  settingsOpen,
  settingsNavigation,
  capabilitiesOpen,
  sitesOpen,
  automationsOpen,
  knowledgeOpen,
  onOpenCapabilities,
  onOpenSites,
  onOpenAutomations,
  onOpenKnowledge,
  onOpenSettings,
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
  account,
  waitingTaskIds,
  onSelectCloudTask,
  onSelectTask,
  onChooseDraftProject,
  onAddProject,
  onUpdateProject,
  onDeleteProject,
  onRenameChat,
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
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(() => new Set())
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  const [resizing, setResizing] = useState(false)
  const [itemContextMenu, setItemContextMenu] = useState<ItemContextMenu | null>(null)
  const [sidebarPreview, setSidebarPreview] = useState<SidebarPreview | null>(null)
  const [renamingChat, setRenamingChat] = useState<ChatRenameState | null>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const renameSaving = useRef(false)
  const renameClosing = useRef(false)
  const renameKey = renamingChat ? `${renamingChat.location}:${renamingChat.id}` : null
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
    field.setSelectionRange(field.value.length, field.value.length)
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

  const projectActivity = (project: Project) => {
    const latest = (tasksByProject[project.id] ?? []).reduce(
      (value, task) =>
        task.message_count > 0 && task.updated_at > value ? task.updated_at : value,
      '',
    )
    return latest || project.created_at
  }
  const orderedProjects = [...projects].sort((a, b) =>
    sort === 'name'
      ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      : projectActivity(b).localeCompare(projectActivity(a)),
  )
  const orderedTasks = (projectId: string) =>
    [...(tasksByProject[projectId] ?? [])]
      .filter((task) => task.message_count > 0)
      .sort((a, b) =>
        sort === 'name'
          ? a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
          : b.updated_at.localeCompare(a.updated_at),
      )
  const [recentLimit, setRecentLimit] = useState(12)
  const [activeOnly, setActiveOnly] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  useEffect(() => {
    if (taskSearchRequest) setSearchOpen(true)
  }, [taskSearchRequest])
  const recents = useMemo(
    () => mergeRecentTasks(tasksByProject, cloudHistory.items, '', sort),
    [tasksByProject, cloudHistory.items, sort],
  )
  const filteredRecents = activeOnly ? recents.filter(row => row.location === 'local'
    ? workingTaskIds.has(row.task.id) || waitingTaskIds.has(row.task.id)
    : row.task.needs_attention || row.task.execution_status === 'running' || row.task.execution_status === 'pending') : recents
  const visibleRecents = filteredRecents.slice(0, recentLimit)
  const selectableTaskIds = useMemo(
    () => new Set(recents.filter(item => item.location === 'local').map(item => item.task.id)),
    [recents],
  )
  useEffect(() => {
    setSelectedTaskIds(current => {
      const next = new Set([...current].filter(id => selectableTaskIds.has(id)))
      return next.size === current.size ? current : next
    })
    if (selectableTaskIds.size === 0) setSelectionMode(false)
  }, [selectableTaskIds])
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
  const toggleSelectionMode = () => {
    hideSidebarPreview()
    setItemContextMenu(null)
    if (selectionMode) {
      setSelectionMode(false)
      setSelectedTaskIds(new Set())
    } else {
      setSelectionMode(true)
      if (!recentsExpanded) toggleSection('recents')
    }
  }
  const toggleTaskSelection = (id: string) => {
    setSelectedTaskIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const selectAllTasks = () => setSelectedTaskIds(new Set(selectableTaskIds))
  const requestDeleteSelected = () => {
    if (selectedTaskIds.size === 0) return
    hideSidebarPreview()
    setConfirming({ type: 'tasks', ids: [...selectedTaskIds] })
  }
  const selectionCheckbox = (task: Task) => selectionMode ? (
    <input
      type="checkbox"
      className="nav-selection-checkbox"
      checked={selectedTaskIds.has(task.id)}
      aria-label={t('nav.selectChat', { title: task.title })}
      onChange={() => toggleTaskSelection(task.id)}
    />
  ) : null
  const quickDeleteButton = (task: Task) => (
    <button
      type="button"
      className="nav-more nav-quick-delete"
      aria-label={t('nav.quickDeleteChat', { title: task.title })}
      title={t('nav.quickDeleteChat', { title: task.title })}
      onMouseEnter={hideSidebarPreview}
      onFocus={hideSidebarPreview}
      onClick={(event) => {
        event.stopPropagation()
        hideSidebarPreview()
        closeItemContextMenu()
        setConfirming({ type: 'task', id: task.id, name: task.title })
      }}
    >
      <IconTrash size={14} aria-hidden="true" />
    </button>
  )
  const navItems = [
    { label: t('nav.appsAndTools'), action: onOpenCapabilities, icon: <span className="nav-glyph nav-plugins" aria-hidden="true" />, active: capabilitiesOpen },
    { label: t('nav.websites'), action: onOpenSites, icon: <IconDesktop size={16} aria-hidden="true" />, active: sitesOpen },
    { label: t('nav.automations'), action: onOpenAutomations, icon: <span className="nav-glyph nav-automations" aria-hidden="true" />, active: automationsOpen },
    { label: t('nav.knowledge'), action: onOpenKnowledge, icon: <span className="nav-glyph nav-library" aria-hidden="true" />, active: knowledgeOpen },
  ]
  const showSearch = useCallback(() => {
    hideSidebarPreview()
    setSearchOpen(true)
  }, [hideSidebarPreview])
  useEffect(() => {
    if (settingsOpen) return
    const handleSearch = (event: KeyboardEvent) => {
      if (event.metaKey === event.ctrlKey || event.altKey || event.shiftKey || event.isComposing ||
          event.repeat || event.keyCode === 229 || event.defaultPrevented ||
          document.querySelector('dialog[open], [aria-modal=true], [role=menu], [data-popup-open], .inline-editor')) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        onNewChat()
        return
      }
      if (event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      showSearch()
    }
    window.addEventListener('keydown', handleSearch)
    return () => window.removeEventListener('keydown', handleSearch)
  }, [settingsOpen, showSearch, onNewChat])

  const closeItemContextMenu = useCallback(() => setItemContextMenu(null), [])

  const startChatRename = (location: 'local' | 'cloud', id: string, title: string) => {
    if (renameSaving.current) return
    hideSidebarPreview()
    closeItemContextMenu()
    renameClosing.current = false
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
      if (selectionMode) return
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
    if (selectionMode) {
      event.preventDefault()
      event.stopPropagation()
      toggleTaskSelection(id)
      return
    }
    if (!selected) return
    event.preventDefault()
    event.stopPropagation()
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && selection.focusNode &&
        event.currentTarget.contains(selection.anchorNode) && event.currentTarget.contains(selection.focusNode)) return
    startChatRename(location, id, title)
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

  const itemEntries = (type: ItemContextMenu['type'], id: string, name: string): MenuEntry[] => [
    {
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
    },
    { separator: 'before-delete' },
    {
      id: 'delete',
      label: type === 'project' ? t('nav.deleteProject') : t('nav.deleteChat'),
      icon: <IconTrash size={14} />,
      danger: true,
      onSelect: () => setConfirming({ type, id, name }),
    },
  ]

  const confirmDelete = async () => {
    if (!confirming || deleting) return
    setDeleting(true)
    try {
      if (confirming.type === 'project') await onDeleteProject(confirming.id)
      else if (confirming.type === 'task') await onDeleteTask(confirming.id)
      else {
        for (const id of confirming.ids) await onDeleteTask(id)
        setSelectedTaskIds(new Set())
        setSelectionMode(false)
      }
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
      className={`sidebar${open ? '' : ' collapsed'}${resizing ? ' resizing' : ''}`}
      aria-hidden={!open}
      data-ls-palette="web"
      style={{ '--sidebar': `${sidebarWidth}px` } as CSSProperties}
    >
      <div className="sidebar-inner" inert={!open}>
        <SidebarTitlebar open={open} onClose={onToggle} navigation={navigation} />

        <div
          className={`sidebar-scroll${settingsOpen ? ' sidebar-settings-navigation' : ''}`}
          onScroll={hideSidebarPreview}
        >
          {settingsOpen ? (
            <>
              <button
                type="button"
                className="nav-item sidebar-back-to-app"
                data-tooltip-ignore="true"
                onClick={() => {
                  hideSidebarPreview()
                  onBackToApp()
                }}
              >
                <ArrowLeftIcon size={16} aria-hidden="true" />
                <span className="nav-label">{t('nav.backToApp')}</span>
              </button>
              {settingsNavigation}
            </>
          ) : (
            <>
              <div className="new-task-actions">
                <button
                  type="button"
                  className={`nav-item new-task-button${draft && draftProjectId === null ? ' selected' : ''}`}
                  data-tooltip-ignore="true"
                  onClick={onNewChat}
                >
                  <span className="nav-glyph nav-plus" aria-hidden="true" />
                  <span className="nav-label">{t('nav.newChat')}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn task-search-trigger"
                  aria-keyshortcuts="Meta+K Control+K"
                  aria-haspopup="dialog"
                  aria-label={t('start.search')}
                  title={`${t('start.search')}  ${navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K'}`}
                  onClick={showSearch}
                >
                  <span className="nav-glyph nav-search" aria-hidden="true" />
                </button>
              </div>

              {navItems.length > 0 && (
                <nav className="workspace-navigation" aria-label="LinkSense">
                  {navItems.map(({ label, action, active, icon }) => (
                    <button
                      key={label}
                      type="button"
                      className="nav-item"
                      aria-current={active ? 'page' : undefined}
                      aria-label={label}
                      data-tooltip-ignore="true"
                      tabIndex={open ? 0 : -1}
                      onClick={() => { hideSidebarPreview(); action() }}
                    >
                      {icon}
                      <span className="nav-label">{label}</span>
                    </button>
                  ))}
                </nav>
              )}
              {(recents.length > 0 || cloudHistory.failed || cloudHistory.hasMore) && (
                <SidebarSection label={t('nav.recents')} className="recent-tasks"
                  expanded={recentsExpanded} onToggle={() => toggleSection('recents')}
                  actions={<div className="section-actions">
                    {selectableTaskIds.size > 0 && <button
                      type="button"
                      className={`icon-btn small${selectionMode ? ' recent-filter-active' : ''}`}
                      aria-label={t(selectionMode ? 'nav.exitSelection' : 'nav.selectChats')}
                      title={t(selectionMode ? 'nav.exitSelection' : 'nav.selectChats')}
                      aria-pressed={selectionMode}
                      onClick={toggleSelectionMode}
                    >
                      {selectionMode ? <IconClose size={14} aria-hidden="true" /> : <ListChecks size={14} aria-hidden="true" />}
                    </button>}
                    <Menu plain compact side="bottom" align="end" className="recent-filter"
                      triggerClassName={`nav-more${activeOnly ? ' recent-filter-active' : ''}`}
                      trigger={<ListFilter size={14} aria-hidden="true" />}
                      title={t('runningMessages.filter')}
                      ariaLabel={t('runningMessages.filter')}
                      entries={[
                        { id: 'all', label: t('runningMessages.all'), checked: !activeOnly, onSelect: () => setActiveOnly(false) },
                        { id: 'active', label: t('runningMessages.active'), checked: activeOnly, onSelect: () => {
                          if (!recentsExpanded) toggleSection('recents')
                          setActiveOnly(true)
                        } },
                      ]}
                    />
                  </div>}>
                  {recentsExpanded && selectionMode && (
                    <div className="sidebar-selection-toolbar" role="toolbar" aria-label={t('nav.chatSelection')}>
                      <span className="sidebar-selection-count">
                        {t('nav.selectedChats', { count: selectedTaskIds.size })}
                      </span>
                      <button
                        type="button"
                        className="sidebar-selection-action"
                        disabled={selectedTaskIds.size === selectableTaskIds.size}
                        onClick={selectAllTasks}
                      >
                        {t('nav.selectAllChats')}
                      </button>
                      <button
                        type="button"
                        className="sidebar-selection-action sidebar-selection-delete"
                        disabled={selectedTaskIds.size === 0}
                        onClick={requestDeleteSelected}
                      >
                        <IconTrash size={13} aria-hidden="true" />
                        <span>{t('nav.deleteSelectedChats')}</span>
                      </button>
                    </div>
                  )}
                  {recentsExpanded && visibleRecents.map(row => {
                    const { task, location } = row
                    const local = row.location === 'local' ? row.task : null
                    const cloud = row.location === 'cloud' ? row.task : null
                    const selected = task.id === (local ? selectedTaskId : selectedCloudId)
                    const waiting = local ? waitingTaskIds.has(task.id) : cloud?.needs_attention
                    const working = local ? workingTaskIds.has(task.id) : cloud?.execution_status === 'running'
                    const scheduled = cloud?.execution_status === 'pending'
                    const project = local?.project_id ? projects.find(item => item.id === local.project_id) ?? null : null
                    const label = t(`mode.${location}`)
                    const title = [task.title, label, project?.name].filter(Boolean).join(' · ')
                    const rename = renamingChat?.location === location && renamingChat.id === task.id
                      ? renamingChat
                      : null
                    return (
                      <div
                        key={row.key}
                        className={`nav-row nav-task-row recent-task${selectionMode && local ? ' selection-mode' : ''}`}
                        onContextMenu={local ? event => openItemContextMenu(event, 'task', task.id, task.title) : undefined}
                      >
                        {local && selectionCheckbox(local)}
                        {rename ? (
                          <div
                            className={`nav-item is-editing${selected ? ' selected' : ''}${selectionMode && local ? ' with-selection-toggle' : ''}`}
                            data-location={location}
                            aria-current={selected ? 'page' : undefined}
                          >
                            <span className="task-location-icon" aria-hidden="true"><LocationIcon location={location} /></span>
                            <input
                              ref={renameInput}
                              className="nav-title-input"
                              {...renameInputHandlers}
                            />
                            {rename.failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
                          </div>
                        ) : (
                          <button
                            type="button"
                            className={`nav-item${selected ? ' selected' : ''}${selectionMode && local ? ' with-selection-toggle' : ''}`}
                            data-location={location}
                            data-tooltip-ignore="true"
                            aria-current={selected ? 'page' : undefined}
                            aria-label={title}
                            aria-keyshortcuts="F2"
                            onClick={event => {
                              if (event.detail > 1) return
                              if (selectionMode && local) {
                                toggleTaskSelection(task.id)
                                return
                              }
                              goTo(row)
                            }}
                            onMouseEnter={local ? event => showSidebarPreview(
                              event.currentTarget, { kind: 'task', task: local, project }, 360, 76,
                            ) : undefined}
                            onMouseLeave={hideSidebarPreview}
                            onBlur={hideSidebarPreview}
                            onKeyDown={event => handleChatActionKey(event, location, task.id, task.title)}
                            aria-describedby={local && sidebarPreview?.kind === 'task' && sidebarPreview.task.id === task.id
                              ? 'sidebar-task-preview' : undefined}
                          >
                            <span className="task-location-icon" aria-hidden="true"><LocationIcon location={location} /></span>
                            <span className={`nav-label${selected ? ' is-renameable' : ''}`}
                              data-tooltip={selected ? t('nav.rename') : undefined}
                              onClick={event => startChatRenameFromLabel(
                                event, selected, location, task.id, task.title,
                              )}>
                              {task.title}
                            </span>
                          </button>
                        )}
                        {waiting ? (
                          <span role="status" className="nav-attention" aria-label={t('start.needsInput')}>{t('start.needsInput')}</span>
                        ) : working || scheduled ? (
                          <span className="nav-working" role="status"
                            aria-label={t(working ? 'nav.working' : 'runningMessages.scheduled', { title: task.title })}>
                            {scheduled ? <Clock3 size={14} aria-hidden="true" /> : <span className="nav-working-spinner" aria-hidden="true" />}
                          </span>
                        ) : (local ? unreadTaskIds.has(task.id) : cloud?.has_unread_completion) && !selected ? (
                          <span className="nav-unread" role="status" aria-label={t('start.unread')} />
                        ) : null}
                        {local && (
                          <>
                            {quickDeleteButton(local)}
                          <Menu
                            plain compact side="bottom" align="end"
                            className="nav-actions"
                            triggerClassName="nav-more"
                            trigger={<IconMore size={14} />}
                            ariaLabel={t('nav.chatItemActions', { title: task.title })}
                            title={t('nav.chatActions')}
                            entries={itemEntries('task', task.id, task.title)}
                            onOpenChange={isOpen => {
                              if (isOpen) {
                                hideSidebarPreview()
                                closeItemContextMenu()
                              }
                            }}
                          />
                          </>
                        )}
                      </div>
                    )
                  })}
                  {recentsExpanded && (cloudHistory.failed ? (
                    <div className="cloud-list-error" role="alert">
                      {t('start.loadFailed')}
                      <button type="button" onClick={() => void cloudHistory.refresh()}>{t('cloud.list.retry')}</button>
                    </div>
                  ) : (filteredRecents.length > recentLimit || cloudHistory.hasMore) ? (
                    <button
                      type="button"
                      className="cloud-load-more"
                      disabled={cloudHistory.loading}
                      onClick={() => {
                        setRecentLimit(limit => limit + 20)
                        if (cloudHistory.hasMore) void cloudHistory.refresh(true)
                      }}
                    >
                      {t(cloudHistory.loading ? 'cloud.list.loadingMore' : 'cloud.list.loadMore')}
                    </button>
                  ) : activeOnly && visibleRecents.length === 0 ? (
                    <p className="recent-empty">{t('runningMessages.emptyActive')}</p>
                  ) : null)}
                </SidebarSection>
              )}

          <SidebarSection label={t('nav.projects')} expanded={projectsExpanded}
            onToggle={() => toggleSection('projects')} actions={
            <div className="section-actions">
              <Menu
                plain
                side="bottom"
                align="end"
                className="sidebar-sort"
                triggerClassName="icon-btn small"
                trigger={<IconSort size={14} />}
                ariaLabel={t('nav.sort')}
                title={
                  sort === 'recent' ? t('nav.sortedRecent') : t('nav.sortedName')
                }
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
                title={projects.length ? t('nav.addProject') : t('nav.projectsHint')}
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
              className={`project${collapsed && !shownTasks.length ? ' is-collapsed' : ''}`}
            >
              <div
                className="nav-row project-nav-row"
                onContextMenu={(event) =>
                  openItemContextMenu(event, 'project', project.id, project.name)
                }
              >
                <button
                  type="button"
                  className={`nav-item${draft && draftProjectId === project.id ? ' selected' : ''}`}
                  id={`sidebar-project-${project.id}`}
                  data-tooltip-ignore="true"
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
                  <span className="nav-label">{project.name}</span>
                </button>
                <button
                  type="button"
                  className="nav-more project-new-chat"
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
                    triggerClassName="nav-more"
                    trigger={<IconMore size={14} />}
                    ariaLabel={t('nav.projectItemActions', {
                      name: project.name,
                    })}
                    title={t('nav.projectActions')}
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
                    const rename = renamingChat?.location === 'local' && renamingChat.id === task.id
                      ? renamingChat
                      : null
                    return (
                    <div
                      key={task.id}
                      className={`nav-row nav-task-row${selectionMode ? ' selection-mode' : ''}`}
                      onContextMenu={(event) =>
                        openItemContextMenu(event, 'task', task.id, task.title)
                      }
                    >
                      {selectionCheckbox(task)}
                      {rename ? (
                        <div
                          className={`nav-item nav-task is-editing${selected ? ' selected' : ''}${selectionMode ? ' with-selection-toggle' : ''}`}
                          aria-current={selected ? 'page' : undefined}
                        >
                          <span className="task-location-icon" aria-hidden="true"><LocationIcon location="local" /></span>
                          <input
                            ref={renameInput}
                            className="nav-title-input"
                            {...renameInputHandlers}
                          />
                          {rename.failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className={`nav-item nav-task${selected ? ' selected' : ''}${selectionMode ? ' with-selection-toggle' : ''}`}
                          data-tooltip-ignore="true"
                          aria-current={selected ? 'page' : undefined}
                          aria-keyshortcuts="F2"
                          onClick={event => {
                            if (event.detail > 1) return
                            hideSidebarPreview()
                            if (selectionMode) {
                              toggleTaskSelection(task.id)
                              return
                            }
                            onSelectTask(task.id)
                          }}
                          onMouseEnter={(event) =>
                            showSidebarPreview(
                              event.currentTarget,
                              { kind: 'task', task, project },
                              360,
                              76,
                            )
                          }
                          onMouseLeave={hideSidebarPreview}
                          onFocus={(event) =>
                            showSidebarPreview(
                              event.currentTarget,
                              { kind: 'task', task, project },
                              0,
                              76,
                            )
                          }
                          onBlur={hideSidebarPreview}
                          onKeyDown={(event) =>
                            handleChatActionKey(event, 'local', task.id, task.title)
                          }
                          aria-describedby={
                            sidebarPreview?.kind === 'task' && sidebarPreview.task.id === task.id
                              ? 'sidebar-task-preview'
                              : undefined
                          }
                        >
                          <span className="task-location-icon" aria-hidden="true"><LocationIcon location="local" /></span>
                          <span className={`nav-label${selected ? ' is-renameable' : ''}`}
                            data-tooltip={selected ? t('nav.rename') : undefined}
                            onClick={event => startChatRenameFromLabel(
                              event, selected, 'local', task.id, task.title,
                            )}>
                            {task.title}
                          </span>
                        </button>
                      )}
                      {waitingTaskIds.has(task.id) ? (
                        <span role="status" className="nav-attention" aria-label={t('start.needsInput')}>{t('start.needsInput')}</span>
                      ) : workingTaskIds.has(task.id) ? (
                        <span
                          className="nav-working"
                          role="status"
                          aria-label={t('nav.working', { title: task.title })}
                        >
                          <span className="nav-working-spinner" aria-hidden="true" />
                        </span>
                      ) : unreadTaskIds.has(task.id) && task.id !== selectedTaskId ? (
                        <span className="nav-unread" role="status" aria-label={t('start.unread')} />
                      ) : null}
                      {quickDeleteButton(task)}
                      <Menu
                          plain
                          side="bottom"
                          align="end"
                          className="nav-actions"
                          triggerClassName="nav-more"
                          trigger={<IconMore size={14} />}
                          ariaLabel={t('nav.chatItemActions', {
                            title: task.title,
                          })}
                          title={t('nav.chatActions')}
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

            </>
          )}
        </div>

        {!settingsOpen && (
          <footer className="desktop-sidebar-footer">
            <button
              type="button"
              className="nav-item sidebar-settings-trigger"
              onClick={() => {
                hideSidebarPreview()
                onOpenSettings()
              }}
              title={t('nav.settings')}
              aria-label={t('nav.openSettings')}
              tabIndex={open ? 0 : -1}
            >
              <IconSettings size={16} />
              <span className="nav-label">{t('nav.settings')}</span>
            </button>
            <KeyboardShortcuts onCycle={cycleTask} />
          </footer>
        )}

        {searchOpen && !settingsOpen && (
          <TaskSearch key={account} account={account} history={cloudHistory} tasks={tasksByProject}
            projects={orderedProjects} navigation={navItems} onTask={goTo}
            onClose={() => setSearchOpen(false)}
            onProject={id => {
              if (onChooseDraftProject) return onChooseDraftProject(id)
              if (!open) onToggle()
              if (!projectsExpanded) toggleSection('projects')
              if (collapsedProjects.has(id)) toggleProject(id)
              requestAnimationFrame(() => document.getElementById(`sidebar-project-${id}`)?.focus())
            }} />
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

        {sidebarPreview?.kind === 'task' &&
          createPortal(
            <div
              id="sidebar-task-preview"
              className="nav-task-preview"
              role="tooltip"
              style={{ left: sidebarPreview.left, top: sidebarPreview.top }}
            >
              <div className="nav-task-preview-title-row">
                <span className="nav-task-preview-title">{sidebarPreview.task.title}</span>
                <IconDesktop size={15} />
                <time dateTime={sidebarPreview.task.updated_at}>
                  {relativeTime(sidebarPreview.task.updated_at)}
                </time>
              </div>
              <div className="nav-task-preview-project">
                <IconFolder size={15} />
                <span>{sidebarPreview.project?.name ?? t('nav.noProject')}</span>
              </div>
            </div>,
            document.body,
          )}

        {sidebarPreview?.kind === 'project' &&
          createPortal(
            <div
              id="sidebar-project-preview"
              className="nav-project-preview"
              role="group"
              aria-label={`Project details for ${sidebarPreview.project.name}`}
              style={{ left: sidebarPreview.left, top: sidebarPreview.top }}
              onMouseEnter={clearPreviewHideTimer}
              onMouseLeave={hideSidebarPreview}
            >
              <div className="nav-project-preview-heading">
                <IconFolder size={18} />
                <strong>{sidebarPreview.project.name}</strong>
              </div>
              <div className="nav-project-preview-stat">
                <IconChat size={16} />
                <span>
                  {sidebarPreview.taskCount} {sidebarPreview.taskCount === 1 ? 'task' : 'tasks'} ·{' '}
                  {sidebarPreview.activeCount} active
                </span>
              </div>
              <div className="nav-project-preview-separator" />
              <div className="nav-project-preview-path" title={sidebarPreview.project.path}>
                <IconFolder size={16} />
                <span>{compactPath(sidebarPreview.project.path)}</span>
              </div>
              <div className="nav-project-preview-separator" />
              <button
                type="button"
                className="nav-project-preview-edit"
                data-tooltip-ignore="true"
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
              className="editor-backdrop"
              role="presentation"
              onMouseDown={closeProjectEditor}
            >
              <form
                className="editor-modal project-editor"
                role="dialog"
                aria-modal="true"
                aria-labelledby="project-editor-title"
                onSubmit={(event) => void saveProject(event)}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <header className="editor-header">
                  <h2 id="project-editor-title">{t('nav.editProject')}</h2>
                  <button
                    type="button"
                    className="editor-close"
                    aria-label={t('nav.closeProjectEditor')}
                    disabled={projectEditor.saving}
                    onClick={closeProjectEditor}
                  >
                    <IconClose size={17} />
                  </button>
                </header>

                <label className="project-editor-name">
                  <span className="project-editor-name-icon">
                    <IconFolder size={17} />
                  </span>
                  <input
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

                <div className="project-editor-section-title">
                  {t('nav.sourceFolder')}
                </div>
                <div className="project-editor-sources">
                  {projectEditor.path && (
                    <div className="project-editor-source" title={projectEditor.path}>
                      <IconFolder size={17} />
                      <span>{folderName(projectEditor.path)}</span>
                      <button
                        type="button"
                        className="project-editor-remove-folder"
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
                    className="project-editor-add-folder"
                    data-tooltip-ignore="true"
                    disabled={projectEditor.saving}
                    onClick={() => void chooseProjectFolder()}
                  >
                    <span className="project-editor-add-icon" aria-hidden="true">
                      <IconFolderPlus size={17} />
                    </span>
                    <span>{t('nav.addFolder')}</span>
                  </button>
                </div>

                <footer className="editor-footer project-editor-footer">
                  <button
                    type="button"
                    className="project-editor-remove"
                    data-tooltip-ignore="true"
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
                  <div className="editor-actions">
                    <button
                      type="button"
                      className="editor-cancel"
                      data-tooltip-ignore="true"
                      disabled={projectEditor.saving}
                      onClick={closeProjectEditor}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="editor-save"
                      data-tooltip-ignore="true"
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
                  : confirming.type === 'tasks'
                    ? t('nav.deleteChatsQuestion', { count: confirming.ids.length })
                    : t('nav.deleteChatQuestion')}
              </h2>
              <p id="delete-description">
                {confirming.type === 'project'
                  ? `“${confirming.name}” and all of its chats will be removed from LinkSense. Files on disk stay unchanged.`
                  : confirming.type === 'tasks'
                    ? t('nav.deleteChatsDescription', { count: confirming.ids.length })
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
                      : confirming.type === 'tasks'
                        ? t('nav.deleteSelectedChats')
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
