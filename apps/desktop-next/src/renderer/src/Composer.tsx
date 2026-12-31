import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelProviderSummary } from '../../shared/model-providers'
import type {
  Agent,
  AgentConfigOption,
  AgentId,
  AgentStatus,
  Attachment,
  AvailableCommand,
  LocalPermissionMode,
  LocalQueuedMessage,
  Part,
} from '../../shared/protocol'
import type { RunningMessageAction } from '../../shared/linksense'
import {
  draftsFromParts,
  mergeDrafts,
  toAttachment,
  type AttachmentDraft,
} from './attachmentDrafts'
import {
  ComposerAddMenu,
  ComposerAttachments,
  ComposerDragOverlay,
  IconSwap,
  COMPOSER_PLUS_TRIGGER,
  ComposerTextInput,
  useComposerAttachments,
} from './ComposerInput'
import { Menu, PILL_CLASS, PILL_LABEL_CLASS, type MenuEntry } from './Menu'
import { cn } from '@/lib/utils'
import { ModelPicker } from './ModelPicker'
import { blocksImageInput, selectableEfforts } from './modelPresentation'
import { agentRecoveryLabels, composerAgentNotice, type AgentRecoveryAction } from './localAgentPresentation'
import { useDelayedAgentNotice } from './useDelayedAgentNotice'
import { TaskSuggestions } from './TaskWelcome'
import { TaskLocationPicker } from './ExecutionModeSwitch'
import { TaskAgentPicker } from './TaskAgentPicker'
import { ComposerContextBar, ComposerSessionIdentity } from './ComposerContextBar'
import { QuoteDrafts } from './MessageSelection'
import { BrowserAnnotations } from './BrowserAnnotations'
import {
  browserAnnotationAttachments, browserAnnotationPrompt, useBrowserAnnotationFocus,
  useBrowserAnnotationPageInfo,
} from './browserAnnotationBridge'
import type { BrowserAnnotationDraft } from '../../shared/in-app-browser'
import { promptWithQuotes, quoteCount, readPromptQuotes, type DraftQuote } from './promptQuotes'
import { appendSuggestion, localPermissionModeDiffers } from './taskStart'
import { appendRevisionRequest } from './previewRevision'
import { PromptLibraryDialog } from './PromptLibraryDialog'
import { insertPromptTemplate } from './promptLibrary'
import { combineDraftText, type MentionSpan } from './taskDrafts'
import { useDraftStorage } from './useDraftStorage'
import {
  ArrowUp as IconArrowUp, Ellipsis as IconMore, Eye, Hand as IconHand,
  CornerUpRight, ListPlus, ShieldCheck as IconShield,
  Square as IconStop, TriangleAlert as IconWarning,
} from 'lucide-react'
import { useComposerCommands } from './ComposerCommands'
import { buildDesktopCommands, type DesktopCommand } from './commandPresentation'
import {
  composerCanSend,
  focusComposerFromToolbar,
  runningMessageDelivery,
  type MessageDelivery,
  useComposerSubmission,
} from './useComposer'
import { QueuedMessages, RunningMessageMenu } from './RunningMessages'
import './composerFeedback.css'
import { Button } from '@/components/ui/button'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>

// Native modes may provide only the protocol value, without an optional kind.
function highAccess(kind: string | undefined) {
  return kind === 'full_access' || kind === 'full-access' || kind === 'bypassPermissions'
}

function modeIcon(kind: string | undefined, size = 15) {
  if (highAccess(kind)) return <IconWarning size={size} className="text-warn" />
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
  mentions?: MentionSpan[]
}

