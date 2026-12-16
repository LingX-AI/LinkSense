import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { magpieFailureSchema } from '../../shared/model-providers'
import type {
  Agent,
  AgentConfigOption,
  AgentId,
  AgentStatus,
  Attachment,
  AvailableCommand,
  LocalQueuedMessage,
  Part,
} from '../../shared/protocol'
import type { RunningMessageAction } from '../../shared/linksense'
import {
  draftsFromFiles,
  draftsFromParts,
  draftsFromPaths,
  mergeDrafts,
  toAttachment,
  type AttachmentDraft,
} from './attachmentDrafts'
import { Menu, type MenuEntry } from './Menu'
import { ModelPicker } from './ModelPicker'
import { blocksImageInput, localRuntimeError, selectableEfforts } from './modelPresentation'
import { TaskSuggestions } from './TaskWelcome'
import { TaskLocationPicker } from './ExecutionModeSwitch'
import { TaskAgentPicker } from './TaskAgentPicker'
import { ComposerContextBar, ComposerSessionIdentity } from './ComposerContextBar'
import { QuoteDrafts } from './MessageSelection'
import { BrowserAnnotations } from './BrowserAnnotations'
import {
  browserAnnotationAttachments, browserAnnotationPrompt, useBrowserAnnotationFocus,
} from './browserAnnotationBridge'
import type { BrowserAnnotationDraft } from '../../shared/in-app-browser'
import { promptWithQuotes, quoteCount, readPromptQuotes, type DraftQuote } from './promptQuotes'
import { appendSuggestion } from './taskStart'
import { appendRevisionRequest } from './previewRevision'
import { combineDraftText } from './taskDrafts'
import { useDraftStorage } from './useDraftStorage'
import {
  ArrowUp as IconArrowUp, Ellipsis as IconMore, Eye, File as IconFile, Hand as IconHand,
  CornerUpRight, FolderPlus, ListPlus,
  Paperclip as IconPaperclip, Plus as IconPlus, ShieldCheck as IconShield,
  Square as IconStop, SquareSlash, TriangleAlert as IconWarning, X as IconClose,
} from 'lucide-react'
import { useComposerCommands } from './ComposerCommands'
import {
  buildDesktopCommands, findSubmittedCommand, parseCommandSubmission, type DesktopCommand,
} from './commandPresentation'
import {
  composerCanSend,
  composerGuideShortcut,
  composerShortcut,
  focusComposerFromToolbar,
  runningMessageDelivery,
  type MessageDelivery,
  usePendingAttachments,
  useComposerDrop,
  useComposerSubmission,
} from './useComposer'
import { QueuedMessages, RunningMessageMenu } from './RunningMessages'
import './composerFeedback.css'

const ImageThumbnail = memo(function ImageThumbnail({ image }: {
  image: Extract<AttachmentDraft, { type: 'image' }>
}) {
  return <img src={`data:${image.mime_type};base64,${image.data}`} alt={image.name} width={64} height={64} />
})

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>

// Native modes may provide only the protocol value, without an optional kind.
function highAccess(kind: string | undefined) {
  return kind === 'full_access' || kind === 'full-access' || kind === 'bypassPermissions'
}

function modeIcon(kind: string | undefined, size = 15) {
  if (highAccess(kind)) return <IconWarning size={size} className="pill-warn" />
  switch (kind) {
    case 'read-only':
      return <Eye size={size} />
    case undefined:
    case 'auto_review':
      return <IconShield size={size} />
    default:
      return <IconHand size={size} />
  }
}

function clickComposerControl(root: HTMLElement | null, selector: string) {
  const button = root?.querySelector<HTMLButtonElement>(selector)
  if (!button || button.disabled || !button.getClientRects().length) return false
  button.focus({ preventScroll: true })
  button.click()
  return true
}

function openModelPicker(root: HTMLElement | null, effort: boolean) {
  const trigger = root?.querySelector<HTMLButtonElement>(
    'button[aria-keyshortcuts~="Control+Shift+I"]',
  )
  if (!trigger || trigger.disabled) return false
  trigger.focus({ preventScroll: true })
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click()
  if (effort) {
    requestAnimationFrame(() => {
      const id = trigger.getAttribute('aria-controls')
      const control = id ? document.getElementById(id)?.querySelector<HTMLButtonElement>(
        '.mp-effort-trigger:enabled',
      ) : null
      if (!control || control.getAttribute('aria-expanded') === 'true') return
      control.focus({ preventScroll: true })
      control.click()
    })
  }
  return true
}

