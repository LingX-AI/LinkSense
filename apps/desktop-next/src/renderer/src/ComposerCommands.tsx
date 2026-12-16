import { Popover } from '@base-ui/react/popover'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import {
  useId, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type CompositionEvent, type KeyboardEvent, type RefObject, type SyntheticEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentId } from '../../shared/protocol'
import {
  commandInputSegments, commandName, commandPriority, completeCommand, filterCommands, findCommandTrigger,
  openCommandDraft, removeCommand, type CommandDraftEdit, type CommandTrigger, type DesktopCommand,
} from './commandPresentation'
import { composerShortcut } from './useComposer'

const recentCommandCount = 8
const emptyCommands: readonly DesktopCommand[] = []
const browseOption = 'browse'
const quickLimit = (prefix: '/' | '$') => prefix === '$' ? 3 : 7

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
    for (const command of ordered.slice(0, 4)) add(command)
    for (const name of recent.slice(1, 3)) add(known.get(name))
  } else {
    for (const name of recent) add(known.get(name))
  }
  for (const command of ordered) add(command)
  return quick.slice(0, limit)
}

interface Options {
  text: string
  onTextChange: (text: string) => void
  input: RefObject<HTMLTextAreaElement | null>
  anchor: RefObject<HTMLElement | null>
  commands: readonly DesktopCommand[]
  agent: AgentId | null
  enabled: boolean
  loading: boolean
  onCommand?: (command: DesktopCommand, argument: string) => boolean
}