interface Props {
  taskId?: string | null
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
  onRecoverAgent: (id: AgentId, action: AgentRecoveryAction) => void
  onSetupAgent: (id: AgentId) => void
  onChooseCloud: (text: string) => void
  canSteer: boolean
  runningMessageAction: RunningMessageAction
  queuedMessages: LocalQueuedMessage[]
  promptHistory?: readonly string[]
  onRecallQueued: (id: string) => Promise<Part[]>
  incomingDraft: { text: string; revision?: boolean; append?: boolean } | null
  onReceiveDraft: () => void
  browserAnnotations?: BrowserAnnotationDraft[]
  onBrowserAnnotationNote?: (id: string, note: string) => void
  onBrowserAnnotationRemove?: (id: string) => void
  onBrowserAnnotationIncluded?: (id: string, included: boolean) => void
  onBrowserAnnotationsClear?: (sent: BrowserAnnotationDraft[]) => void
  /** Session options per agent for this task; null until that session reports them. */
  optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>>
  sharedProviders: ModelProviderSummary[]
  sharedProviderId?: string
  onChooseModelSource: (agent: AgentId, providerId: string, modelId: string) => void
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  configuring: boolean
  onSetConfig: (agent: AgentId, configId: string, value: string | boolean) => void
  commands: AvailableCommand[]
  onCommand?: (command: DesktopCommand, argument: string) => boolean
  compacting: boolean
  streaming: boolean
  activePermissionMode?: LocalPermissionMode
  cancelling: boolean
  onSend: (text: string, attachments: Attachment[], delivery: MessageDelivery) => Promise<boolean>
  onCancel: () => void
  suggestion?: string | null
  onSuggestionDismiss?: () => void
  onSuggestionAccepted?: () => void
}