export interface LocalComposerDraft {
  agent?: AgentId
  text: string
  attachments: AttachmentDraft[]
  missingFiles?: string[]
  quotes?: DraftQuote[]
}

interface Props {
  savedDraft?: LocalComposerDraft
  onRememberDraft?: (update: (previous: LocalComposerDraft) => LocalComposerDraft) => void
  /** The chat has no messages yet: the project can still be changed. */
  draft: boolean
  /** A chat (task) exists to attach sessions to. */
  hasChat: boolean
  projectPicker: ReactNode
  contextIndicator?: ReactNode
  incomingQuote?: DraftQuote
  onReceiveQuote?: () => void
  projectName?: string | null
  draftProjectId: string | null
  agents: Agent[]
  agent: AgentId | null
  preferredName?: string
  draftAgent?: AgentId
  onChooseAgent: (id: AgentId) => void
  draftStorageKey: string | null
  onPrepare: () => void
  onBrowseKnowledge: () => void
  onManageModels: () => void
  onManageAgents: () => void
  onSetupAgent: (id: AgentId) => void
  onChooseCloud: (text: string) => void
  canSteer: boolean
  runningMessageAction: RunningMessageAction
  queuedMessages: LocalQueuedMessage[]
  onRecallQueued: (id: string) => Promise<Part[]>
  incomingDraft: { text: string; revision?: boolean } | null
  onReceiveDraft: () => void
  browserAnnotations?: BrowserAnnotationDraft[]
  onBrowserAnnotationNote?: (id: string, note: string) => void
  onBrowserAnnotationRemove?: (id: string) => void
  onBrowserAnnotationIncluded?: (id: string, included: boolean) => void
  onBrowserAnnotationsClear?: () => void
  /** Session options per agent for this task; null until that session reports them. */
  optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>>
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  configuring: boolean
  onSetConfig: (agent: AgentId, configId: string, value: string | boolean) => void
  commands: AvailableCommand[]
  onCommand?: (command: DesktopCommand, argument: string) => boolean
  streaming: boolean
  cancelling: boolean
  onSend: (text: string, attachments: Attachment[], delivery: MessageDelivery) => Promise<boolean>
  onCancel: () => void
}