export function useComposerCommands({
  text, onTextChange, input, anchor, commands, agent, enabled, loading, onCommand,
}: Options) {
  const { t } = useTranslation()
  const listId = useId()
  const highlight = useRef<HTMLDivElement>(null)
  const selectedRow = useRef<HTMLButtonElement>(null)
  const pendingSelection = useRef<CommandDraftEdit | null>(null)
  const composing = useRef(false)
  const [queryDraft, setQueryDraft] = useState<{ text: string; agent: AgentId | null; token: CommandTrigger } | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const trigger = enabled && queryDraft?.text === text && queryDraft.agent === agent ? queryDraft.token : null
  const filtered = useMemo(() => trigger
    ? filterCommands(commands, trigger.prefix, trigger.query)
    : { commands: emptyCommands, highlightFirst: false }, [commands, trigger])
  const limit = trigger ? quickLimit(trigger.prefix) : 3
  const canBrowse = !!trigger && !trigger.query && !all && filtered.commands.length > limit
  const visible = useMemo(() => canBrowse
    ? quickCommands(filtered.commands, recent, trigger!.prefix, limit)
    : filtered.commands, [canBrowse, filtered.commands, recent, trigger, limit])
  const names = visible.map(commandName)
  const choices = canBrowse ? [...names, browseOption] : names
  const activeName = active && choices.includes(active) ? active
    : filtered.highlightFirst ? choices[0] : undefined
  const activeIndex = activeName === undefined ? -1 : choices.indexOf(activeName)
  const current = visible[activeIndex]
  const preview = current && (trigger?.query || active || all) && (current.description || current.input?.hint)
    ? current : null

  const showFilterHint = !!trigger && text === trigger.prefix
  const segments = useMemo(() => text && commands.length && /(^|\s)[/$]/u.test(text)
    ? commandInputSegments(text, commands) : [], [text, commands])
  const highlightInput = showFilterHint || segments.some(segment => segment.command)
  const syncHighlight = () => {
    if (highlight.current && input.current) highlight.current.scrollTop = input.current.scrollTop
  }

  useLayoutEffect(() => {
    const selection = pendingSelection.current
    const field = input.current
    if (selection && field && selection.text === text) {
      pendingSelection.current = null
      field.focus({ preventScroll: true })
      field.setSelectionRange(selection.caret, selection.caret)
    }
    if (highlight.current && field) highlight.current.scrollTop = field.scrollTop
  }, [highlightInput, input, text])

  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeIndex, visible])

  function close() {
    setQueryDraft(null)
    setAll(false)
    setActive(null)
  }

  function update(field: Pick<HTMLTextAreaElement, 'value' | 'selectionStart' | 'selectionEnd'>) {
    const { value, selectionStart, selectionEnd } = field
    const token = enabled && !composing.current ? findCommandTrigger(value, selectionStart, selectionEnd) : null
    if (!token) return close()
    if (trigger && value === text && token.start === trigger.start && token.end === trigger.end &&
      token.query === trigger.query) return
    if (!trigger) setRecent(recentCommands(agent))
    setQueryDraft({ text: value, agent, token })
    setActive(null)
    setAll(false)
  }

  function apply(edit: CommandDraftEdit) {
    if (edit.text === text) {
      input.current?.focus({ preventScroll: true })
      input.current?.setSelectionRange(edit.caret, edit.caret)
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
      if (field?.value !== edit.text || document.activeElement === field) return
      field.focus({ preventScroll: true })
      field.setSelectionRange(edit.caret, edit.caret)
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

  function showAll() {
    setAll(true)
    setActive(null)
  }

  function showQuick() {
    setAll(false)
    setActive(browseOption)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!trigger || composing.current) return false
    const key = composerShortcut(event.nativeEvent)
    if (key === 'Escape') close()
    else if ((key === 'ArrowDown' || key === 'ArrowUp') && choices.length) {
      const step = key === 'ArrowDown' ? 1 : -1
      const start = activeIndex < 0 ? step > 0 ? -1 : 0 : activeIndex
      setActive(choices[(start + step + choices.length) % choices.length])
    } else if (activeName === browseOption && (key === 'ArrowRight' || key === 'Enter' || key === 'Tab')) showAll()
    else if (key === 'ArrowLeft' && all && !trigger.query) showQuick()
    else if ((key === 'Enter' || key === 'Tab') && current) choose(current)
    else return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  const descriptionId = listId + '-details'
  const panel = trigger && (
    <Popover.Root open onOpenChange={(next, details) => {
      if (!next && details.event.target !== input.current) close()
    }}>
      <Popover.Portal>
        <Popover.Positioner className="menu-position" anchor={anchor}
          side="bottom" align="start" sideOffset={7} collisionPadding={10}
          collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}>
          <Popover.Popup className={'composer-command-panel' + (preview ? ' has-preview' : '')}
            initialFocus={false} finalFocus={false}>
            <div className="popover composer-command-results">
              {!!visible.length && (
                <div className="composer-command-heading">
                  {all && <button type="button" className="icon-btn small" tabIndex={-1}
                    aria-label={t('chat.composer.backToQuickCommands')} onMouseDown={event => event.preventDefault()}
                    onClick={showQuick}><ArrowLeft size={14} aria-hidden="true" /></button>}
                  {t(all ? 'chat.composer.allCommands' : 'chat.composer.skillsAndCommands')}
                </div>
              )}
              <div id={listId} className="composer-command-list" role="listbox"
                aria-label={t('chat.composer.commandsAria')} aria-busy={loading && !commands.length}>
                {visible.map((command, index) => {
                  const name = names[index]
                  const selected = index === activeIndex
                  return (
                    <button key={name} id={listId + '-' + index} ref={selected ? selectedRow : undefined}
                      type="button" role="option" tabIndex={-1} className="composer-command"
                      aria-selected={selected} aria-describedby={selected && preview ? descriptionId : undefined}
                      onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(name)}
                      onClick={() => choose(command)}>
                      <span>{name}</span>
                      {command.aliases?.[0] && <small>{commandName({ ...command, name: command.aliases[0] })}</small>}
                    </button>
                  )
                })}
                {canBrowse && (
                  <button id={listId + '-' + names.length} ref={activeName === browseOption ? selectedRow : undefined}
                    type="button" role="option" tabIndex={-1} className="composer-command composer-command-browse"
                    aria-selected={activeName === browseOption} onMouseDown={event => event.preventDefault()}
                    onMouseMove={() => setActive(browseOption)} onClick={showAll}>
                    <span>{t('chat.composer.allCommands')}</span><ChevronRight size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              {!visible.length && <div className="composer-command-empty" role="status">
                {t(loading && !commands.length ? 'chat.composer.loadingCommands' : 'chat.composer.noCommands')}
              </div>}
            </div>
            {preview && <div className="popover composer-command-preview" key={commandName(preview)} id={descriptionId}>
              <strong>{commandName(preview)}</strong>
              {preview.description && <p>{preview.description}</p>}
              {preview.input?.hint && <code>{preview.input.hint}</code>}
            </div>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )

  const overlay = highlightInput && (
    <div className="composer-command-highlight" ref={highlight} aria-hidden="true">
      {showFilterHint ? <>{text}<span className="composer-command-filter-hint">
        {t('chat.composer.filterCommands')}
      </span></> : segments.map(segment => (
        segment.command ? <mark key={segment.start}>{segment.text}</mark> : segment.text
      ))}
      {text.endsWith('\n') && '\u200b'}
    </div>
  )

  return {
    close, openFromAdd, panel, overlay, handleKeyDown, open: !!trigger,
    inputProps: {
      className: highlightInput ? 'has-command-highlight' : undefined,
      'aria-controls': trigger ? listId : undefined,
      'aria-autocomplete': 'list' as const,
      'aria-activedescendant': activeIndex >= 0 ? listId + '-' + activeIndex : undefined,
      onBlur: close,
      onScroll: syncHighlight,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
        onTextChange(event.currentTarget.value)
        update(event.currentTarget)
      },
      onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => {
        if (trigger) update(event.currentTarget)
      },
      onCompositionStart: () => {
        composing.current = true
        close()
      },
      onCompositionEnd: (event: CompositionEvent<HTMLTextAreaElement>) => {
        composing.current = false
        update(event.currentTarget)
      },
    },
  }
}

export type ComposerCommandController = ReturnType<typeof useComposerCommands>
