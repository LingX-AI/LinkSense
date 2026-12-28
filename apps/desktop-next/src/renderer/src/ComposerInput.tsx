import { useEffect, useRef, useState, type ReactNode, type RefObject, type KeyboardEvent, type ClipboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { EditorState } from '@codemirror/state'
import {
  BookOpen,
  File as IconFile,
  FolderPlus,
  Paperclip,
  Plus,
  SquareSlash,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  draftsFromFiles,
  draftsFromPaths,
  mergeDrafts,
  type AttachmentDraft,
} from './attachmentDrafts'
import { findSubmittedCommand, parseCommandSubmission, type DesktopCommand } from './commandPresentation'
import type { ComposerCommandController } from './ComposerCommands'
import { ComposerMentionEditor } from './ComposerMentionEditor'
import { useComposerMentions, type ComposerMentionProps } from './ComposerMentions'
import { navigatePromptHistory, type PromptHistoryCursor, type PromptHistoryDirection } from './promptHistory'
import { Menu, type MenuEntry } from './Menu'
import {
  composerGuideShortcut,
  composerShortcut,
  useComposerDrop,
  usePendingAttachments,
} from './useComposer'
import './composerFeedback.css'
import {
  ATTACH_CLASS,
  ATTACH_FILE_CLASS,
  ATTACH_IMAGE_CLASS,
  ATTACHMENT_NOTICE_CLASS,
  ATTACHMENTS_CLASS,
  ATTACH_NAME_CLASS,
  ATTACH_REMOVE_CLASS,
} from './attachmentClasses'
import { IconButton } from '@/components/ui/button'
import { AnimatePresence, motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'

const ImageThumbnail = ({ image }: { image: Extract<AttachmentDraft, { type: 'image' }> }) => (
  <img className="w-full h-full rounded-[inherit] object-cover block" src={`data:${image.mime_type};base64,${image.data}`} alt={image.name} width={64} height={64} />
)

export function useComposerAttachments({
  initialAttachments = [],
  initialNotice = null,
  dropDisabled = false,
  inputRef,
}: {
  initialAttachments?: AttachmentDraft[]
  initialNotice?: string | null
  dropDisabled?: boolean
  inputRef?: RefObject<HTMLElement | null>
} = {}) {
  const { t } = useTranslation()
  const [state, setState] = useState(() => ({
    attachments: initialAttachments,
    notice: initialNotice,
  }))
  const { pending: preparing, track } = usePendingAttachments()
  const focusInput = () => inputRef?.current?.focus({ preventScroll: true })

  const append = (incoming: AttachmentDraft[], notices: string[] = []) => {
    setState(previous => {
      const merged = mergeDrafts(previous.attachments, incoming)
      const warnings = [
        ...notices,
        ...merged.duplicateNames.map(name => t('chat.composer.duplicateAttached', { name })),
      ]
      return {
        attachments: merged.drafts,
        notice: warnings.length ? warnings.join(' · ') : null,
      }
    })
  }

  const addFiles = (incoming: Iterable<File>) => {
    void track(async () => {
      const { drafts, notices } = await draftsFromFiles(incoming, t)
      append(drafts, notices)
    }).catch(() => {
      setState(previous => ({ ...previous, notice: t('start.pickFailed') }))
    })
  }

  const pickFiles = async (): Promise<string[]> => {
    try {
      return await track(async () => {
        const paths = await window.linksense.pickFiles(true)
        if (paths.length > 0) {
          append(draftsFromPaths(paths))
          focusInput()
        }
        return paths
      })
    } catch {
      setState(previous => ({ ...previous, notice: t('start.pickFailed') }))
      return []
    }
  }

  const pickFolder = async (): Promise<string | null> => {
    try {
      return await track(async () => {
        const path = await window.linksense.pickDirectory()
        if (path) {
          append(draftsFromPaths([path]))
          focusInput()
        }
        return path
      })
    } catch {
      setState(previous => ({ ...previous, notice: t('start.pickFailed') }))
      return null
    }
  }

  const remove = (id: string) => {
    setState(previous => ({
      ...previous,
      attachments: previous.attachments.filter(file => file.id !== id),
    }))
    focusInput()
  }

  const clear = () => setState({ attachments: [], notice: null })
  const dismissNotice = () => setState(previous => ({ ...previous, notice: null }))
  const restore = (incoming: AttachmentDraft[]) => {
    setState(previous => ({
      ...previous,
      attachments: mergeDrafts(previous.attachments, incoming).drafts,
    }))
  }
  const { dragging, dragHandlers } = useComposerDrop({ disabled: dropDisabled, onFiles: addFiles })

  return {
    attachments: state.attachments,
    notice: state.notice,
    preparing,
    dragging,
    dragHandlers,
    append,
    addFiles,
    pickFiles,
    pickFolder,
    remove,
    clear,
    restore,
    dismissNotice,
  }
}

export function ComposerAttachments({
  attachments,
  notice,
  onRemove,
  onDismissNotice,
}: {
  attachments: AttachmentDraft[]
  notice: string | null
  onRemove: (id: string) => void
  onDismissNotice: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      <AnimatePresence initial={false}>
        {attachments.length > 0 && (
          <motion.div
            className={ATTACHMENTS_CLASS}
            initial={{ opacity: 0, y: -2 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={motionTransition.fast}
          >
            <AnimatePresence initial={false}>
              {attachments.map(file => (
                <motion.div
                  key={file.id}
                  layout="position"
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={motionTransition.fast}
                  className={`${ATTACH_CLASS} ${file.type === 'file' ? ATTACH_FILE_CLASS : ATTACH_IMAGE_CLASS} attach-${file.type}`}
                >
                  {file.type === 'image' ? (
                    <ImageThumbnail image={file} />
                  ) : (
                    <>
                      <IconFile size={14} />
                      <span className={ATTACH_NAME_CLASS}>{file.name}</span>
                    </>
                  )}
                  <IconButton bare
                    type="button"
                    className={ATTACH_REMOVE_CLASS}
                    aria-label={t('chat.composer.removeAttachment', { name: file.name })}
                    onClick={() => onRemove(file.id)}
                  >
                    <X size={11} />
                  </IconButton>
                </motion.div>
              ))}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {notice && (
          <motion.div
            className={ATTACHMENT_NOTICE_CLASS}
            role="status"
            initial={{ opacity: 0, y: -2 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={motionTransition.fast}
          >
            <TriangleAlert size={13} />
            <span className="flex-1">{notice}</span>
            <IconButton size="small"
              type="button"
              aria-label={t('chat.composer.dismissNotice')}
              onClick={onDismissNotice}
            >
              <X size={12} />
            </IconButton>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

export function ComposerDragOverlay({ active }: { active: boolean }) {
  const { t } = useTranslation()
  return (
    <AnimatePresence initial={false}>
      {active && (
        <motion.div
          className="composer-drag-overlay pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-[inherit] border-2 border-dashed border-[var(--blue)] bg-[color-mix(in_srgb,var(--bg-composer)_86%,transparent)] text-ink text-[13px] font-medium"
          initial={{ opacity: 0, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.99 }}
          transition={motionTransition.fast}
          aria-hidden="true"
        >
          <Paperclip size={16} />
          <span>{t('chat.composer.pasteAndDrop')}</span>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function IconSwap({ swapKey, children }: { swapKey: string; children: ReactNode }) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <motion.span
        key={swapKey}
        className="inline-flex items-center justify-center"
        initial={{ opacity: 0, scale: 0.72 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.72 }}
        transition={motionTransition.fast}
      >
        {children}
      </motion.span>
    </AnimatePresence>
  )
}

export const COMPOSER_PLUS_TRIGGER = 'plus flex-none w-[30px] h-[30px] mr-[3px] rounded-full inline-flex items-center justify-center text-muted enabled:hover:bg-hover enabled:hover:text-ink data-[popup-open]:bg-hover data-[popup-open]:text-ink disabled:opacity-55'

export function ComposerAddMenu({
  className,
  triggerClassName = COMPOSER_PLUS_TRIGGER,
  disabled,
  allowFolder = true,
  commandPickerEnabled,
  onPickFiles,
  onPickFolder,
  onOpenCommands,
  onOpenPromptLibrary,
}: {
  className?: string
  triggerClassName?: string
  disabled?: boolean
  allowFolder?: boolean
  commandPickerEnabled?: boolean
  onPickFiles: () => void
  onPickFolder: () => void
  onOpenCommands?: () => void
  onOpenPromptLibrary?: () => void
}) {
  const { t } = useTranslation()
  const entries: MenuEntry[] = [{
    id: 'attachments',
    label: t('conversationActions.attachFiles'),
    description: t('chat.composer.pasteAndDrop'),
    icon: <Paperclip size={16} />,
    onSelect: onPickFiles,
  }]
  if (allowFolder) entries.push({
    id: 'folder',
    label: t('conversationActions.attachFolder'),
    icon: <FolderPlus size={16} />,
    onSelect: onPickFolder,
  })
  if (commandPickerEnabled && onOpenCommands) entries.push({
    id: 'commands',
    label: t('conversationActions.commands'),
    description: t('chat.composer.fromActiveAgent'),
    icon: <SquareSlash size={16} />,
    onSelect: onOpenCommands,
  })
  if (onOpenPromptLibrary) entries.push({
    id: 'prompts',
    label: t('promptLibrary.open'),
    description: t('promptLibrary.openDescription'),
    icon: <BookOpen size={16} />,
    onSelect: onOpenPromptLibrary,
  })
  return (
    <Menu
      plain
      className={className}
      triggerClassName={triggerClassName}
      trigger={<Plus size={18} />}
      entries={entries}
      disabled={disabled}
      ariaLabel={t('chat.composer.addFilesAria')}
    />
  )
}

export function ComposerTextInput({
  inputRef,
  value,
  onChange,
  placeholder,
  ariaLabel,
  ariaDescribedBy,
  ariaKeyShortcuts,
  maxLength,
  commandPicker,
  workspace,
  mentions,
  onMentionsChange,
  disabled = false,
  readOnly = false,
  sideChat,
  commands = [],
  onCommand,
  onSubmit,
  onFocus,
  onPasteFiles,
  suggestion,
  onAcceptSuggestion,
  guideShortcutEnabled = false,
  onGuideShortcut,
  promptHistory,
  promptHistoryEnabled = false,
}: ComposerMentionProps & {
  inputRef: RefObject<HTMLElement | null>
  value: string
  onChange: (value: string) => void
  placeholder: string
  ariaLabel: string
  ariaDescribedBy?: string
  ariaKeyShortcuts?: string
  maxLength?: number
  disabled?: boolean
  readOnly?: boolean
  sideChat?: boolean
  commandPicker?: ComposerCommandController
  commands?: readonly DesktopCommand[]
  onCommand?: (command: DesktopCommand, argument: string) => boolean
  onSubmit: () => void
  onFocus?: () => void
  onPasteFiles?: (files: File[]) => void
  suggestion?: string | null
  onAcceptSuggestion?: () => void
  guideShortcutEnabled?: boolean
  onGuideShortcut?: () => void
  promptHistory?: readonly string[]
  promptHistoryEnabled?: boolean
}) {
  const historyCursor = useRef<PromptHistoryCursor>({ index: null, draft: '' })
  const historyAppliedValue = useRef<string | null>(null)
  const previousPromptHistory = useRef(promptHistory)
  const previousHistoryEnabled = useRef(promptHistoryEnabled)
  const mentionPicker = useComposerMentions({
    text: value, input: inputRef, workspace, mentions, onMentionsChange, sideChat,
  })

  useEffect(() => {
    if (previousPromptHistory.current === promptHistory &&
        previousHistoryEnabled.current === promptHistoryEnabled) return
    const changed = previousHistoryEnabled.current !== promptHistoryEnabled ||
      previousPromptHistory.current?.length !== promptHistory?.length ||
      previousPromptHistory.current?.some((entry, index) => entry !== promptHistory?.[index])
    previousPromptHistory.current = promptHistory
    previousHistoryEnabled.current = promptHistoryEnabled
    if (!changed) return
    historyCursor.current = { index: null, draft: '' }
    historyAppliedValue.current = null
  }, [promptHistory, promptHistoryEnabled])

  const onEditorChange = (next: string) => {
    if (historyAppliedValue.current === next) historyAppliedValue.current = null
    else historyCursor.current = { index: null, draft: '' }
    onChange(next)
  }

  const navigateHistory = (direction: PromptHistoryDirection, state: EditorState) => {
    if (!promptHistoryEnabled || state.selection.main.from !== state.selection.main.to) return false
    const position = state.selection.main.head
    if (direction === 'up' && position !== 0 &&
        !(historyCursor.current.index !== null && position === state.doc.length)) return false
    if (direction === 'down' && position !== state.doc.length) return false
    const result = navigatePromptHistory(promptHistory ?? [], value, historyCursor.current, direction)
    if (!result) return false
    historyCursor.current = result.cursor
    historyAppliedValue.current = result.value
    onMentionsChange?.(undefined)
    onChange(result.value)
    return true
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (disabled) return
    if (readOnly) {
      const native = event.nativeEvent
      const allowClipboard = (native.metaKey || native.ctrlKey) && ['a', 'c'].includes(native.key.toLowerCase())
      if (!allowClipboard) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (mentionPicker.handleKeyDown(event) || commandPicker?.handleKeyDown(event)) return
    if (composerShortcut(event.nativeEvent) === 'Tab' && suggestion) {
      event.preventDefault()
      onAcceptSuggestion?.()
      return
    }
    if (guideShortcutEnabled && !commandPicker?.open && composerGuideShortcut(event.nativeEvent)) {
      event.preventDefault()
      onGuideShortcut?.()
      return
    }
    if (composerShortcut(event.nativeEvent) !== 'Enter') return
    event.preventDefault()
    const submission = parseCommandSubmission(value)
    if (submission) {
      const command = findSubmittedCommand(commands, submission.name)
      if (command?.action && onCommand?.(command, submission.argument)) {
        onChange('')
        commandPicker?.close()
        return
      }
    }
    onSubmit()
  }

  function handlePaste(event: ClipboardEvent<HTMLElement>) {
    if (disabled || !onPasteFiles) return
    const files = [...event.clipboardData.files]
    if (!files.length) return
    event.preventDefault()
    onPasteFiles(files)
  }

  return (
    <>
      {mentionPicker.panel}
      {commandPicker?.panel}
      <div className="composer-command-input" onKeyDownCapture={handleKeyDown} onPasteCapture={handlePaste}
        onFocus={onFocus}>
        <ComposerMentionEditor inputRef={inputRef} value={value} onChange={onEditorChange}
          placeholder={placeholder} ariaLabel={ariaLabel} ariaKeyShortcuts={ariaKeyShortcuts}
          disabled={disabled} readOnly={readOnly} maxLength={maxLength} ariaDescribedBy={ariaDescribedBy}
          commands={commandPicker} picker={mentionPicker} onHistoryNavigate={navigateHistory} />
      </div>
    </>
  )
}
