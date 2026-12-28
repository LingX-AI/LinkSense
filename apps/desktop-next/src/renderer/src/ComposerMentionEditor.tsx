import { history, historyKeymap, insertNewline, isolateHistory, standardKeymap } from '@codemirror/commands'
import { Compartment, EditorState, StateField, Transaction } from '@codemirror/state'
import { Decoration, EditorView, keymap, placeholder, WidgetType, type DecorationSet } from '@codemirror/view'
import {
  getConversationComposerInputSegments,
  getConversationComposerPastedUrlLocks,
  limitConversationComposerUrlSegments,
  shiftConversationComposerUrlLocks,
  type ConversationComposerUrlLock,
} from '@linksense/shared'
import { File, Folder } from 'lucide-react'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { ComposerCommandController } from './ComposerCommands'
import { INLINE_LINK_BASE_CLASS, MENTION_TOKEN_BASE_CLASS } from './composerClasses'
import { commandInputSegments } from './commandPresentation'
import { restorePastedLinks } from './composerLinkPaste'
import { mentionSpans, setMentionSpans, validMentions } from './ComposerMentionPresentation'
import type { ComposerMentionController } from './ComposerMentions'
import type { PromptHistoryDirection } from './promptHistory'


const MENTION_TOKEN_CLASS = `composer-mention-token ${MENTION_TOKEN_BASE_CLASS} cursor-default`
const HIGHLIGHTED_COMMAND_CLASS = `composer-highlighted-command ${INLINE_LINK_BASE_CLASS}`
const HIGHLIGHTED_URL_CLASS = 'composer-highlighted-url text-brand'

class MentionWidget extends WidgetType {
  readonly path: string
  constructor(path: string) {
    super()
    this.path = path
  }
  eq(other: MentionWidget) { return other.path === this.path }
  ignoreEvent() { return false }
  toDOM(view: EditorView) {
    const token = document.createElement('span')
    token.className = MENTION_TOKEN_CLASS
    token.setAttribute('aria-label', this.path)
    const directory = this.path.endsWith('/')
    const icon = view.dom.parentElement?.querySelector(directory ? '.lucide-folder' : '.lucide-file')
    if (icon) token.append(icon.cloneNode(true))
    const label = document.createElement('span')
    label.textContent = this.path.replace(/\/$/, '').split('/').pop() + (directory ? '/' : '')
    token.append(label)
    return token
  }
}

function widgets(state: EditorState) {
  return Decoration.set(state.field(mentionSpans).map(({ from, to }) =>
    Decoration.replace({ widget: new MentionWidget(state.sliceDoc(from + 1, to)) }).range(from, to)))
}
const references = StateField.define<DecorationSet>({
  create: widgets,
  update: (current, tr) => tr.docChanged || tr.effects.some(effect => effect.is(setMentionSpans))
    ? widgets(tr.state) : current,
  provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))],
})

const urls = StateField.define<{ locks: readonly ConversationComposerUrlLock[]; marks: DecorationSet }>({
  create: state => urlMarks(state.doc.toString(), []),
  update(current, tr) {
    if (!tr.docChanged) return current
    const value = tr.newDoc.toString()
    const previous = tr.startState.doc.toString()
    const locks = shiftConversationComposerUrlLocks(current.locks, previous, value)
    return urlMarks(value, tr.isUserEvent('input.paste')
      ? [...locks, ...getConversationComposerPastedUrlLocks(previous, value)] : locks)
  },
  provide: field => EditorView.decorations.from(field, item => item.marks),
})

function urlMarks(value: string, locks: readonly ConversationComposerUrlLock[]) {
  const segments = limitConversationComposerUrlSegments(value, getConversationComposerInputSegments(value), locks)
  return { locks, marks: Decoration.set(segments.filter(item => item.kind === 'url').map(item =>
    Decoration.mark({ class: HIGHLIGHTED_URL_CLASS }).range(item.start, item.end))) }
}

interface Props {
  inputRef: RefObject<HTMLElement | null>
  value: string
  onChange: (value: string) => void
  placeholder: string
  ariaLabel: string
  ariaKeyShortcuts?: string
  ariaDescribedBy?: string
  disabled: boolean
  readOnly?: boolean
  maxLength?: number
  commands?: ComposerCommandController
  picker: ComposerMentionController
  onHistoryNavigate?: (direction: PromptHistoryDirection, state: EditorState) => boolean
}

const options = new Compartment()
function editorOptions({ disabled, readOnly = false, placeholder: hint }: Props) {
  return [EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled || readOnly), placeholder(hint)]
}

