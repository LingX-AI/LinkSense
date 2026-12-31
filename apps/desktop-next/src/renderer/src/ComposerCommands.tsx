import { Popover, PopoverContent, POPOVER_SURFACE_CLASS } from '@/components/ui/popover'
import { AnimatePresence, motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'
import { EditorView } from '@codemirror/view'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import {
  useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentId } from '../../shared/protocol'
import {
  commandDraftName, commandName, commandPriority, completeCommand, displayCommandName,
  filterCommands, findCommandTrigger, isSkillCommand, openCommandDraft, removeCommand,
  type CommandDraftEdit, type CommandTrigger, type DesktopCommand,
} from './commandPresentation'
import { COMPOSER_HEADING_CLASS, COMPOSER_LIST_SCROLL } from './composerClasses'
import { composerShortcut } from './useComposer'
import { Button, IconButton } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'


const COMMAND_PANEL_BASE = 'composer-command-panel @container/command flex flex-col gap-1.5 outline-none min-h-[min(180px,var(--available-height,100vh))] max-h-[min(var(--popup-max-height),var(--available-height,100vh))]'
const COMMAND_PANEL_CLASS = `${COMMAND_PANEL_BASE} w-[min(540px,var(--anchor-width,95vw),var(--available-width,95vw))]`
const COMMAND_LAYOUT_CLASS = 'composer-command-layout grid flex-1 min-h-0 min-w-0 gap-1.5 grid-cols-[minmax(0,264px)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] @max-[420px]/command:grid-cols-1 @max-[420px]/command:grid-rows-[minmax(0,1fr)_minmax(96px,42%)]'
const COMMAND_RESULTS_CLASS = cn(POPOVER_SURFACE_CLASS, 'composer-command-results flex flex-col min-w-0 min-h-0 max-w-none overflow-hidden p-1')
const COMMAND_LIST_CLASS = `composer-command-list ${COMPOSER_LIST_SCROLL}`
const COMMAND_CLASS = 'composer-command flex items-center gap-[7px] w-full min-h-8 px-2 py-[5px] rounded-lg text-left text-ink aria-selected:bg-selected aria-selected:text-brand focus-visible:bg-selected focus-visible:text-brand [&_span]:overflow-hidden [&_span]:text-ellipsis [&_span]:whitespace-nowrap [&_small]:overflow-hidden [&_small]:text-ellipsis [&_small]:whitespace-nowrap [&_small]:flex-[0_1_auto] [&_small]:max-w-[35%] [&_small]:text-muted [&_small]:text-[11px] [&>svg]:flex-none'
const COMMAND_BROWSE_CLASS = `${COMMAND_CLASS} composer-command-browse justify-between mt-[3px] text-muted`
const COMMAND_EMPTY_CLASS = 'composer-command-empty p-2 text-muted'
const COMMAND_SEPARATOR_CLASS = 'popover-separator h-px mx-1.5 my-1 bg-divider'
const COMMAND_PREVIEW_CLASS = cn(POPOVER_SURFACE_CLASS, 'composer-command-preview absolute inset-0 min-w-0 min-h-0 max-w-none overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-2.5 py-[9px] text-muted [overflow-wrap:anywhere] [&_strong]:text-ink [&_strong]:font-[550] [&_p]:my-[5px] [&_code]:inline-block [&_code]:mt-1 [&_code]:px-[5px] [&_code]:py-0.5 [&_code]:rounded-[5px] [&_code]:bg-hover [&_code]:text-ink [&_code]:whitespace-pre-wrap')

const recentCommandCount = 8
const emptyCommands: readonly DesktopCommand[] = []
const groupLimit = 4
const skillBrowseKey = 'browse:skills'
const commandBrowseKey = 'browse:commands'

type CommandGroup = 'skills' | 'commands'

type CommandRow =
  | { key: string; kind: 'command'; command: DesktopCommand }
  | { key: string; kind: 'browse'; group: CommandGroup }

function placeCaret(field: HTMLElement, edit: CommandDraftEdit) {
  field.focus({ preventScroll: true })
  EditorView.findFromDOM(field)?.dispatch({ selection: { anchor: edit.caret }, scrollIntoView: true })
}

function recentKey(agent: AgentId | null) {
  return 'linksense.recent-commands.' + agent
}

function recentCommands(agent: AgentId | null): string[] {
  if (!agent) return []
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentKey(agent)) ?? '[]')
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string').slice(0, recentCommandCount) : []
  } catch {
    return []
  }
}

