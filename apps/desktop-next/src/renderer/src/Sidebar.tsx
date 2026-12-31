import { conversationSchema } from '@linksense/shared'
import { Input } from '@/components/ui/input'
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
  Pencil as IconEdit, Plus as IconPlus,
  GitBranch, Pin, PinOff, Settings2 as IconSettings, Trash2 as IconTrash, X as IconClose,
  ChevronsDownUp, ChevronsUpDown,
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
import { Button, IconButton, iconButtonVariants } from '@/components/ui/button'

type SortField = 'updated' | 'created' | 'name'
type SortDirection = 'desc' | 'asc'
type SortState = { field: SortField; direction: SortDirection }
type Confirming =
  | { type: 'project'; id: string; name: string }
  | { type: 'task'; ids: string[]; names: string[] }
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

const SORT_KEY = 'linksense.sidebar.sort'
const COLLAPSED_PROJECTS_KEY = 'linksense.sidebar.collapsed-projects'
const COLLAPSED_SECTIONS_KEY = 'linksense.sidebar.collapsed-sections'
const SIDEBAR_WIDTH_KEY = 'linksense.sidebar.width'
const SIDEBAR_DEFAULT_WIDTH = 248
const SIDEBAR_MIN_WIDTH = 220
const SIDEBAR_MAX_WIDTH = 480

// Compact metrics shared by sidebar navigation items, matching the Workspace entries.
const SIDEBAR_ITEM_CLASS = 'nav-item w-full min-h-[var(--compact-nav-row)] flex items-center gap-[7px] px-[7px] py-[2px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px]'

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
      <div className="section-head flex items-center justify-between mt-[13px] mb-1 text-[11.5px] font-semibold text-muted">
        <IconButton bare type="button" className="sidebar-section-toggle flex flex-1 items-center gap-1 min-w-0 min-h-[26px] px-1.5 rounded-[var(--r-sm)] text-start hover:bg-hover hover:text-ink focus-visible:outline-offset-[-2px] [&>svg]:flex-none [&[aria-expanded='true']>svg]:rotate-90 [&>span]:truncate pointer-coarse:min-h-[var(--nav-row)]" aria-controls={contentId}
          aria-expanded={expanded} onClick={onToggle}>
          <span>{label}</span>
          <ChevronRight size={13} aria-hidden="true" />
        </IconButton>
        {actions}
      </div>
      <div id={contentId} hidden={!expanded}>{children}</div>
    </section>
  )
}