export function ComposerMentionEditor(props: Props) {
  const { inputRef, value, commands, picker, ariaLabel, ariaKeyShortcuts, ariaDescribedBy } = props
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const composing = useRef(false)
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })

  useLayoutEffect(() => {
    if (!host.current) return
    const initial = latest.current
    const view = new EditorView({
      parent: host.current,
      doc: initial.value,
      selection: { anchor: initial.value.length },
      extensions: [
        mentionSpans.init(() => validMentions(initial.value, initial.picker.mentions ?? [])),
        references, urls, history(), EditorView.lineWrapping, options.of(editorOptions(initial)),
        EditorView.clipboardInputFilter.of((text, state) => {
          const { from, to } = state.selection.main
          const limit = latest.current.maxLength
          if ((limit && state.doc.length - (to - from) + text.length >= limit) ||
              /\s/u.test(state.sliceDoc(to, to + 1))) return text
          return getConversationComposerInputSegments(text).at(-1)?.kind === 'url' ? text + ' ' : text
        }),
        EditorState.changeFilter.of(tr => {
          const limit = latest.current.maxLength
          return !limit || !tr.docChanged || tr.newDoc.length <= limit || tr.newDoc.length < tr.startState.doc.length
        }),
        // File drops belong to the composer's attachment handler, never the text editor.
        EditorView.domEventHandlers({
          drop: event => !!event.dataTransfer?.files.length,
          paste: (event, view) => {
            const current = latest.current
            const shiftKey = Boolean((event as ClipboardEvent & { shiftKey?: boolean }).shiftKey)
            if (current.disabled || current.readOnly || event.defaultPrevented || shiftKey) return false
            const clipboard = event.clipboardData
            if (!clipboard || clipboard.files.length) return false
            const html = clipboard.getData('text/html')
            const text = clipboard.getData('text/plain')
            if (!html || !text) return false
            const restored = restorePastedLinks(text, html)
            if (!restored || restored === text) return false
            const { from, to } = view.state.selection.main
            const limit = current.maxLength
            if (limit && view.state.doc.length - (to - from) + restored.length > limit) return false
            event.preventDefault()
            // Keep the plain-text paste as the first history step so Undo first
            // restores the readable plain text, then the pre-paste draft.
            view.dispatch({
              changes: { from, to, insert: text },
              selection: { anchor: from + text.length },
              userEvent: 'input.paste',
              annotations: isolateHistory.of('before'),
            })
            view.dispatch({
              changes: { from, to: from + text.length, insert: restored },
              selection: { anchor: from + restored.length },
              userEvent: 'input.paste',
              annotations: isolateHistory.of('full'),
            })
            return true
          },
          compositionstart: () => { composing.current = true; return false },
          compositionend: () => { composing.current = false; return false },
        }),
        keymap.of([
          { key: 'ArrowUp', run: view => composing.current ? false : latest.current.onHistoryNavigate?.('up', view.state) ?? false },
          { key: 'ArrowDown', run: view => composing.current ? false : latest.current.onHistoryNavigate?.('down', view.state) ?? false },
          { key: 'Shift-Enter', run: insertNewline },
          ...historyKeymap,
          ...standardKeymap,
        ]),
        EditorView.decorations.of(view => {
          const text = view.state.doc.toString()
          if (!latest.current.commands || !/(^|\s)[/$]/u.test(text)) return Decoration.none
          const segments = commandInputSegments(text, latest.current.commands.available)
          return Decoration.set(segments.filter(segment => segment.command).map(segment =>
            Decoration.mark({ class: HIGHLIGHTED_COMMAND_CLASS }).range(segment.start, segment.start + segment.text.length)))
        }),
        EditorView.updateListener.of(update => {
          if (!update.docChanged && !update.selectionSet) return
          const { picker, onChange, commands } = latest.current
          const text = update.state.doc.toString()
          const spans = update.state.field(mentionSpans)
          if (update.docChanged) {
            onChange(text)
            picker.onMentionsChange(spans.length ? spans : undefined)
          }
          if (!update.view.hasFocus || update.view.composing || update.transactions.some(tr =>
            tr.annotation(Transaction.addToHistory) === false)) return
          const { from, to } = update.state.selection.main
          picker.update(text, from, to, spans)
          commands?.update({ value: text, selectionStart: from, selectionEnd: to })
        }),
      ],
    })
    editor.current = view
    inputRef.current = view.contentDOM
    return () => {
      editor.current = null
      inputRef.current = null
      view.destroy()
    }
  }, [inputRef])

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: options.reconfigure(editorOptions(latest.current)) })
  }, [props.disabled, props.readOnly, props.placeholder])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const current = view.state.doc.toString()
    if (value === current) return
    let from = 0, end = 0
    while (from < current.length && current[from] === value[from]) from++
    while (end < Math.min(current.length, value.length) - from &&
      current.at(-end - 1) === value.at(-end - 1)) end++
    const { picker: latestPicker } = latest.current
    view.dispatch({
      changes: { from, to: current.length - end, insert: value.slice(from, value.length - end) },
      selection: view.hasFocus ? { anchor: value.length } : undefined,
      effects: !current && latestPicker.mentions ? setMentionSpans.of(latestPicker.mentions) : [],
      annotations: Transaction.addToHistory.of(false),
    })
  }, [value])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const attrs = {
      'aria-disabled': props.disabled ? 'true' : undefined,
      'aria-label': ariaLabel, 'aria-keyshortcuts': ariaKeyShortcuts, 'aria-describedby': ariaDescribedBy,
      'aria-controls': picker.controls ?? commands?.inputProps['aria-controls'],
      'aria-activedescendant': picker.activeDescendant ?? commands?.inputProps['aria-activedescendant'],
      'aria-autocomplete': 'list', 'data-command-hint': commands?.filterHint,
    }
    for (const [key, val] of Object.entries(attrs)) {
      if (val) view.contentDOM.setAttribute(key, val)
      else view.contentDOM.removeAttribute(key)
    }
  }, [
    ariaDescribedBy, ariaKeyShortcuts, ariaLabel, commands?.filterHint,
    commands?.inputProps['aria-activedescendant'], commands?.inputProps['aria-controls'],
    picker.activeDescendant, picker.controls, props.disabled,
  ])

  return <div ref={host} className="composer-mention-editor" onBlur={() => { commands?.close(); picker.close() }}
    onCompositionStart={() => { commands?.close(); picker.close() }}
    onCompositionEnd={() => {
      const view = editor.current
      if (!view) return
      const { from, to } = view.state.selection.main
      const text = view.state.doc.toString()
      picker.update(text, from, to, view.state.field(mentionSpans))
      commands?.update({ value: text, selectionStart: from, selectionEnd: to })
    }}>
    <span hidden><Folder size={14} /><File size={14} /></span>
  </div>
}