function quickCommands(
  commands: readonly DesktopCommand[],
  recent: readonly string[],
  prefix: '/' | '$',
  limit: number,
) {
  const known = new Map(commands.map(command => [commandName(command), command]))
  const ordered = [...commands].sort((left, right) => commandPriority(left) - commandPriority(right))
  const quick: DesktopCommand[] = []
  const added = new Set<string>()
  const add = (command: DesktopCommand | undefined) => {
    if (!command) return
    const name = commandName(command)
    if (added.has(name)) return
    added.add(name)
    quick.push(command)
  }
  if (prefix === '/') {
    for (const name of recent.slice(0, 1)) add(known.get(name))
    for (const command of ordered.slice(0, 2)) add(command)
    for (const name of recent.slice(1, 3)) add(known.get(name))
  } else {
    for (const name of recent) add(known.get(name))
  }
  for (const command of ordered) add(command)
  return quick.slice(0, limit)
}

export interface ComposerCommandPickerLabels {
  skillsHeading?: string
  commandsHeading?: string
  allSkills?: string
  allMatchingSkills?: string
  allCommands?: string
  allMatchingCommands?: string
  empty?: string
  loading?: string
  aria?: string
}

interface Options {
  text: string
  onTextChange: (text: string) => void
  input: RefObject<HTMLElement | null>
  anchor: RefObject<HTMLElement | null>
  commands: readonly DesktopCommand[]
  agent: AgentId | null
  enabled: boolean
  loading: boolean
  labels?: ComposerCommandPickerLabels
  onCommand?: (command: DesktopCommand, argument: string) => boolean
}