function readSort(): SortState {
  try {
    const raw = localStorage.getItem(SORT_KEY)
    if (raw === 'recent') return { field: 'updated', direction: 'desc' }
    if (raw === 'name') return { field: 'name', direction: 'asc' }
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object' && 'field' in parsed && 'direction' in parsed) {
      const { field, direction } = parsed
      if ((field === 'updated' || field === 'created' || field === 'name') &&
          (direction === 'desc' || direction === 'asc')) return { field, direction }
    }
  } catch {
    // A malformed stored sort falls back to the default order.
  }
  return { field: 'updated', direction: 'desc' }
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
  onForkTask: (id: string) => void | Promise<void>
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
  onForkTask,
}: Props) {
  const { t } = useTranslation()
  const [sort, setSort] = useState<SortState>(readSort)
  const [collapsedProjects, setCollapsedProjects] = useState(() => readCollapsedItems(COLLAPSED_PROJECTS_KEY))
  const [collapsedSections, setCollapsedSections] = useState(() => readCollapsedItems(COLLAPSED_SECTIONS_KEY))
  const pinnedExpanded = !collapsedSections.has('pinned')
  const recentsExpanded = !collapsedSections.has('recents')
  const projectsExpanded = !collapsedSections.has('projects')
  const [projectEditor, setProjectEditor] = useState<ProjectEditor | null>(null)
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth)
  const [resizing, setResizing] = useState(false)
  const [itemContextMenu, setItemContextMenu] = useState<ItemContextMenu | null>(null)
  const [selectedTaskIds, setSelectedTaskIds] = useState<ReadonlySet<string>>(() => new Set())
  const selectionAnchor = useRef<string | null>(null)
  const [renamingChat, setRenamingChat] = useState<ChatRenameState | null>(null)
  const renameInput = useRef<HTMLInputElement>(null)
  const renameSaving = useRef(false)
  const renameClosing = useRef(false)
  const renameKey = renamingChat ? `${renamingChat.location}:${renamingChat.id}` : null
  const renameCaret = useRef<number | null>(null)
  const sidebarWidthRef = useRef(sidebarWidth)
  const sidebarResizeRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
  } | null>(null)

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

  useEffect(
    () => () => {
      document.body.classList.remove('sidebar-resize-active')
    },
    [],
  )

  const chooseSort = (next: SortState) => {
    setSort(next)
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify(next))
    } catch {
      // Sorting is a local convenience; persistence is optional.
    }
  }

  const toggleProject = (projectId: string) => {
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

  const toggleSection = (section: 'pinned' | 'recents' | 'projects') => {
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
    const direction = sort.direction === 'asc' ? 1 : -1
    return [...projects].sort((a, b) => {
      if (sort.field === 'name') return direction * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      if (sort.field === 'updated' && sort.direction === 'desc') {
        const recent = Number(b.id === recentProjectId) - Number(a.id === recentProjectId)
        if (recent) return recent
      }
      const left = sort.field === 'created' ? a.created_at : projectActivity(a)
      const right = sort.field === 'created' ? b.created_at : projectActivity(b)
      return direction * left.localeCompare(right)
    })
  }, [projects, tasksByProject, sort, recentProjectId])
  const orderedTasksByProject = useMemo(() => {
    const direction = sort.direction === 'asc' ? 1 : -1
    const ordered: Record<string, Task[]> = {}
    for (const [projectId, tasks] of Object.entries(tasksByProject)) {
      ordered[projectId] = [...tasks]
        .filter((task) => task.message_count > 0 && !task.pinned)
        .sort((a, b) => {
          const compare = sort.field === 'name'
            ? a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
            : sort.field === 'created'
              ? a.created_at.localeCompare(b.created_at)
              : a.updated_at.localeCompare(b.updated_at)
          return direction * compare
        })
    }
    return ordered
  }, [tasksByProject, sort])
  const persistCollapsedProjects = (next: Set<string>) => {
    try {
      localStorage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...next]))
    } catch {
      // Collapsing remains functional when local persistence is unavailable.
    }
  }
  const collapseAllProjects = () => {
    const next = new Set(orderedProjects.map(project => project.id))
    persistCollapsedProjects(next)
    setCollapsedProjects(next)
  }
  const expandAllProjects = () => {
    const next = new Set<string>()
    persistCollapsedProjects(next)
    setCollapsedProjects(next)
  }
  const orderedTasks = (projectId: string) => orderedTasksByProject[projectId] ?? []
  const [recentLimit, setRecentLimit] = useState(12)
  const [taskFilter, setTaskFilter] = useState<'all' | 'active' | 'needs-input' | 'unread'>('all')
  const [agentFilter, setAgentFilter] = useState<AiHarnessKind | null>(null)
  const recents = useMemo(
    () => mergeRecentTasks(tasksByProject, cloudHistory.items, '', sort.field === 'name' ? 'name' : 'recent'),
    [tasksByProject, cloudHistory.items, sort.field],
  )
  const agentChoices = useMemo(() => {
    const seen = new Set<AiHarnessKind>()
    for (const row of recents) {
      const agent = row.location === 'local' ? row.task.agent : row.task.ai_harness ?? DEFAULT_AI_HARNESS
      if (agent) seen.add(agent)
    }
    return [...seen].sort((a, b) => cloudAgentName[a].localeCompare(cloudAgentName[b]))
  }, [recents])
  const isPinnedRecent = (row: typeof recents[number]) =>
    row.location === 'local' ? row.task.pinned : row.task.pinned_at != null
  const pinnedRecents = useMemo(() => recents.filter(isPinnedRecent), [recents])
  const unpinnedRecents = useMemo(() => recents.filter(row => !isPinnedRecent(row)), [recents])
  const filteredRecents = useMemo(() => unpinnedRecents.filter(row => {
    const local = row.location === 'local' ? row.task : null
    const cloud = row.location === 'cloud' ? row.task : null
    const agent = local ? local.agent : cloud?.ai_harness ?? DEFAULT_AI_HARNESS
    if (agentFilter && agent !== agentFilter) return false
    const attention = local
      ? localAttention(local.id, { working: workingTaskIds, waiting: waitingTaskIds, unread: unreadTaskIds })
      : cloudAttention(cloud)
    return matchesTaskFilter(taskFilter, attention)
  }), [unpinnedRecents, agentFilter, taskFilter, workingTaskIds, waitingTaskIds, unreadTaskIds])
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
    return `${resting} group-hover/nav:pr-9 group-focus-within/nav:pr-9 group-has-[[data-popup-open]]/nav:pr-9`
  }
  const navItems = [
    { label: t('nav.automations'), action: onOpenAutomations, icon: <span className="nav-glyph nav-automations inline-block flex-none w-[14px] h-[14px] bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, active: automationsOpen },
    { label: t('nav.appsAndTools'), action: onOpenCapabilities, icon: <span className="nav-glyph nav-plugins inline-block flex-none w-[14px] h-[14px] bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, active: capabilitiesOpen },
    { label: t('nav.knowledge'), action: onOpenKnowledge, icon: <span className="nav-glyph nav-library inline-block flex-none w-[14px] h-[14px] bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />, active: knowledgeOpen },
  ]
  useEffect(() => {
    if (settingsOpen) return
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.metaKey === event.ctrlKey || event.altKey || event.shiftKey || event.isComposing ||
          event.repeat || event.keyCode === 229 || event.defaultPrevented ||
          document.querySelector('[data-slot="dialog-content"], [aria-modal=true], [role=menu], [data-popup-open]:not([data-slot="tooltip-trigger"]), .inline-editor')) return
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
    if (!selected || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && selection.focusNode &&
        event.currentTarget.contains(selection.anchorNode) && event.currentTarget.contains(selection.focusNode)) return
    const caret = clickTextOffset(event.currentTarget, event.clientX, event.clientY)
    startChatRename(location, id, title, caret)
  }

  const openProjectEditor = (project: Project) => {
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
    if (type === 'task' && !(selectedTaskIds.size > 1 && selectedTaskIds.has(id))) {
      selectionAnchor.current = id
      setSelectedTaskIds(new Set())
    }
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
    if (type === 'task' && !(selectedTaskIds.size > 1 && selectedTaskIds.has(id))) {
      selectionAnchor.current = id
      setSelectedTaskIds(new Set())
    }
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

  const allLocalTasks = useMemo(() => Object.values(tasksByProject).flat(), [tasksByProject])

  const clearTaskSelection = () => {
    selectionAnchor.current = null
    setSelectedTaskIds(current => current.size ? new Set() : current)
  }

  const selectTaskRange = (id: string, listKey: string) => {
    const ids = [...document.querySelectorAll<HTMLElement>('[data-task-id]')]
      .filter(element => element.dataset.taskList === listKey)
      .map(element => element.dataset.taskId)
      .filter((value): value is string => Boolean(value))
    if (!ids.length) return
    const preferred = selectionAnchor.current && ids.includes(selectionAnchor.current)
      ? selectionAnchor.current
      : selectedTaskId && ids.includes(selectedTaskId) ? selectedTaskId : id
    const from = ids.indexOf(preferred)
    const to = ids.indexOf(id)
    if (from < 0 || to < 0) {
      selectionAnchor.current = id
      setSelectedTaskIds(new Set([id]))
      return
    }
    const [start, end] = from < to ? [from, to] : [to, from]
    selectionAnchor.current = preferred
    setSelectedTaskIds(new Set(ids.slice(start, end + 1)))
  }

  const pinTaskEntry = (ids: string[]): MenuEntry => {
    const pinned = ids.length > 0 &&
      ids.every(id => allLocalTasks.find(task => task.id === id)?.pinned === true)
    return {
      id: pinned ? 'unpin' : 'pin',
      label: ids.length > 1
        ? t(pinned ? 'nav.unpinChats' : 'nav.pinChats', { count: ids.length })
        : t(pinned ? 'nav.unpinChat' : 'nav.pinChat'),
      icon: pinned ? <PinOff size={14} /> : <Pin size={14} />,
      onSelect: () => { void Promise.all(ids.map(id => onSetPinned('local', id, !pinned))) },
    }
  }

  const bulkTaskEntries = (ids: string[]): MenuEntry[] => [
    pinTaskEntry(ids),
    { separator: 'before-delete' },
    {
      id: 'delete',
      label: t('nav.deleteChats', { count: ids.length }),
      icon: <IconTrash size={14} />,
      danger: true,
      onSelect: () => setConfirming({
        type: 'task',
        ids,
        names: ids.map(id => allLocalTasks.find(task => task.id === id)?.title ?? ''),
      }),
    },
  ]

  const taskEntries = (id: string, name: string): MenuEntry[] => {
    if (selectedTaskIds.size > 1 && selectedTaskIds.has(id)) return bulkTaskEntries([...selectedTaskIds])
    return [
      {
        id: 'rename',
        label: t('nav.rename'),
        icon: <IconEdit size={14} />,
        onSelect: () => startChatRename('local', id, name),
      },
      {
        id: 'fork',
        label: t('nav.forkChat'),
        icon: <GitBranch size={14} />,
        onSelect: () => { closeItemContextMenu(); void onForkTask(id) },
      },
      pinTaskEntry([id]),
      { separator: 'before-delete' },
      {
        id: 'delete',
        label: t('nav.deleteChat'),
        icon: <IconTrash size={14} />,
        danger: true,
        onSelect: () => setConfirming({ type: 'task', ids: [id], names: [name] }),
      },
    ]
  }

  const projectEntries = (id: string, name: string): MenuEntry[] => {
    const project = projects.find(candidate => candidate.id === id)
    const entries: MenuEntry[] = [
      {
        id: 'new-session',
        label: t('nav.newSession'),
        icon: <IconPlus size={14} />,
        onSelect: () => {
          closeItemContextMenu()
          onNewProjectChat(id)
        },
      },
    ]
    if (project) {
      entries.push({
        id: 'edit',
        label: t('nav.editProject'),
        icon: <IconEdit size={14} />,
        onSelect: () => openProjectEditor(project),
      })
    }
    entries.push(
      { separator: 'project-order' },
      {
        id: 'sort-az',
        label: t('nav.sortAZ'),
        icon: <IconSort size={14} />,
        onSelect: () => chooseSort({ field: 'name', direction: 'asc' }),
      },
      { id: 'collapse-all', label: t('nav.collapseAll'), icon: <ChevronsDownUp size={14} />, onSelect: collapseAllProjects },
      { id: 'expand-all', label: t('nav.expandAll'), icon: <ChevronsUpDown size={14} />, onSelect: expandAllProjects },
      { separator: 'before-delete' },
      {
        id: 'delete',
        label: t('nav.deleteProject'),
        icon: <IconTrash size={14} />,
        danger: true,
        onSelect: () => setConfirming({ type: 'project', id, name }),
      },
    )
    return entries
  }

  const sortFieldLabel = sort.field === 'name'
    ? t('nav.sortName')
    : sort.field === 'created' ? t('nav.dateCreated') : t('nav.lastUpdated')
  const projectSortEntries: MenuEntry[] = [
    {
      id: 'sort-by',
      label: t('nav.sortBy'),
      endIcon: <span className="flex flex-none items-center gap-1 text-subtle">{sortFieldLabel}<ChevronRight size={14} aria-hidden="true" /></span>,
      submenu: [
        { id: 'updated', label: t('nav.lastUpdated'), checked: sort.field === 'updated',
          onSelect: () => chooseSort({ ...sort, field: 'updated' }) },
        { id: 'created', label: t('nav.dateCreated'), checked: sort.field === 'created',
          onSelect: () => chooseSort({ ...sort, field: 'created' }) },
        { id: 'name', label: t('nav.sortName'), checked: sort.field === 'name',
          onSelect: () => chooseSort({ ...sort, field: 'name' }) },
        { separator: 'sort-direction' },
        { id: 'descending', label: t('nav.descending'), checked: sort.direction === 'desc',
          onSelect: () => chooseSort({ ...sort, direction: 'desc' }) },
        { id: 'ascending', label: t('nav.ascending'), checked: sort.direction === 'asc',
          onSelect: () => chooseSort({ ...sort, direction: 'asc' }) },
      ],
    },
  ]

  const confirmDelete = async () => {
    if (!confirming || deleting) return
    setDeleting(true)
    try {
      if (confirming.type === 'project') await onDeleteProject(confirming.id)
      else {
        for (const id of confirming.ids) await onDeleteTask(id)
        clearTaskSelection()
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

  const renderTaskRow = (row: typeof recents[number], listKey: string) => {
    const { task, location } = row
    const local = row.location === 'local' ? row.task : null
    const cloud = row.location === 'cloud' ? row.task : null
    const active = task.id === (local ? selectedTaskId : selectedCloudId)
    const selected = active || (local ? selectedTaskIds.has(local.id) : false)
    const attention = local
      ? localAttention(local.id, { working: workingTaskIds, waiting: waitingTaskIds, unread: unreadTaskIds }, active)
      : cloudAttention(cloud, active)
    const indicator = taskIndicator(attention)
    const project = local?.project_id ? projects.find(item => item.id === local.project_id) ?? null : null
    const label = t(`mode.${location}`)
    const title = [task.title, label, project?.name].filter(Boolean).join(' · ')
    const rename = renamingChat?.location === location && renamingChat.id === task.id
      ? renamingChat
      : null
    return (
      <div
        key={row.key}
        className="nav-row relative flex items-center nav-task-row recent-task group/nav"
        data-task-id={local ? local.id : undefined}
        data-task-list={local ? listKey : undefined}
        onContextMenu={local ? event => openItemContextMenu(event, 'task', task.id, task.title) : undefined}
      >
        {rename ? (
          <div
            className={`${SIDEBAR_ITEM_CLASS} is-editing ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
            data-location={location}
            aria-current={active ? 'page' : undefined}
          >
            <span className="task-location-icon" aria-hidden="true"><LocationIcon location={location} /></span>
            <Input
              bare
              ref={renameInput}
              className="nav-title-input flex-1 min-w-0 w-full h-auto p-0 border-0 rounded-none outline-0 appearance-none bg-transparent shadow-none text-inherit caret-[var(--text)] [font:inherit] select-text truncate"
              {...renameInputHandlers}
            />
            {rename.failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
          </div>
        ) : (
          <IconButton bare
            type="button"
            className={`${SIDEBAR_ITEM_CLASS} ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
            data-location={location}
            aria-current={active ? 'page' : undefined}
            aria-label={title}
            aria-keyshortcuts="F2"
            onClick={event => {
              if (event.detail > 1) return
              if (local && event.shiftKey) {
                event.preventDefault()
                selectTaskRange(local.id, listKey)
                return
              }
              clearTaskSelection()
              if (local) selectionAnchor.current = local.id
              goTo(row)
            }}
            onKeyDown={event => handleChatActionKey(event, location, task.id, task.title)}
          >
            <span className="task-location-icon" aria-hidden="true"><LocationIcon location={location} /></span>
            <span className={`nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate ${active ? ' is-renameable' : ''}`}
              onClick={event => startChatRenameFromLabel(
                event, active, location, task.id, task.title,
              )}>
              {task.title}
            </span>
          </IconButton>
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
            className="nav-actions absolute z-[3] top-1/2 right-[calc((var(--compact-nav-row)_-_24px)_/_2)] -translate-y-1/2 opacity-0 transition-opacity duration-[120ms] ease-[ease] group-hover/nav:opacity-100 group-focus-within/nav:opacity-100 group-has-[[data-popup-open]]/nav:opacity-100"
            popoverClassName="min-w-[148px]"
            triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] data-[popup-open]:text-ink data-[popup-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
            trigger={<IconMore size={14} />}
            ariaLabel={t('nav.chatItemActions', { title: task.title })}
            entries={taskEntries(task.id, task.title)}
            onOpenChange={isOpen => {
              if (isOpen) {
                closeItemContextMenu()
              }
            }}
          />
        )}
        {cloud && (
          <Menu
            plain compact side="bottom" align="end"
            className="nav-actions absolute z-[3] top-1/2 right-[calc((var(--compact-nav-row)_-_24px)_/_2)] -translate-y-1/2 opacity-0 transition-opacity duration-[120ms] ease-[ease] group-hover/nav:opacity-100 group-focus-within/nav:opacity-100 group-has-[[data-popup-open]]/nav:opacity-100"
            popoverClassName="min-w-[148px]"
            triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] data-[popup-open]:text-ink data-[popup-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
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
                closeItemContextMenu()
              }
            }}
          />
        )}
      </div>
    )
  }

  return (
    <aside
      className={`sidebar relative flex-none overflow-hidden bg-[color-mix(in_srgb,var(--ls-sidebar)_97%,var(--ls-text))] ${open ? 'w-[var(--sidebar)]' : 'collapsed w-0'}${resizing ? ' resizing transition-none' : ''}`}
      aria-hidden={!open}
      data-ls-palette="web"
      style={{ '--sidebar': `${sidebarWidth}px` } as CSSProperties}
    >
      <div className="sidebar-inner [--nav-row:34px] [--compact-nav-row:28px] [--nav-inset:12px] w-[var(--sidebar)] h-full flex flex-col text-ui pointer-coarse:[--nav-row:44px] pointer-coarse:[--compact-nav-row:44px]" inert={!open}>
        <SidebarTitlebar open={open} onClose={onToggle} navigation={navigation} />

        <div
          className={`sidebar-scroll flex-1 min-h-0 px-[var(--nav-inset)] ${settingsOpen ? ' sidebar-settings-navigation flex flex-col overflow-hidden pt-[9px] pb-0' : ' scroll-fade-y overflow-y-auto pt-[6px] pb-[14px]'}`}
        >
          {settingsOpen ? (
            <>
              <IconButton bare
                type="button"
                className="nav-item sidebar-back-to-app w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px] flex-none min-h-[var(--nav-row)] mb-0.5"
                onClick={() => {
                  onBackToApp()
                }}
              >
                <ArrowLeftIcon size={16} aria-hidden="true" />
                <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{t('nav.backToApp')}</span>
              </IconButton>
              {settingsNavigation}
            </>
          ) : (
            <>
              <div className="new-task-actions">
                <IconButton bare
                  type="button"
                  className={`${SIDEBAR_ITEM_CLASS} new-task-button font-medium ${draft && draftProjectId === null ? ' selected' : ''}`}
                  onClick={onNewChat}
                >
                  <span className="nav-glyph nav-plus inline-block flex-none w-[14px] h-[14px] bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
                  <span className="nav-label">{t('nav.newChat')}</span>
                </IconButton>
                <IconButton
                  type="button"
                  className="task-search-trigger"
                  aria-keyshortcuts="Meta+K Control+K"
                  aria-haspopup="dialog"
                  aria-label={t('start.search')}
                  onClick={onOpenSearch}
                >
                  <span className="nav-glyph nav-search inline-block flex-none w-[14px] h-[14px] bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
                </IconButton>
                <IconButton
                  type="button"
                  className={`attention-trigger${attentionCount > 0 ? ' has-attention' : ''}`}
                  aria-haspopup="dialog"
                  aria-label={attentionCount > 0
                    ? t('attentionCenter.openWithCount', { count: attentionCount })
                    : t('attentionCenter.open')}
                  onClick={onOpenAttention}
                >
                  <Bell size={14} aria-hidden="true" />
                  {attentionCount > 0 && (
                    <span className="attention-badge" aria-hidden="true">
                      {attentionCount > 99 ? '99+' : attentionCount}
                    </span>
                  )}
                </IconButton>
              </div>

              {navItems.length > 0 && (
                <p className="workspace-heading mx-0 mt-[13px] mb-1 px-[7px] py-0 text-muted text-[11.5px] font-semibold leading-[1.4]">{t('nav.workspace')}</p>
              )}
              {navItems.length > 0 && (
                <nav className="workspace-navigation grid grid-cols-[minmax(0,1fr)] gap-px" aria-label="LinkSense">
                  {navItems.map(({ label, action, active, icon }) => (
                    <IconButton bare
                      key={label}
                      type="button"
                      className={SIDEBAR_ITEM_CLASS}
                      aria-current={active ? 'page' : undefined}
                      aria-label={label}
                      tabIndex={open ? 0 : -1}
                      onClick={() => action()}
                    >
                      {icon}
                      <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{label}</span>
                    </IconButton>
                  ))}
                </nav>
              )}
          {pinnedRecents.length > 0 && (
            <SidebarSection label={t('nav.pinned')} className="pinned-tasks"
              expanded={pinnedExpanded} onToggle={() => toggleSection('pinned')}>
              {pinnedExpanded && pinnedRecents.map(row => renderTaskRow(row, 'pinned'))}
            </SidebarSection>
          )}
          <SidebarSection label={t('nav.projects')} expanded={projectsExpanded}
            onToggle={() => toggleSection('projects')} actions={
            <div className="section-actions flex items-center gap-px">
              <IconButton size="small"
                type="button"
                onClick={onAddProject}
                aria-label={t('nav.addProject')}
              >
                <IconPlus size={14} />
              </IconButton>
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
              className={`project mb-px ${collapsed && !shownTasks.length ? ' is-collapsed' : ''}`}
            >
              <div
                className="nav-row relative flex items-center project-nav-row group/nav"
                onContextMenu={(event) =>
                  openItemContextMenu(event, 'project', project.id, project.name)
                }
              >
                <IconButton bare
                  type="button"
                  className={`${SIDEBAR_ITEM_CLASS} pr-[60px] group-hover/nav:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] group-focus-within/nav:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] ${draft && draftProjectId === project.id ? ' selected' : ''}`}
                  id={`sidebar-project-${project.id}`}
                  aria-expanded={!collapsed}
                  aria-controls={`project-tasks-${project.id}`}
                  onClick={() => toggleProject(project.id)}
                  onKeyDown={(event) =>
                    openKeyboardItemMenu(event, 'project', project.id, project.name)
                  }
                >
                  <span className="nav-label min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{project.name}</span>
                  <ChevronRight size={13} aria-hidden="true"
                    className={`flex-none text-muted transition-transform duration-[120ms] ease-[ease] ${collapsed ? '' : 'rotate-90'}`} />
                </IconButton>
                <div className="nav-actions absolute z-[3] top-1/2 right-[calc((var(--compact-nav-row)_-_24px)_/_2)] -translate-y-1/2 opacity-0 transition-opacity duration-[120ms] ease-[ease] group-hover/nav:opacity-100 group-focus-within/nav:opacity-100 group-has-[[data-popup-open]]/nav:opacity-100 flex items-center gap-0.5">
                  <Menu
                    plain
                    side="bottom"
                    align="end"
                    className="project-sort"
                    triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] data-[popup-open]:text-ink data-[popup-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                    trigger={<ListFilter size={14} />}
                    ariaLabel={t('nav.sortBy')}
                    entries={projectSortEntries}
                    compact
                    onOpenChange={(isOpen) => {
                      if (isOpen) closeItemContextMenu()
                    }}
                  />
                  <IconButton bare
                    type="button"
                    className="nav-more project-new-chat w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                    aria-label={t('nav.newProjectChat', { name: project.name })}
                    onClick={() => {
                      closeItemContextMenu()
                      onNewProjectChat(project.id)
                    }}
                  >
                    <IconPlus size={14} aria-hidden="true" />
                  </IconButton>
                </div>
              </div>

              <div
                id={`project-tasks-${project.id}`}
                className="project-tasks-shell"
                aria-hidden={collapsed && !shownTasks.length}
              >
                <div className="project-tasks-inner">
                  {shownTasks.map((task) => {
                    const listKey = `project:${project.id}`
                    const active = task.id === selectedTaskId
                    const selected = active || selectedTaskIds.has(task.id)
                    const rename = !selectedInRecents && renamingChat?.location === 'local' && renamingChat.id === task.id
                      ? renamingChat
                      : null
                    const indicator = taskIndicator(localAttention(
                      task.id,
                      { working: workingTaskIds, waiting: waitingTaskIds, unread: unreadTaskIds },
                      active,
                    ))
                    return (
                    <div
                      key={task.id}
                      className="nav-row relative flex items-center nav-task-row group/nav"
                      data-task-id={task.id}
                      data-task-list={listKey}
                      onContextMenu={(event) =>
                        openItemContextMenu(event, 'task', task.id, task.title)
                      }
                    >
                      {rename ? (
                        <div
                          className={`${SIDEBAR_ITEM_CLASS} nav-task is-editing ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
                          aria-current={active ? 'page' : undefined}
                        >
                          <span className="task-location-icon" aria-hidden="true"><LocationIcon location="local" /></span>
                          <Input
                            bare
                            ref={renameInput}
                            className="nav-title-input flex-1 min-w-0 w-full h-auto p-0 border-0 rounded-none outline-0 appearance-none bg-transparent shadow-none text-inherit caret-[var(--text)] [font:inherit] select-text truncate"
                            {...renameInputHandlers}
                          />
                          {rename.failed && <span className="sr-only" role="alert">{t('nav.renameChatFailed')}</span>}
                        </div>
                      ) : (
                        <IconButton bare
                          type="button"
                          className={`${SIDEBAR_ITEM_CLASS} nav-task ${selected ? ' selected' : ''} ${taskRowItemClasses(indicator)}`}
                          aria-current={active ? 'page' : undefined}
                          aria-keyshortcuts="F2"
                          onClick={event => {
                            if (event.detail > 1) return
                            if (event.shiftKey) {
                              event.preventDefault()
                              selectTaskRange(task.id, listKey)
                              return
                            }
                            clearTaskSelection()
                            selectionAnchor.current = task.id
                            onSelectTask(task.id)
                          }}
                          onKeyDown={(event) =>
                            handleChatActionKey(event, 'local', task.id, task.title)
                          }
                        >
                          <span className="task-location-icon" aria-hidden="true"><LocationIcon location="local" /></span>
                          <span className={`nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate ${active ? ' is-renameable' : ''}`}
                            onClick={event => startChatRenameFromLabel(
                              event, active, 'local', task.id, task.title,
                            )}>
                            {task.title}
                          </span>
                        </IconButton>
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
                          className="nav-actions absolute z-[3] top-1/2 right-[calc((var(--compact-nav-row)_-_24px)_/_2)] -translate-y-1/2 opacity-0 transition-opacity duration-[120ms] ease-[ease] group-hover/nav:opacity-100 group-focus-within/nav:opacity-100 group-has-[[data-popup-open]]/nav:opacity-100"
                          popoverClassName="min-w-[148px]"
                          triggerClassName="nav-more w-6 h-6 inline-flex items-center justify-center rounded-[7px] text-subtle hover:text-ink hover:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)] data-[popup-open]:text-ink data-[popup-open]:bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]"
                          trigger={<IconMore size={14} />}
                          ariaLabel={t('nav.chatItemActions', {
                            title: task.title,
                          })}
                          entries={taskEntries(task.id, task.title)}
                          compact
                          onOpenChange={(isOpen) => {
                            if (!isOpen) return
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

              {(unpinnedRecents.length > 0 || cloudHistory.failed || cloudHistory.hasMore) && (
                <SidebarSection label={t('nav.recents')} className="recent-tasks"
                  expanded={recentsExpanded} onToggle={() => toggleSection('recents')}
                  actions={<Menu plain compact side="bottom" align="end" className="recent-filter"
                    triggerClassName={`${iconButtonVariants({ size: 'small' })} nav-more${taskFilter !== 'all' || agentFilter ? ' recent-filter-active' : ''}`}
                    trigger={<ListFilter size={14} aria-hidden="true" />}
                    ariaLabel={t('runningMessages.filter')}
                    entries={filterEntries}
                  />}>
                  {recentsExpanded && visibleRecents.map(row => renderTaskRow(row, 'recents'))}
                  {recentsExpanded && (cloudHistory.failed ? (
                    <div className="cloud-list-error flex items-center gap-2 mx-2 my-1 px-2 py-1 rounded-lg bg-[color-mix(in_srgb,var(--danger)_6%,transparent)] text-muted text-[11.5px] leading-5" role="alert">
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t('start.loadFailed')}</span>
                      <Button bare type="button" className="flex-none h-6 px-2 rounded-md text-ink text-[11px] font-medium hover:bg-[color-mix(in_srgb,var(--ls-text)_6%,transparent)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-muted" onClick={() => void cloudHistory.refresh()}>{t('cloud.list.retry')}</Button>
                    </div>
                  ) : (filteredRecents.length > recentLimit || cloudHistory.hasMore) ? (
                    <Button bare
                      type="button"
                      className="block w-full mt-0.5 mb-2 px-2.5 py-1 rounded-md border-0 bg-transparent text-xs leading-[1.4] text-subtle hover:enabled:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-muted focus-visible:text-ink disabled:cursor-default disabled:opacity-60"
                      disabled={cloudHistory.loading}
                      onClick={() => {
                        setRecentLimit(limit => limit + 20)
                        if (cloudHistory.hasMore) void cloudHistory.refresh(true)
                      }}
                    >
                      {t(cloudHistory.loading ? 'cloud.list.loadingMore' : 'cloud.list.loadMore')}
                    </Button>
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
            <IconButton bare
              type="button"
              className="nav-item sidebar-settings-trigger w-full min-h-8 flex items-center gap-[9px] px-[9px] py-[5px] rounded-lg text-left text-ink text-ui transition-[background-color,color] duration-[120ms] ease-[ease] hover:bg-[color-mix(in_srgb,var(--ls-text)_5%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--ls-muted)] focus-visible:outline-offset-[-2px]"
              onClick={() => {
                onOpenSettings()
              }}
              aria-label={t('nav.openSettings')}
              tabIndex={open ? 0 : -1}
            >
              <IconSettings size={16} />
              <span className="nav-label flex-1 min-w-0 px-[5px] py-[2px] -mx-[5px] -my-[2px] rounded-[5px] truncate">{t('nav.settings')}</span>
            </IconButton>
            <KeyboardShortcuts onCycle={cycleTask} />
          </footer>
        )}

        {itemContextMenu && (
          <ContextMenu
            entries={itemContextMenu.type === 'project'
              ? projectEntries(itemContextMenu.id, itemContextMenu.name)
              : taskEntries(itemContextMenu.id, itemContextMenu.name)}
            x={itemContextMenu.x}
            y={itemContextMenu.y}
            compact
            autoFocus={itemContextMenu.keyboard}
            className="nav-context-menu"
            onClose={closeItemContextMenu}
          />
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
                  <IconButton bare
                    type="button"
                    className="editor-close grid w-[30px] h-[30px] -mr-1 rounded-lg text-muted place-items-center hover:not-disabled:bg-hover hover:not-disabled:text-ink"
                    aria-label={t('nav.closeProjectEditor')}
                    disabled={projectEditor.saving}
                    onClick={closeProjectEditor}
                  >
                    <IconClose size={17} />
                  </IconButton>
                </header>

                <label className="project-editor-name flex h-[34px] mt-[10px] overflow-hidden border border-edge rounded-lg bg-[color-mix(in_srgb,var(--bg)_36%,var(--bg-elevated))] focus-within:border-[var(--text-secondary)]">
                  <span className="project-editor-name-icon grid flex-[0_0_34px] border-r border-edge text-muted place-items-center">
                    <IconFolder size={17} />
                  </span>
                  <Input
                    bare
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
                      <IconButton bare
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
                      </IconButton>
                    </div>
                  )}
                  <IconButton bare
                    type="button"
                    className="project-editor-add-folder flex w-full min-w-0 min-h-[38px] items-center gap-2 px-[10px] py-1 text-left border-t border-edge hover:not-disabled:bg-hover"
                    disabled={projectEditor.saving}
                    onClick={() => void chooseProjectFolder()}
                  >
                    <span className="project-editor-add-icon grid flex-none w-[18px] h-[18px] text-muted place-items-center" aria-hidden="true">
                      <IconFolderPlus size={17} />
                    </span>
                    <span>{t('nav.addFolder')}</span>
                  </IconButton>
                </div>

                <footer className="editor-footer project-editor-footer flex items-center justify-between gap-[10px] mt-[14px]">
                  <Button bare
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
                  </Button>
                  <div className="editor-actions flex items-center gap-2">
                    <Button bare
                      type="button"
                      className="editor-cancel min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink"
                      disabled={projectEditor.saving}
                      onClick={closeProjectEditor}
                    >
                      Cancel
                    </Button>
                    <Button bare
                      type="submit"
                      className="editor-save min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium min-w-[67px] bg-accent text-accent-fg hover:not-disabled:opacity-[0.9]"
                      disabled={
                        projectEditor.saving ||
                        !projectEditor.name.trim() ||
                        !projectEditor.path.trim()
                      }
                    >
                      {projectEditor.saving ? t('nav.saving') : t('nav.save')}
                    </Button>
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
                  : confirming.ids.length > 1
                    ? t('nav.deleteChatsQuestion', { count: confirming.ids.length })
                    : t('nav.deleteChatQuestion')}
              </h2>
              <p id="delete-description">
                {confirming.type === 'project'
                  ? `“${confirming.name}” and all of its chats will be removed from LinkSense. Files on disk stay unchanged.`
                  : confirming.ids.length > 1
                    ? t('nav.deleteChatsDescription', { count: confirming.ids.length })
                    : `“${confirming.names[0] ?? ''}” and its conversation history will be removed.`}
              </p>
              <div className="confirm-actions">
                <Button
                  autoFocus
                  type="button"
                  onClick={() => setConfirming(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  disabled={deleting}
                  onClick={() => void confirmDelete()}
                >
                  {deleting
                    ? t('nav.deleting')
                    : confirming.type === 'project'
                      ? t('nav.deleteProject')
                      : confirming.ids.length > 1
                        ? t('nav.deleteChats', { count: confirming.ids.length })
                        : t('nav.deleteChat')}
                </Button>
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