export function Composer({
  draft,
  draftStorageKey,
  onPrepare,
  onChooseCloud,
  onBrowseKnowledge,
  onManageModels,
  onManageAgents,
  onSetupAgent,
  canSteer,
  runningMessageAction,
  queuedMessages,
  onRecallQueued,
  savedDraft,
  onRememberDraft,
  hasChat,
  projectPicker,
  contextIndicator,
  incomingQuote,
  onReceiveQuote,
  projectName,
  draftProjectId,
  agents,
  agent,
  preferredName,
  draftAgent,
  onChooseAgent,
  incomingDraft,
  onReceiveDraft,
  browserAnnotations = [],
  onBrowserAnnotationNote,
  onBrowserAnnotationRemove,
  onBrowserAnnotationIncluded,
  onBrowserAnnotationsClear,
  optionsByAgent,
  statusByAgent,
  configuring,
  onSetConfig,
  commands,
  onCommand,
  streaming,
  cancelling,
  onSend,
  onCancel,
}: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState(() => savedDraft?.text ?? '')
  const [quotes, setQuotes] = useState(() => savedDraft?.quotes ?? [])
  const options = agent ? (optionsByAgent[agent] ?? null) : null
  const status = agent ? (statusByAgent[agent] ?? null) : null
  const set = (configId: string, value: string | boolean) => {
    if (agent) onSetConfig(agent, configId, value)
  }
  const [{ attachments, attachmentNotice }, setFiles] = useState(() => ({
    attachments: savedDraft?.attachments ?? [],
    attachmentNotice: savedDraft?.missingFiles?.length
      ? t('start.reselect', { files: savedDraft.missingFiles.join(', ') }) : null,
  }))
  const { pending: preparing, track } = usePendingAttachments()
  useDraftStorage(draftStorageKey, text, attachments, draftProjectId, draftAgent, quotes)
  const composerRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useBrowserAnnotationFocus(textareaRef)

  useLayoutEffect(() => {
    onRememberDraft?.(() => ({ text, quotes, attachments, agent: draftAgent }))
  }, [attachments, onRememberDraft, text, draftAgent, quotes])

  useEffect(() => {
    if (!incomingQuote) return
    setQuotes(previous => previous.some(quote => quote.id === incomingQuote.id) || previous.length >= quoteCount
      ? previous : [...previous, incomingQuote])
    onReceiveQuote?.()
    textareaRef.current?.focus({ preventScroll: true })
  }, [incomingQuote, onReceiveQuote])

  useEffect(() => {
    if (!incomingDraft || (!draft && !incomingDraft.revision)) return
    setText(previous => incomingDraft.revision
      ? appendRevisionRequest(previous, incomingDraft.text)
      : combineDraftText(previous, incomingDraft.text))
    onReceiveDraft()
    textareaRef.current?.focus()
  }, [draft, incomingDraft, onReceiveDraft])

  const agentInfo = agents.find((a) => a.id === agent) ?? null
  const noAgent = !agentInfo?.available
  const needsChat = !hasChat
  const commandPickerEnabled = !noAgent && !needsChat
  const includedAnnotations = browserAnnotations.filter(annotation => annotation.included !== false)
  const annotationAttachments = browserAnnotationAttachments(includedAnnotations)
  const hasContent = text.trim().length > 0 || attachments.length > 0 || quotes.length > 0 ||
    includedAnnotations.length > 0
  const select = (category: string): SelectOption | undefined =>
    options?.find((o): o is SelectOption => o.type === 'select' && o.category === category)
  const imageErrorId = useId()
  const model = select('model')
  const effortOption = select('thought_level')
  const modeOption = select('mode')
  const effortChoices = selectableEfforts(effortOption)
  const effortIndex = effortChoices.findIndex(choice => choice.value === effortOption?.current_value)
  const hasEffort = effortChoices.length > 1 || (effortIndex < 0 && effortChoices.length > 0)
  const desktopCommands = useMemo(() => buildDesktopCommands(commands, {
    agent, hasChat, draft, streaming,
    hasModel: !!model,
    hasEffort,
    hasPermissions: !!modeOption,
    hasContext: !!contextIndicator,
  }, key => t(key)), [commands, agent, hasChat, draft, streaming, model, hasEffort, modeOption, contextIndicator, t])
  const imageBlocked = blocksImageInput(agent, model, [...attachments, ...annotationAttachments])
  const accountPending = (agent === 'dsh' || agent === 'pi') && (status?.state !== 'ready' || !model)
  const gatewayError = agent === 'codex' && status?.state === 'exited' &&
    magpieFailureSchema.safeParse(status.detail).success ? status.detail : null
  const unavailable = noAgent || accountPending || !!gatewayError || needsChat || configuring || imageBlocked || cancelling
  const steerAvailable = canSteer && !attachments.length && includedAnnotations.length === 0 &&
    (!!text.trim() || quotes.length > 0)
  const delivery = runningMessageDelivery(streaming, runningMessageAction, steerAvailable)
  const sendLabel = t(delivery === 'steer' ? 'runningMessages.steer'
    : delivery === 'queue' ? 'runningMessages.queue' : 'chat.composer.sendMessage')
  const submissionEnabled = !unavailable && hasContent && !preparing

  const failedToAttach = () => {
    setFiles(previous => ({ ...previous, attachmentNotice: t('start.pickFailed') }))
  }

  const appendFiles = (incoming: AttachmentDraft[], notices: string[] = []) => {
    setFiles(previous => {
      // A previous batch can resolve, or a chip can be removed, while an image is decoding.
      const merged = mergeDrafts(previous.attachments, incoming)
      const warnings = [...notices, ...merged.duplicateNames.map(name => t('chat.composer.duplicateAttached', { name }))]
      return { attachments: merged.drafts, attachmentNotice: warnings.length ? warnings.join(' · ') : null }
    })
  }
  const addFiles = (files: Iterable<File>) => {
    void track(async () => {
      const { drafts, notices } = await draftsFromFiles(files, t)
      appendFiles(drafts, notices)
    }).catch(failedToAttach)
  }
  const pickFiles = (suggestion?: string) => {
    void track(async () => {
      const paths = await window.linksense.pickFiles(true)
      if (paths.length === 0) return
      if (suggestion) setText(previous => appendSuggestion(previous, suggestion))
      appendFiles(draftsFromPaths(paths))
      textareaRef.current?.focus({ preventScroll: true })
    }).catch(failedToAttach)
  }
  const pickFolder = () => {
    void track(async () => {
      const path = await window.linksense.pickDirectory()
      if (path) appendFiles(draftsFromPaths([path]))
      textareaRef.current?.focus({ preventScroll: true })
    }).catch(failedToAttach)
  }
  const runComposerCommand = (command: DesktopCommand, argument: string): boolean => {
    switch (command.action) {
      case 'model':
        return openModelPicker(areaRef.current, false)
      case 'effort':
        return openModelPicker(areaRef.current, true)
      case 'permissions':
        return clickComposerControl(areaRef.current, 'button[aria-keyshortcuts~="Control+Shift+M"]')
      case 'context':
        return clickComposerControl(areaRef.current, '.context-usage-trigger')
      case 'add-dir':
        pickFolder()
        return true
      default:
        return onCommand?.(command, argument) ?? false
    }
  }
  const commandPicker = useComposerCommands({
    text, onTextChange: setText, input: textareaRef, anchor: composerRef, agent,
    commands: desktopCommands, enabled: commandPickerEnabled,
    loading: !status || status.state === 'starting', onCommand: runComposerCommand,
  })
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files]
    if (files.length === 0) return
    e.preventDefault()
    addFiles(files)
  }

  const { submitting, submit: submitDraft } = useComposerSubmission({
    enabled: submissionEnabled,
    onSend: async (override) => {
      const action = runningMessageDelivery(streaming, runningMessageAction, steerAvailable, override)
      if (!action) return false
      const draftText = text
      const draftQuotes = quotes
      const draftAttachments = attachments
      const draftAnnotations = includedAnnotations
      setText('')
      setQuotes([])
      commandPicker.close()
      setFiles({ attachments: [], attachmentNotice: null })
      const sent = await onSend(
        browserAnnotationPrompt(draftAnnotations, promptWithQuotes(draftQuotes, draftText)),
        [...draftAttachments.map(toAttachment), ...browserAnnotationAttachments(draftAnnotations).map(toAttachment)],
        action,
      )
      if (sent) onBrowserAnnotationsClear?.()
      if (!sent) {
        // A send can fail after the user has moved to a different task.
        onRememberDraft?.(previous => ({
          ...previous,
          text: combineDraftText(draftText, previous.text),
          quotes: [...draftQuotes, ...(previous.quotes ?? [])],
          attachments: mergeDrafts(previous.attachments, draftAttachments).drafts,
        }))
        setText(current => combineDraftText(draftText, current))
        setQuotes(current => [...draftQuotes, ...current])
        setFiles(current => ({
          ...current, attachments: mergeDrafts(current.attachments, draftAttachments).drafts,
        }))
      }
      return sent
    },
  })
  const { dragging, dragHandlers } = useComposerDrop({
    disabled: noAgent,
    onFiles: addFiles,
  })
  const canSend = composerCanSend({
    unavailable,
    busy: false,
    submitting,
    uploading: preparing,
    hasContent,
  })
  const submit = (override?: RunningMessageAction) => {
    if (!canSend) return
    textareaRef.current?.focus({ preventScroll: true })
    void submitDraft(override)
  }

  const placeholder = t('chat.composer.placeholder')

  const recall = async (id: string) => {
    const parts = await onRecallQueued(id)
    const draft = readPromptQuotes(parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n\n'))
    const recalled = draft.quotes.map(text => ({ id: crypto.randomUUID(), text, note: '' }))
    const files = draftsFromParts(parts, t)
    onRememberDraft?.(previous => ({
      ...previous,
      text: combineDraftText(draft.body, previous.text),
      quotes: [...recalled, ...(previous.quotes ?? [])],
      attachments: mergeDrafts(previous.attachments, files).drafts,
    }))
    setText(previous => combineDraftText(draft.body, previous))
    setQuotes(previous => [...recalled, ...previous])
    appendFiles(files)
    textareaRef.current?.focus({ preventScroll: true })
  }

  // The controls send the agent's original values.
  const modeOpt = modeOption
  const rest = (options ?? []).filter(
    (o) =>
      o !== modeOpt &&
      o.category !== 'model' &&
      o.category !== 'thought_level' &&
      o.category !== 'collaboration_mode' &&
      o.category !== 'context' &&
      !(o.category === 'model_config' && /fast/i.test(`${o.id} ${o.name}`)) &&
      o.type !== 'unknown',
  )

  const optionLabel = (option: SelectOption, value: string, name: string) => {
    if (option.category !== 'mode') return name
    return t(`start.permissions.${value}`, { defaultValue: name })
  }

  const selectEntries = (o: SelectOption, icons = false): MenuEntry[] => {
    const entries: MenuEntry[] = []
    let group: string | undefined
    for (const v of o.options) {
      if (v.group !== undefined && v.group !== group) {
        group = v.group
        entries.push({ section: group })
      }
      entries.push({
        id: o.id + ':' + v.value,
        label: optionLabel(o, v.value, v.name),
        description: v.description,
        icon: icons ? modeIcon(v.kind ?? v.value, 15) : undefined,
        checked: v.value === o.current_value,
        disabled: v.disabled,
        onSelect: v.value === o.current_value ? undefined : () => set(o.id, v.value),
      })
    }
    return entries
  }

  const restEntries: MenuEntry[] = rest.flatMap((o): MenuEntry[] => {
    if (o.type === 'select') return [{ section: o.name }, ...selectEntries(o)]
    if (o.type === 'boolean')
      return [
        { section: o.name },
        {
          id: `${o.id}:on`,
          label: t('chat.composer.on'),
          checked: o.current_value,
          onSelect: () => set(o.id, true),
        },
        {
          id: `${o.id}:off`,
          label: t('chat.composer.off'),
          checked: !o.current_value,
          onSelect: () => set(o.id, false),
        },
      ]
    return []
  })

  const hint =
    gatewayError ? localRuntimeError(gatewayError, t) :
    noAgent && preferredName ? t('chat.model.unavailableAgent', { name: preferredName }) :
    agent === 'pi' && (status?.state === 'exited' || (status?.state === 'ready' && !select('model')))
      ? t('models.piFailed') :
    accountPending && status?.state === 'exited'
      ? t(status.detail === 'DSH_ACCOUNT_REQUIRED' ? 'models.dshLogin' : 'models.dshFailed')
      : !draft && agentInfo && options === null
      ? status?.state === 'exited'
        ? t('chat.composer.agentExited', {
            name: agentInfo.name,
            detail: status.detail ? `: ${status.detail}` : '',
          })
        : t('chat.composer.startingAgent', { name: agentInfo.name })
      : null

  const addEntries: MenuEntry[] = [{
    id: 'attachments',
    label: t('conversationActions.attachFiles'),
    description: t('chat.composer.pasteAndDrop'),
    icon: <IconPaperclip size={16} />,
    onSelect: () => pickFiles(),
  }, {
    id: 'folder',
    label: t('conversationActions.attachFolder'),
    icon: <FolderPlus size={16} />,
    onSelect: pickFolder,
  }]
  if (commandPickerEnabled) addEntries.push({
    id: 'commands',
    label: t('conversationActions.commands'),
    description: t('chat.composer.fromActiveAgent'),
    icon: <SquareSlash size={16} />,
    onSelect: commandPicker.openFromAdd,
  })

  const currentMode = modeOpt?.options.find(option => option.value === modeOpt.current_value)
  const modeKind = currentMode?.kind ?? currentMode?.value
  const permissionLabel = t('start.permissionLabel')
  const modeName = modeOpt && currentMode ? optionLabel(modeOpt, currentMode.value, currentMode.name) : permissionLabel

  return (
    <div className="composer-area" ref={areaRef}>
      {commandPicker.panel}

      <QueuedMessages
        items={queuedMessages.map(item => ({
          id: item.id, text: item.text, attachmentCount: item.attachment_count, canRecall: true,
          state: item.paused ? 'paused' : undefined,
        }))}
        disabled={submitting}
        onRecall={recall}
      />
      <div
        ref={composerRef}
        className={`composer${dragging ? ' dragging' : ''}`}
        {...dragHandlers}
      >
        <QuoteDrafts quotes={quotes} onChange={setQuotes} />
        <BrowserAnnotations
          annotations={browserAnnotations}
          onUpdateNote={(id, note) => onBrowserAnnotationNote?.(id, note)}
          onRemove={id => onBrowserAnnotationRemove?.(id)}
          onSetIncluded={(id, included) => onBrowserAnnotationIncluded?.(id, included)}
        />
        {attachments.length > 0 && (
          <div className="attachments">
            {attachments.map((a) => (
              <div
                key={a.id}
                className={`attach attach-${a.type}`}
                title={a.type === 'file' ? a.path : a.name}
              >
                {a.type === 'image' ? (
                  <ImageThumbnail image={a} />
                ) : (
                  <>
                    <IconFile size={14} />
                    <span className="attach-name">{a.name}</span>
                  </>
                )}
                <button
                  type="button"
                  className="attach-remove"
                  aria-label={t('chat.composer.removeAttachment', {
                    name: a.name,
                  })}
                  onClick={() => {
                    setFiles(previous => ({
                      ...previous, attachments: previous.attachments.filter(file => file.id !== a.id),
                    }))
                    textareaRef.current?.focus({ preventScroll: true })
                  }}
                >
                  <IconClose size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachmentNotice && (
          <div className="attachment-notice" role="status">
            <IconWarning size={13} />
            <span>{attachmentNotice}</span>
            <button
              type="button"
              className="icon-btn small"
              onClick={() => setFiles(previous => ({ ...previous, attachmentNotice: null }))}
              aria-label={t('chat.composer.dismissNotice')}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}

        {imageBlocked && (
          <p className="composer-hint image-input-warning" id={imageErrorId} role="alert">
            <IconWarning size={15} aria-hidden="true" />
            {t('modelCapabilities.removeImages')}
          </p>
        )}
        <div className="composer-command-input">
          {commandPicker.overlay}
          <textarea
            {...commandPicker.inputProps}
            ref={textareaRef}
            aria-describedby={imageBlocked ? imageErrorId : undefined}
            rows={1}
            placeholder={placeholder}
            aria-label={placeholder}
            aria-keyshortcuts={steerAvailable && streaming ? 'Enter Control+Enter' : 'Enter'}
            value={text}
            onFocus={onPrepare}
            onPaste={onPaste}
            onKeyDown={(event) => {
              if (commandPicker.handleKeyDown(event)) return
              if (streaming && !commandPicker.open && composerGuideShortcut(event.nativeEvent)) {
                event.preventDefault()
                if (steerAvailable) submit('steer')
                return
              }
              if (composerShortcut(event.nativeEvent) === 'Enter') {
                event.preventDefault()
                const submission = parseCommandSubmission(text)
                if (submission) {
                  const command = findSubmittedCommand(desktopCommands, submission.name)
                  if (command?.action && runComposerCommand(command, submission.argument)) {
                    setText('')
                    commandPicker.close()
                    return
                  }
                }
                submit()
              }
            }}
          />
        </div>

        {preparing && <p className="composer-hint" role="status">{t('composerFeedback.preparing')}</p>}
        {streaming && hasContent && !preparing && !imageBlocked && (
          <p className="composer-hint" role="status">
            {unavailable ? t('start.wait') : sendLabel}
          </p>
        )}
        {hint && (
          <p
            className={`composer-hint${status?.state === 'exited' ? ' is-error' : ''}`}
            role={status?.state === 'exited' ? 'alert' : 'status'}
          >
            {hint}
            {noAgent && <button className="runtime-link" type="button" onClick={onManageAgents}>
              {t('start.manageAgents')}
            </button>}
          </p>
        )}

        <div className="composer-row" onMouseDown={event => focusComposerFromToolbar(event, textareaRef.current)}>
          <div className="composer-group">
            <Menu plain className="composer-add" triggerClassName="plus composer-add-trigger"
              trigger={<IconPlus size={18} />} entries={addEntries}
              disabled={noAgent} ariaLabel={t('chat.composer.addFilesAria')} title={t('chat.composer.addFilesAria')} />
          </div>
          <div className="composer-group">
            {streaming && (
              <button
                type="button"
                className={`send stop${cancelling ? ' is-cancelling' : ''}`}
                onClick={onCancel}
                disabled={cancelling}
                aria-busy={cancelling}
                aria-keyshortcuts="Escape"
                title={
                  cancelling
                    ? t('chat.composer.stopping')
                    : t('chat.composer.stopResponse')
                }
                aria-label={
                  cancelling
                    ? t('chat.composer.stoppingResponseAria')
                    : t('chat.composer.stopResponseAria')
                }
              >
                {cancelling ? <span className="cloud-spinner" aria-hidden="true" />
                  : <IconStop size={13} fill="currentColor" />}
              </button>
            )}
            {(!streaming || hasContent) && (
              <button
                type="button"
                className="send"
                disabled={!canSend}
                aria-busy={submitting}
                onClick={() => submit()}
                title={needsChat ? t('chat.composer.startNewChat') : sendLabel}
                aria-label={submitting ? t('composerFeedback.sending') : sendLabel}
              >
                {submitting ? <span className="cloud-spinner" aria-hidden="true" />
                  : delivery === 'queue' ? <ListPlus size={16} />
                    : delivery === 'steer' ? <CornerUpRight size={16} /> : <IconArrowUp size={18} />}
              </button>
            )}
            {streaming && hasContent && <RunningMessageMenu
              disabled={!canSend} canSteer={steerAvailable} onSend={submit}
            />}
          </div>
        </div>
      </div>
      <ComposerContextBar onPrepare={onPrepare} context={draft ? (
        <>
          {projectPicker}
          <TaskLocationPicker location="local" onChange={() => onChooseCloud(text)} disabled={submitting || preparing || !hasChat} />
          <TaskAgentPicker
            agents={agents}
            selected={agent}
            preferredName={preferredName}
            disabled={submitting || preparing || !hasChat || streaming || configuring}
            inputRef={textareaRef}
            onChoose={id => { onChooseAgent(id); commandPicker.close() }}
            onSetup={onSetupAgent}
            onManage={onManageAgents}
          />
        </>
      ) : <ComposerSessionIdentity location="local" project={projectName} agent={preferredName} />}>
        <ModelPicker
          agents={agents}
          agent={agent}
          optionsByAgent={optionsByAgent}
          statusByAgent={statusByAgent}
          hasChat={hasChat}
          busy={configuring || submitting || cancelling}
          running={streaming}
          onSetConfig={onSetConfig}
          onManage={onManageModels}
        />
        {modeOpt && (
          <Menu
            className="permission-menu"
            ariaKeyShortcuts="Meta+Shift+M Control+Shift+M"
            triggerClassName={`pill${highAccess(modeKind) ? ' pill-warn' : ''}`}
            trigger={<>{modeIcon(modeKind)}<span className="pill-label">{modeName}</span></>}
            entries={streaming && agent === 'codex'
              ? [{ section: t('start.permissionNextTurn') }, ...selectEntries(modeOpt, true)]
              : selectEntries(modeOpt, true)}
            disabled={configuring || submitting || cancelling}
            ariaLabel={currentMode ? permissionLabel + ' · ' + modeName : permissionLabel}
            title={permissionLabel}
          />
        )}
        {restEntries.length > 0 && (
          <Menu
            align="end"
            plain
            triggerClassName="composer-more"
            trigger={<IconMore size={16} />}
            entries={restEntries}
            disabled={configuring || streaming || submitting}
            ariaLabel={t('chat.composer.moreOptions')}
            title={t('chat.composer.moreOptions')}
          />
        )}
        {contextIndicator}
      </ComposerContextBar>
      {draft && (
        <TaskSuggestions
          inputRef={textareaRef}
          onBrowseKnowledge={onBrowseKnowledge}
          onPrompt={(prompt, needsFile) => {
            if (needsFile && !attachments.length) {
              pickFiles(prompt)
              return
            }
            setText(previous => appendSuggestion(previous, prompt))
            textareaRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