export function useComposerCommands({
  text, onTextChange, input, anchor, commands, agent, enabled, loading, labels, onCommand,
}: Options) {
  const { t } = useTranslation()
  const listId = useId()
  const selectedRow = useRef<HTMLButtonElement>(null)
  const pendingSelection = useRef<CommandDraftEdit | null>(null)
  const [queryDraft, setQueryDraft] = useState<{ text: string; agent: AgentId | null; token: CommandTrigger } | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [browse, setBrowse] = useState<CommandGroup | null>(null)
  const [recent, setRecent] = useState<string[]>([])
  const trigger = enabled && queryDraft?.text === text && queryDraft.agent === agent ? queryDraft.token : null
  const filtered = useMemo(() => trigger
    ? filterCommands(commands, trigger.prefix, trigger.query)
    : { commands: emptyCommands, highlightFirst: false }, [commands, trigger])
  const skillMatches = useMemo(() => filtered.commands.filter(isSkillCommand), [filtered.commands])
  const commandMatches = useMemo(
    () => filtered.commands.filter(command => !isSkillCommand(command)),
    [filtered.commands],
  )
  const hasQuery = !!trigger?.query
  const skillItems = useMemo(() => {
    if (browse === 'commands' || trigger?.prefix === '$') return emptyCommands
    if (browse === 'skills') return skillMatches
    return hasQuery
      ? skillMatches.slice(0, groupLimit)
      : quickCommands(skillMatches, recent, '$', groupLimit)
  }, [browse, hasQuery, recent, skillMatches, trigger?.prefix])
  const commandItems = useMemo(() => {
    if (browse === 'skills' || trigger?.prefix === '$') return emptyCommands
    if (browse === 'commands') return commandMatches
    return hasQuery
      ? commandMatches.slice(0, groupLimit)
      : quickCommands(commandMatches, recent, '/', groupLimit)
  }, [browse, commandMatches, hasQuery, recent, trigger?.prefix])
  const skillHasMore = browse === null && skillMatches.length > skillItems.length
  const commandHasMore = browse === null && commandMatches.length > commandItems.length
  const rows = useMemo(() => {
    const next: CommandRow[] = []
    for (const command of skillItems) next.push({ key: commandName(command), kind: 'command', command })
    if (skillHasMore) next.push({ key: skillBrowseKey, kind: 'browse', group: 'skills' })
    for (const command of commandItems) next.push({ key: commandName(command), kind: 'command', command })
    if (commandHasMore) next.push({ key: commandBrowseKey, kind: 'browse', group: 'commands' })
    return next
  }, [commandHasMore, commandItems, skillHasMore, skillItems])
  const rowIndexes = useMemo(() => new Map(rows.map((row, index) => [row.key, index])), [rows])
  const activeName = active && rowIndexes.has(active) ? active
    : filtered.highlightFirst ? rows[0]?.key : undefined
  const activeIndex = activeName === undefined ? -1 : rowIndexes.get(activeName) ?? -1
  const currentRow = activeIndex >= 0 ? rows[activeIndex] : undefined
  const current = currentRow?.kind === 'command' ? currentRow.command : undefined
  const previewRow = currentRow ?? rows.find(row => row.kind === 'command')
  const preview = previewRow?.kind === 'command' ? previewRow.command : null

  const showFilterHint = !!trigger && text === trigger.prefix

  useLayoutEffect(() => {
    const selection = pendingSelection.current
    const field = input.current
    if (selection && field && selection.text === text) {
      pendingSelection.current = null
      placeCaret(field, selection)
    }
  }, [input, text])

  const rowKeys = rows.map(row => row.key).join('\0')
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeName, rowKeys])

  function close() {
    setQueryDraft(null)
    setBrowse(null)
    setActive(null)
  }

  function update(field: Pick<HTMLTextAreaElement, 'value' | 'selectionStart' | 'selectionEnd'>) {
    const { value, selectionStart, selectionEnd } = field
    const token = enabled ? findCommandTrigger(value, selectionStart, selectionEnd) : null
    if (!token) return close()
    if (trigger && value === text && token.start === trigger.start && token.end === trigger.end &&
      token.query === trigger.query) return
    if (!trigger) setRecent(recentCommands(agent))
    setQueryDraft({ text: value, agent, token })
    setActive(null)
    setBrowse(null)
  }

  function apply(edit: CommandDraftEdit) {
    if (edit.text === text) {
      if (input.current) placeCaret(input.current, edit)
      return
    }
    pendingSelection.current = edit
    onTextChange(edit.text)
  }

  function openFromAdd() {
    const edit = openCommandDraft(text)
    update({ value: edit.text, selectionStart: edit.caret, selectionEnd: edit.caret })
    apply(edit)
    // The attachment menu may restore focus to its trigger when it closes.
    requestAnimationFrame(() => {
      const field = input.current
      if (!field || document.activeElement === field) return
      const value = EditorView.findFromDOM(field)?.state.doc.toString()
      if (value === edit.text) placeCaret(field, edit)
    })
  }

  function choose(command: DesktopCommand) {
    if (!trigger) return
    if (agent) {
      const name = commandName(command)
      const next = [name, ...recent.filter(previous => previous !== name)].slice(0, recentCommandCount)
      try { localStorage.setItem(recentKey(agent), JSON.stringify(next)) } catch { /* optional preference */ }
    }
    const argument = text.slice(trigger.end).trim()
    if (command.action && onCommand?.(command, argument)) {
      onTextChange(removeCommand(text, trigger).text)
      close()
      return
    }
    apply(completeCommand(text, trigger, command))
    close()
  }

  function showAll(group: CommandGroup) {
    setBrowse(group)
    setActive(null)
  }

  function showQuick() {
    if (browse) setActive(browse === 'skills' ? skillBrowseKey : commandBrowseKey)
    setBrowse(null)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): boolean {
    if (!trigger) return false
    const key = composerShortcut(event.nativeEvent)
    if (key === 'Escape') close()
    else if ((key === 'ArrowDown' || key === 'ArrowUp') && rows.length) {
      const step = key === 'ArrowDown' ? 1 : -1
      const start = activeIndex < 0 ? step > 0 ? -1 : 0 : activeIndex
      setActive(rows[(start + step + rows.length) % rows.length].key)
    } else if (currentRow?.kind === 'browse' && (key === 'ArrowRight' || key === 'Enter' || key === 'Tab')) showAll(currentRow.group)
    else if (key === 'ArrowLeft' && browse) showQuick()
    else if ((key === 'Enter' || key === 'Tab') && current) choose(current)
    else return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  const descriptionId = listId + '-details'
  const browseLabel = (group: CommandGroup) => {
    const matching = group === 'skills' ? labels?.allMatchingSkills : labels?.allMatchingCommands
    const all = group === 'skills' ? labels?.allSkills : labels?.allCommands
    return hasQuery && matching
      ? matching
      : all ?? t(group === 'skills'
        ? hasQuery ? 'chat.composer.allMatchingSkills' : 'chat.composer.allSkills'
        : hasQuery ? 'chat.composer.allMatchingCommands' : 'chat.composer.allCommands')
  }
  const skillsHeading = labels?.skillsHeading ?? t('chat.composer.skillsHeading')
  const commandsHeading = labels?.commandsHeading ?? t('chat.composer.commandsHeading')

  const renderCommand = (command: DesktopCommand) => {
    const key = commandName(command)
    const index = rowIndexes.get(key) ?? -1
    const selected = key === activeName
    return (
      <Button bare key={key} id={listId + '-' + index} ref={selected ? selectedRow : undefined}
        type="button" role="option" tabIndex={-1} className={COMMAND_CLASS}
        aria-selected={selected} aria-describedby={selected && preview ? descriptionId : undefined}
        onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(key)}
        onClick={() => choose(command)}>
        <span>{command.label ?? displayCommandName(command)}</span>
        {command.aliases?.[0] && <small>{commandName({ ...command, name: command.aliases[0] })}</small>}
      </Button>
    )
  }

  const renderBrowse = (group: CommandGroup) => {
    const key = group === 'skills' ? skillBrowseKey : commandBrowseKey
    const index = rowIndexes.get(key) ?? -1
    const selected = key === activeName
    return (
      <IconButton bare key={key} id={listId + '-' + index} ref={selected ? selectedRow : undefined}
        type="button" role="option" tabIndex={-1} className={COMMAND_BROWSE_CLASS}
        aria-selected={selected} onMouseDown={event => event.preventDefault()}
        onMouseMove={() => setActive(key)} onClick={() => showAll(group)}>
        <span>{browseLabel(group)}</span><ChevronRight size={14} aria-hidden="true" />
      </IconButton>
    )
  }

  const panel = trigger && (
    <Popover open onOpenChange={(next, details) => {
      if (!next && !(details.event.target instanceof Node && input.current?.contains(details.event.target))) close()
    }}>
      <PopoverContent bare anchor={anchor}
        side="top" align="start" sideOffset={7} collisionPadding={10}
        collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}
        className={COMMAND_PANEL_CLASS}
        initialFocus={false} finalFocus={false}>
          <div className={COMMAND_LAYOUT_CLASS}>
            <div className={COMMAND_RESULTS_CLASS}>
              {browse && (
                <div className={COMPOSER_HEADING_CLASS}>
                  <IconButton size="small" type="button" tabIndex={-1}
                    aria-label={t('chat.composer.backToQuickCommands')} onMouseDown={event => event.preventDefault()}
                    onClick={showQuick}><ArrowLeft size={14} aria-hidden="true" /></IconButton>
                  {browseLabel(browse)}
                </div>
              )}
              <div id={listId} className={COMMAND_LIST_CLASS} role="listbox"
                aria-label={labels?.aria ?? t('chat.composer.commandsAria')} aria-busy={loading && !commands.length}>
                {!browse && skillItems.length > 0 && (
                  <>
                    <div className={COMPOSER_HEADING_CLASS} role="presentation">{skillsHeading}</div>
                    {skillItems.map(renderCommand)}
                    {skillHasMore && renderBrowse('skills')}
                  </>
                )}
                {browse === 'skills' && skillItems.map(renderCommand)}
                {!browse && skillItems.length > 0 && commandItems.length > 0 && (
                  <Separator className={COMMAND_SEPARATOR_CLASS} />
                )}
                {!browse && commandItems.length > 0 && (
                  <>
                    <div className={COMPOSER_HEADING_CLASS} role="presentation">{commandsHeading}</div>
                    {commandItems.map(renderCommand)}
                    {commandHasMore && renderBrowse('commands')}
                  </>
                )}
                {browse === 'commands' && commandItems.map(renderCommand)}
              </div>
              {!rows.length && <div className={COMMAND_EMPTY_CLASS} role="status">
                {loading && !commands.length
                  ? labels?.loading ?? t('chat.composer.loadingCommands')
                  : labels?.empty ?? t('chat.composer.noCommands')}
              </div>}
            </div>
            <div className="relative min-w-0 min-h-0">
              <AnimatePresence initial={false} mode="wait">
                {preview && <motion.div className="absolute inset-0 min-w-0 min-h-0" key={commandName(preview)}
                  initial={{ opacity: 0, x: 4 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -3 }}
                  transition={motionTransition.fast}>
                  <div className={COMMAND_PREVIEW_CLASS} id={descriptionId}>
                    <strong>{preview.label ?? commandDraftName(preview, trigger?.prefix ?? '/')}</strong>
                    {preview.description && <p>{preview.description}</p>}
                    {preview.input?.hint && <code>{preview.input.hint}</code>}
                  </div>
                </motion.div>}
              </AnimatePresence>
            </div>
          </div>
      </PopoverContent>
    </Popover>
  )

  return {
    close, openFromAdd, panel, handleKeyDown, open: !!trigger, update, available: commands,
    filterHint: showFilterHint ? t('chat.composer.filterCommands') : undefined,
    inputProps: {
      'aria-controls': trigger ? listId : undefined,
      'aria-autocomplete': 'list' as const,
      'aria-activedescendant': activeIndex >= 0 ? listId + '-' + activeIndex : undefined,
    },
  }
}

export type ComposerCommandController = ReturnType<typeof useComposerCommands>