export function Composer({
  taskId = null,
  draft,
  draftStorageKey,
  onPrepare,
  onChooseCloud,
  onBrowseKnowledge,
  onManageModels,
  onManageAgents,
  onRecoverAgent,
  onSetupAgent,
  canSteer,
  runningMessageAction,
  queuedMessages,
  promptHistory = [],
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
  sharedProviders, sharedProviderId, onChooseModelSource,
  statusByAgent,
  configuring,
  onSetConfig,
  commands,
  onCommand,
  compacting,
  streaming,
  activePermissionMode,
  cancelling,
  onSend,
  onCancel,
  suggestion,
  onSuggestionDismiss,
  onSuggestionAccepted,
}: Props) {
  const { t } = useTranslation()
  const [includePageInfo] = useBrowserAnnotationPageInfo()
  const [text, setText] = useState(() => savedDraft?.text ?? '')
  const [mentions, setMentions] = useState(() => savedDraft?.mentions)
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false)
  const [quotes, setQuotes] = useState(() => savedDraft?.quotes ?? [])
  const options = agent ? (optionsByAgent[agent] ?? null) : null
  const status = agent ? (statusByAgent[agent] ?? null) : null
  const set = (configId: string, value: string | boolean) => {
    if (agent) onSetConfig(agent, configId, value)
  }
  const agentInfo = agents.find((a) => a.id === agent) ?? null
  const noAgent = !agentInfo?.available
  const needsChat = !hasChat
  const composerRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLElement>(null)
  const {
    attachments,
    notice: attachmentNotice,
    preparing,
    dragging,
    dragHandlers,
    append: appendFiles,
    addFiles,
    pickFiles: pickAttachmentFiles,
    pickFolder,
    remove: removeAttachment,
    clear: clearAttachments,
    restore: restoreAttachments,
    dismissNotice,
  } = useComposerAttachments({
    initialAttachments: savedDraft?.attachments ?? [],
    initialNotice: savedDraft?.missingFiles?.length
      ? t('start.reselect', { files: savedDraft.missingFiles.join(', ') }) : null,
    dropDisabled: noAgent,
    inputRef: textareaRef,
  })
  useDraftStorage(draftStorageKey, text, attachments, draftProjectId, draftAgent, quotes, mentions)
  useBrowserAnnotationFocus(textareaRef)

  useEffect(() => {
    textareaRef.current?.focus({ preventScroll: true })
  }, [])

  useLayoutEffect(() => {
    onRememberDraft?.(() => ({ text, quotes, attachments, agent: draftAgent, mentions }))
  }, [attachments, onRememberDraft, text, draftAgent, quotes, mentions])

  useEffect(() => {
    if (!incomingQuote) return
    setQuotes(previous => previous.some(quote => quote.id === incomingQuote.id) || previous.length >= quoteCount
      ? previous : [...previous, incomingQuote])
    onReceiveQuote?.()
    textareaRef.current?.focus({ preventScroll: true })
  }, [incomingQuote, onReceiveQuote])

  useEffect(() => {
    if (!incomingDraft || (!draft && !incomingDraft.revision && !incomingDraft.append)) return
    setText(previous => incomingDraft.revision
      ? appendRevisionRequest(previous, incomingDraft.text)
      : combineDraftText(previous, incomingDraft.text))
    onReceiveDraft()
    textareaRef.current?.focus()
  }, [draft, incomingDraft, onReceiveDraft])

  const commandPickerEnabled = !noAgent && !needsChat
  const includedAnnotations = browserAnnotations.filter(annotation => annotation.included !== false)
  const promptHistoryEnabled = attachments.length === 0 && quotes.length === 0 && includedAnnotations.length === 0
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
  const hasContext = !!contextIndicator
  const desktopCommands = useMemo(() => buildDesktopCommands(commands, {
    agent, hasChat, draft, streaming,
    hasModel: !!model,
    hasEffort,
    hasPermissions: !!modeOption,
    hasContext,
  }, key => t(key)), [commands, agent, hasChat, draft, streaming, model, hasEffort, modeOption, hasContext, t])
  const imageBlocked = blocksImageInput(model, [...attachments, ...annotationAttachments])
  const modelPending = !sharedProviderId || !model || status?.state !== 'ready'
  const rawAgentNotice = useMemo(
    () => composerAgentNotice(status),
    [status?.state, status?.detail],
  )
  const agentNotice = useDelayedAgentNotice(rawAgentNotice, streaming || configuring)
  const connectionIssue = agentNotice?.kind === 'error' ? agentNotice.issue : null
  const unavailable = noAgent || modelPending || needsChat || configuring || imageBlocked || cancelling
  const steerAvailable = canSteer && !attachments.length && includedAnnotations.length === 0 &&
    (!!text.trim() || quotes.length > 0)
  const delivery = runningMessageDelivery(streaming, runningMessageAction, steerAvailable)
  const sendLabel = t(delivery === 'steer' ? 'runningMessages.steer'
    : delivery === 'queue' ? 'runningMessages.queue' : 'chat.composer.sendMessage')
  const submissionEnabled = !unavailable && hasContent && !preparing && !compacting

  const pickFiles = (suggestion?: string) => {
    void pickAttachmentFiles().then(paths => {
      if (paths.length > 0 && suggestion) setText(previous => appendSuggestion(previous, suggestion))
    })
  }
  const runComposerCommand = (command: DesktopCommand, argument: string): boolean => {
    switch (command.action) {
      case 'model':
        return openModelPicker(areaRef.current, false)
      case 'effort':
        return openModelPicker(areaRef.current, true)
      case 'permissions':
        return clickComposerControl(areaRef.current, 'button[aria-keyshortcuts~="Control+Shift+M"]')
      case 'context': {
        const button = areaRef.current?.querySelector<HTMLButtonElement>('.context-usage-trigger')
        if (!button || button.disabled || !button.getClientRects().length) return false
        // Open after the slash menu closes so its dismissal does not close the popover.
        requestAnimationFrame(() => {
          if (!button.isConnected) return
          button.focus({ preventScroll: true })
          button.click()
        })
        return true
      }
      case 'add-dir':
        void pickFolder()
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
      setMentions(undefined)
      setQuotes([])
      commandPicker.close()
      clearAttachments()
      const sent = await onSend(
        browserAnnotationPrompt(draftAnnotations, promptWithQuotes(draftQuotes, draftText), {
          includePageInfo,
        }),
        [...draftAttachments.map(toAttachment), ...browserAnnotationAttachments(draftAnnotations).map(toAttachment)],
        action,
      )
      if (sent) onBrowserAnnotationsClear?.(draftAnnotations)
      if (!sent) {
        // A send can fail after the user has moved to a different task.
        onRememberDraft?.(previous => ({
          ...previous,
          text: combineDraftText(draftText, previous.text),
          mentions,
          quotes: [...draftQuotes, ...(previous.quotes ?? [])],
          attachments: mergeDrafts(previous.attachments, draftAttachments).drafts,
        }))
        setText(current => combineDraftText(draftText, current))
        setMentions(mentions)
        setQuotes(current => [...draftQuotes, ...current])
        restoreAttachments(draftAttachments)
      }
      return sent
    },
  })
  const canSend = composerCanSend({
    unavailable,
    busy: compacting,
    submitting,
    uploading: preparing,
    hasContent,
  })
  const submit = (override?: RunningMessageAction) => {
    if (!canSend) return
    textareaRef.current?.focus({ preventScroll: true })
    void submitDraft(override)
  }

  const acceptSuggestion = () => {
    if (!suggestion) return
    setText(previous => appendSuggestion(previous, suggestion))
    onSuggestionAccepted?.()
    textareaRef.current?.focus({ preventScroll: true })
  }

  const placeholder = t('chat.composer.placeholder')
  const editorPlaceholder = suggestion && !text.trim() ? suggestion : placeholder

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
        description: icons && streaming && (v.value === 'read-only' || activePermissionMode === 'read-only')
          ? t('start.permissionNextTurn') : v.description,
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

  const missingModel = agent && status?.state === 'ready' && !model
  const idleSession = agentNotice?.kind === 'idle'
  const hint = noAgent && preferredName ? t('chat.model.unavailableAgent', { name: preferredName })
    : connectionIssue ? connectionIssue.reason ?? t(connectionIssue.messageKey)
    : !sharedProviders.length ? t('models.required')
    : missingModel ? t('models.sharedMissing')
    : idleSession ? t('settings.localProviders.connectionIdle') : null
  const hintActions: readonly AgentRecoveryAction[] = agentNotice?.issue.actions ??
    (!sharedProviders.length || missingModel ? ['models'] : [])

  const selectedMode = modeOpt?.options.find(option => option.value === modeOpt.current_value)
  const permissionLabel = t('start.permissionLabel')
  const selectedModeName = modeOpt && selectedMode ? optionLabel(modeOpt, selectedMode.value, selectedMode.name) : null
  const activeModeName = activePermissionMode ? t(`start.permissions.${activePermissionMode}`) : null
  const modeName = (streaming ? activeModeName : selectedModeName) ?? permissionLabel
  const modeKind = streaming ? activePermissionMode : selectedMode?.kind ?? selectedMode?.value
  const permissionStatus = streaming && selectedMode && selectedModeName &&
    localPermissionModeDiffers(activePermissionMode, selectedMode.value)
    ? activeModeName
      ? t('start.permissionTurnModes', { current: activeModeName, next: selectedModeName })
      : t('start.permissionPendingMode', { next: selectedModeName })
    : null

  return (
    <div className="composer-area flex-none flex flex-col w-full max-w-[var(--column)] mx-auto px-[var(--workspace-gutter)] pb-3 gap-1.5 [container-name:composer-area] [container-type:inline-size]" ref={areaRef}>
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
        className={`composer relative flex flex-col gap-1.5 px-3.5 py-3 border border-[var(--composer-border)] rounded-2xl bg-composer shadow-[0_2px_4px_rgba(17,19,20,0.03),0_8px_24px_rgba(17,19,20,0.04)] ${dragging ? ' dragging' : ''}`}
        {...dragHandlers}
      >
        <ComposerDragOverlay active={dragging} />
        <QuoteDrafts quotes={quotes} onChange={setQuotes} />
        <BrowserAnnotations
          annotations={browserAnnotations}
          onUpdateNote={(id, note) => onBrowserAnnotationNote?.(id, note)}
          onRemove={id => onBrowserAnnotationRemove?.(id)}
          onSetIncluded={(id, included) => onBrowserAnnotationIncluded?.(id, included)}
        />
        <ComposerAttachments
          attachments={attachments}
          notice={attachmentNotice}
          onRemove={removeAttachment}
          onDismissNotice={dismissNotice}
        />

        {imageBlocked && (
          <p className="composer-hint image-input-warning m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" id={imageErrorId} role="alert">
            <IconWarning size={15} aria-hidden="true" />
            {t('modelCapabilities.removeImages')}
          </p>
        )}
        {preparing && <p className="composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">{t('composerFeedback.preparing')}</p>}
        {streaming && hasContent && !preparing && !imageBlocked && (
          <p className="composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">
            {unavailable ? t('start.wait') : sendLabel}
          </p>
        )}
        {hint && (
          <p
            className={`composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere] ${connectionIssue || missingModel ? ' is-error' : ''}`}
            role={connectionIssue || missingModel ? 'alert' : 'status'}
          >
            {hint}
            {noAgent && <Button bare className="runtime-link" type="button" onClick={onManageAgents}>
              {t('start.manageAgents')}
            </Button>}
            {agent && hintActions.map(action => (
              <Button bare key={action} className="runtime-link" type="button"
                disabled={action === 'retry' && (configuring || submitting || streaming || cancelling)}
                onClick={() => onRecoverAgent(agent, action)}>
                {t(agentRecoveryLabels[action])}
              </Button>
            ))}
          </p>
        )}

        <div className="composer-row flex items-end justify-between gap-2 cursor-text" onMouseDown={event => focusComposerFromToolbar(event, textareaRef.current)}>
          <div className="composer-group flex items-center gap-0.5 min-w-0">
            <ComposerAddMenu
              className="composer-add -ms-[10px]"
              triggerClassName={`${COMPOSER_PLUS_TRIGGER} composer-add-trigger`}
              disabled={noAgent}
              commandPickerEnabled={commandPickerEnabled}
              onPickFiles={() => pickFiles()}
              onPickFolder={() => void pickFolder()}
              onOpenCommands={commandPicker.openFromAdd}
              onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
            />
          </div>
          <ComposerTextInput
            inputRef={textareaRef}
            value={text}
            onChange={value => { onSuggestionDismiss?.(); setText(value) }}
            placeholder={editorPlaceholder}
            ariaLabel={placeholder}
            ariaDescribedBy={imageBlocked ? imageErrorId : undefined}
            ariaKeyShortcuts={steerAvailable && streaming ? 'Enter Control+Enter' : 'Enter'}
            commandPicker={commandPicker}
            workspace={taskId ? { location: 'local', taskId } : null}
            mentions={mentions}
            onMentionsChange={setMentions}
            commands={desktopCommands}
            onCommand={runComposerCommand}
            onSubmit={() => submit()}
            onFocus={onPrepare}
            onPasteFiles={addFiles}
            promptHistory={promptHistory}
            promptHistoryEnabled={promptHistoryEnabled}
            suggestion={suggestion && !text.trim() ? suggestion : null}
            onAcceptSuggestion={acceptSuggestion}
            guideShortcutEnabled={streaming}
            onGuideShortcut={() => {
              if (steerAvailable) submit('steer')
            }}
          />
          <div className="composer-group flex items-center gap-0.5 min-w-0 ml-auto">
            {streaming && (
              <Button bare
                type="button"
                className={`send flex-none w-[30px] h-[30px] ml-[3px] rounded-full inline-flex items-center justify-center bg-accent text-accent-fg transition-[opacity,transform,background-color] duration-[120ms] enabled:hover:opacity-[0.85] stop${cancelling ? ' is-cancelling' : ''}`}
                onClick={onCancel}
                disabled={cancelling}
                aria-busy={cancelling}
                aria-keyshortcuts="Escape"
                aria-label={
                  cancelling
                    ? t('chat.composer.stoppingResponseAria')
                    : t('chat.composer.stopResponseAria')
                }
              >
                <IconSwap swapKey={cancelling ? 'stopping' : 'stop'}>
                  {cancelling ? <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                    : <IconStop size={13} fill="currentColor" />}
                </IconSwap>
              </Button>
            )}
            {(!streaming || hasContent) && (
              <Button bare
                type="button"
                className="send disabled:bg-edge disabled:text-subtle flex-none w-[30px] h-[30px] ml-[3px] rounded-full inline-flex items-center justify-center bg-accent text-accent-fg transition-[opacity,transform,background-color] duration-[120ms] enabled:hover:opacity-[0.85]"
                disabled={!canSend}
                aria-busy={submitting}
                onClick={() => submit()}
                aria-label={submitting ? t('composerFeedback.sending') : sendLabel}
              >
                <IconSwap swapKey={submitting ? 'sending' : delivery ?? 'send'}>
                  {submitting ? <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                    : delivery === 'queue' ? <ListPlus size={16} />
                      : delivery === 'steer' ? <CornerUpRight size={16} /> : <IconArrowUp size={18} />}
                </IconSwap>
              </Button>
            )}
            {streaming && hasContent && <RunningMessageMenu
              disabled={!canSend} canSteer={steerAvailable} onSend={submit}
            />}
          </div>
        </div>
      </div>
      {permissionStatus && <p className="composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">{permissionStatus}</p>}
      <ComposerContextBar
        agent={draft ? null : agent}
        agentName={preferredName ?? agents.find(item => item.id === agent)?.name}
        onPrepare={onPrepare}
        context={draft ? (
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
        ) : <ComposerSessionIdentity project={projectName} />}
      >
        {contextIndicator}
        <ModelPicker
          agents={agents}
          agent={agent}
          draft={draft}
          sharedProviders={sharedProviders}
          sharedProviderId={sharedProviderId}
          onChooseModelSource={onChooseModelSource}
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
            className="permission-menu flex-[0_1_auto]"
            align="end"
            ariaKeyShortcuts="Meta+Shift+M Control+Shift+M"
            triggerClassName={cn(
              PILL_CLASS,
              'px-[5px] max-w-[min(172px,31cqi)]',
              '[@container_composer-area_(max-width:700px)]:w-6 [@container_composer-area_(max-width:700px)]:gap-0 [@container_composer-area_(max-width:700px)]:px-0 [@container_composer-area_(max-width:700px)]:justify-center',
              '[@container_composer-area_(max-width:700px)]:[&_.pill-label]:hidden [@container_composer-area_(max-width:700px)]:[&_.pill-chevron]:hidden',
              highAccess(modeKind) && 'text-warn hover:not-disabled:text-warn data-[popup-open]:text-warn [&_.pill-chevron]:text-current',
            )}
            trigger={<>{modeIcon(modeKind)}<span className={PILL_LABEL_CLASS}>{modeName}</span></>}
            entries={selectEntries(modeOpt, true)}
            disabled={configuring || submitting || cancelling}
            ariaLabel={permissionLabel + (permissionStatus || selectedModeName ? ' · ' + (permissionStatus ?? modeName) : '')}
          />
        )}
        {restEntries.length > 0 && (
          <Menu
            align="end"
            plain
            triggerClassName="composer-more w-6 h-6 inline-flex items-center justify-center rounded-full text-subtle enabled:hover:text-ink enabled:hover:bg-hover data-[popup-open]:text-ink data-[popup-open]:bg-hover disabled:opacity-45"
            trigger={<IconMore size={16} />}
            entries={restEntries}
            disabled={configuring || streaming || submitting}
            ariaLabel={t('chat.composer.moreOptions')}
          />
        )}
      </ComposerContextBar>
      {draft && (
        <TaskSuggestions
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
      {promptLibraryOpen && <PromptLibraryDialog
        onClose={() => setPromptLibraryOpen(false)}
        onInsert={content => {
          onSuggestionDismiss?.()
          setText(previous => insertPromptTemplate(previous, content))
          setPromptLibraryOpen(false)
          requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
        }}
      />}
    </div>
  )
}
