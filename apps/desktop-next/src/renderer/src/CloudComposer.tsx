import {
  useEffect,
  useMemo,
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { priorityCapabilityIdsSchema } from '@linksense/shared'
import {
  ATTACH_CLASS,
  ATTACH_FILE_CLASS,
  ATTACHMENTS_CLASS,
  ATTACH_NAME_CLASS,
  ATTACH_REMOVE_CLASS,
} from './attachmentClasses'
import { useTranslation } from 'react-i18next'
import { CloudResourceChips } from './CloudResourcePicker'
import { CloudComposerAddMenu } from './CloudComposerAddMenu'
import { buildCloudResourceCommands } from './cloudCommands'
import {
  cloudResourceSelected,
  cloudTurnSelection,
  loadCloudResources,
  toggleCloudResource,
  type CloudResource,
} from './cloudResources'
import { useComposerCommands } from './ComposerCommands'
import { commandName, type DesktopCommand } from './commandPresentation'
import { ArrowUp, CornerUpRight, FileIcon, ListPlus, Square, X } from 'lucide-react'
import type { RunningMessageAction } from '../../shared/linksense'
import type { AgentId } from '../../shared/protocol'
import { CloudModelPicker } from './CloudModelPicker'
import { ComposerDragOverlay, ComposerTextInput, IconSwap } from './ComposerInput'
import type { ComposerMentionProps } from './ComposerMentions'
import { ComposerContextBar } from './ComposerContextBar'
import { QuoteDrafts } from './MessageSelection'
import { BrowserAnnotations } from './BrowserAnnotations'
import { useBrowserAnnotationFocus } from './browserAnnotationBridge'
import type { BrowserAnnotationDraft } from '../../shared/in-app-browser'
import type { DraftQuote } from './promptQuotes'
import type { CloudModelPreference } from './useCloudModelPreference'
import {
  cloudFileSize,
  type CloudAttachmentDraft,
} from './cloudAttachments'
import {
  composerCanSend,
  focusComposerFromToolbar,
  runningMessageDelivery,
  type MessageDelivery,
  usePendingAttachments,
  useComposerDrop,
  useComposerSubmission,
} from './useComposer'
import { RunningMessageMenu } from './RunningMessages'
import { PromptLibraryDialog } from './PromptLibraryDialog'
import { insertPromptTemplate } from './promptLibrary'
import './composerFeedback.css'
import { AnimatePresence, motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'
import { Button } from '@/components/ui/button'

interface Props extends ComposerMentionProps {
  agent?: AgentId | null
  agentName?: string
  inputRef?: RefObject<HTMLElement | null>
  sessionContext?: ReactNode
  contextIndicator?: ReactNode
  quotes?: DraftQuote[]
  onQuotesChange?: (quotes: DraftQuote[]) => void
  browserAnnotations?: BrowserAnnotationDraft[]
  onBrowserAnnotationNote?: (id: string, note: string) => void
  onBrowserAnnotationRemove?: (id: string) => void
  onBrowserAnnotationIncluded?: (id: string, included: boolean) => void
  draftControls?: ReactNode
  queue?: ReactNode
  models?: CloudModelPreference
  modelRequired?: boolean
  checkingModel?: boolean
  value: string
  promptHistory?: readonly string[]
  busy: boolean
  cancelling: boolean
  disabledReason: string | null
  placeholder: string
  attachments: CloudAttachmentDraft[]
  resources: CloudResource[]
  onResourcesChange: (selection: CloudResource[]) => void
  resourcePickerAvailable: boolean
  canSteer: boolean
  canQueue?: boolean
  runningMessageAction?: RunningMessageAction
  onChange: (value: string) => void
  onAddFiles: (files: File[]) => void | Promise<void>
  onRemoveAttachment: (id: string) => void | Promise<void>
  onSend: (delivery: MessageDelivery) => Promise<boolean>
  onCancel: () => void
  suggestion?: string | null
  onSuggestionDismiss?: () => void
  onSuggestionAccepted?: () => void
}

export function CloudComposer({
  agent,
  agentName,
  inputRef,
  workspace,
  mentions,
  onMentionsChange,
  sessionContext,
  contextIndicator,
  quotes,
  onQuotesChange,
  browserAnnotations = [],
  onBrowserAnnotationNote,
  onBrowserAnnotationRemove,
  onBrowserAnnotationIncluded,
  draftControls,
  queue,
  models,
  modelRequired = false,
  checkingModel = false,
  value,
  promptHistory = [],
  busy,
  cancelling,
  disabledReason,
  placeholder,
  attachments,
  resources,
  onResourcesChange,
  resourcePickerAvailable,
  canSteer,
  canQueue = false,
  runningMessageAction = 'queue',
  onChange,
  onAddFiles,
  onRemoveAttachment,
  onSend,
  onCancel,
  suggestion,
  onSuggestionDismiss,
  onSuggestionAccepted,
}: Props) {
  const { t } = useTranslation()
  const ownInput = useRef<HTMLElement>(null)
  const textareaRef = inputRef ?? ownInput
  const composerRef = useRef<HTMLDivElement>(null)
  useBrowserAnnotationFocus(textareaRef)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const disabled = disabledReason !== null
  const { pending: adding, track } = usePendingAttachments()
  const [removing, setRemoving] = useState<string[]>([])
  const preparing = adding || removing.length > 0
  const [fileError, setFileError] = useState(false)
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false)
  const uploading = preparing || attachments.some(attachment => attachment.state === 'uploading')
  const addFiles = (files: File[]) => {
    setFileError(false)
    void track(() => onAddFiles(files)).catch(() => setFileError(true))
  }
  const removeFile = async (id: string) => {
    if (removing.includes(id)) return
    setRemoving(current => [...current, id])
    setFileError(false)
    textareaRef.current?.focus({ preventScroll: true })
    try {
      await onRemoveAttachment(id)
    } catch {
      setFileError(true)
    } finally {
      setRemoving(current => current.filter(item => item !== id))
    }
  }
  const includedAnnotations = browserAnnotations.filter(annotation => annotation.included !== false)
  const hasContent = value.trim().length > 0 || attachments.length > 0 || !!quotes?.length ||
    includedAnnotations.length > 0
  const promptHistoryEnabled = attachments.length === 0 && !quotes?.length && includedAnnotations.length === 0
  const savingModel = models?.saving === true
  const steerAvailable = canSteer && includedAnnotations.length === 0 && (!!value.trim() || !!quotes?.length)
  const delivery = runningMessageDelivery(busy, runningMessageAction, steerAvailable)
  const waiting = busy && (cancelling || (!canQueue && delivery !== 'steer'))
  const allowFiles = !busy || canQueue
  const checking = resources.some(item => item.checking)
  const unavailable = checking || resources.some(item => item.unavailable)
  const canSendContent =
    !disabled &&
    !savingModel &&
    !checkingModel && !modelRequired &&
    !waiting &&
    !unavailable &&
    !uploading &&
    hasContent
  const { submitting, submit: submitDraft } = useComposerSubmission({
    enabled: canSendContent,
    onSend: override => {
      const action = runningMessageDelivery(busy, runningMessageAction, steerAvailable, override)
      return action && (action !== 'queue' || canQueue) ? onSend(action) : Promise.resolve(false)
    },
  })
  const { dragging, dragHandlers } = useComposerDrop({
    disabled: disabled || !allowFiles || submitting,
    onFiles: addFiles,
  })
  const canSend = composerCanSend({
    unavailable: disabled || unavailable || savingModel || checkingModel || modelRequired,
    busy: waiting,
    submitting,
    uploading,
    hasContent,
  })

  const submit = (override?: RunningMessageAction) => {
    if (!canSend) return
    // Restore focus on activation only. Finishing an async submit must never steal focus.
    textareaRef.current?.focus({ preventScroll: true })
    void submitDraft(override)
  }

  const acceptSuggestion = () => {
    if (!suggestion) return
    onChange(value.trim() ? `${value}\n\n${suggestion}` : suggestion)
    onSuggestionAccepted?.()
    textareaRef.current?.focus({ preventScroll: true })
  }

  const editorPlaceholder = suggestion && !value.trim() ? suggestion : placeholder

  const formSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit()
  }

  const commandPickerEnabled = resourcePickerAvailable && !disabled && (!busy || canQueue) && !submitting
  const [cloudCatalog, setCloudCatalog] = useState<CloudResource[]>([])
  const [cloudCatalogLoading, setCloudCatalogLoading] = useState(false)
  const cloudCatalogLoaded = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const { commands: cloudCommands, byName: cloudCommandResources } = useMemo(
    () => buildCloudResourceCommands(cloudCatalog, {
      skill: t('cloud.commands.skillDescription'),
      knowledge: t('cloud.commands.knowledgeDescription'),
    }),
    [cloudCatalog, t],
  )
  const runCloudCommand = (command: DesktopCommand, _argument: string): boolean => {
    if (command.action !== 'cloud-resource') return false
    const resource = cloudCommandResources.get(commandName(command))
    if (!resource) return false
    if (cloudResourceSelected(resources, resource)) return true
    const next = toggleCloudResource(resources, resource)
    if (next === resources) return false
    if (!priorityCapabilityIdsSchema.safeParse(cloudTurnSelection(next).priorityCapabilityIds).success) {
      return true
    }
    onResourcesChange(next)
    return true
  }
  const commandPicker = useComposerCommands({
    text: value,
    onTextChange: onChange,
    input: textareaRef,
    anchor: composerRef,
    commands: cloudCommands,
    agent: agent ?? null,
    enabled: commandPickerEnabled,
    loading: cloudCatalogLoading,
    labels: {
      skillsHeading: t('cloud.commands.skillsHeading'),
      commandsHeading: t('cloud.commands.knowledgeHeading'),
      allSkills: t('cloud.commands.allSkills'),
      allMatchingSkills: t('cloud.commands.allMatchingSkills'),
      allCommands: t('cloud.commands.allKnowledge'),
      allMatchingCommands: t('cloud.commands.allMatchingKnowledge'),
      empty: t('cloud.commands.empty'),
      loading: t('cloud.commands.loading'),
      aria: t('cloud.commands.aria'),
    },
    onCommand: runCloudCommand,
  })
  useEffect(() => {
    if (!commandPicker.open || !commandPickerEnabled || cloudCatalogLoaded.current) return
    cloudCatalogLoaded.current = true
    setCloudCatalogLoading(true)
    void Promise.allSettled([
      loadCloudResources('skill'),
      loadCloudResources('knowledge'),
    ]).then(results => {
      if (!mounted.current) return
      if (results.every(result => result.status === 'rejected')) cloudCatalogLoaded.current = false
      setCloudCatalog(results.flatMap(result =>
        result.status === 'fulfilled' ? result.value.items : []))
    }).finally(() => {
      if (mounted.current) setCloudCatalogLoading(false)
    })
  }, [commandPicker.open, commandPickerEnabled])
  const resourceProps = {
    selection: resources,
    disabled: disabled || !allowFiles || submitting,
    onChange: onResourcesChange,
  }
  const sendLabel = t(delivery === 'steer' ? 'runningMessages.steer'
    : delivery === 'queue' ? 'runningMessages.queue' : 'cloud.composer.sendAria')

  const composer = (
    <form
      className={`composer-area cloud-composer-area flex-none flex flex-col w-full max-w-[var(--column)] mx-auto px-[var(--workspace-gutter)] pb-3 gap-1.5 [container-name:composer-area] [container-type:inline-size] ${dragging ? ' is-dragging' : ''}`}
      onSubmit={formSubmit}
      {...dragHandlers}
    >
      {queue}
      <div ref={composerRef} className={`composer cloud-composer relative flex flex-col gap-1.5 px-3.5 py-3 border border-[var(--composer-border)] rounded-2xl bg-composer shadow-[0_2px_4px_rgba(17,19,20,0.03),0_8px_24px_rgba(17,19,20,0.04)] ${disabled ? ' is-disabled opacity-[0.62]' : ''}${dragging ? ' dragging' : ''}`}>
        <ComposerDragOverlay active={dragging && !disabled} />
        {!submitting && quotes && onQuotesChange && <QuoteDrafts quotes={quotes} onChange={onQuotesChange}
          highlightName="linksense-draft-quotes-cloud" />}
        <BrowserAnnotations
          annotations={browserAnnotations}
          onUpdateNote={(id, note) => onBrowserAnnotationNote?.(id, note)}
          onRemove={id => onBrowserAnnotationRemove?.(id)}
          onSetIncluded={(id, included) => onBrowserAnnotationIncluded?.(id, included)}
        />
        <CloudResourceChips {...resourceProps} />
        <input
          ref={fileInputRef}
          className="cloud-file-input hidden"
          type="file"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          onChange={event => {
            const files = [...(event.currentTarget.files ?? [])]
            event.currentTarget.value = ''
            if (files.length > 0 && !disabled && allowFiles && !submitting) addFiles(files)
          }}
        />
        <AnimatePresence initial={false}>
        {attachments.length > 0 && (
          <motion.div
            className={`${ATTACHMENTS_CLASS} cloud-composer-attachments`}
            aria-label={t('cloud.composer.attachmentsAria')}
            initial={{ opacity: 0, y: -2 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={motionTransition.fast}
          >
            <AnimatePresence initial={false}>
            {attachments.map(attachment => (
              <motion.span
                key={attachment.id}
                layout="position"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={motionTransition.fast}
                className={`${ATTACH_CLASS} ${ATTACH_FILE_CLASS} cloud-composer-attachment state-${attachment.state}`}
              >
                <FileIcon size={14} />
                <span className={`${ATTACH_NAME_CLASS} cloud-composer-attachment-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap`}>{attachment.name}</span>
                <span className="cloud-composer-attachment-size flex-none text-subtle text-[10px]">
                  {attachment.state === 'uploading'
                    ? t('cloud.composer.uploading')
                    : attachment.state === 'error'
                      ? t('cloud.composer.failed')
                      : cloudFileSize(attachment.size)}
                </span>
                <Button bare
                  type="button"
                  className={`${ATTACH_REMOVE_CLASS} cloud-composer-attachment-remove`}
                  aria-label={t('cloud.composer.removeAria', { name: attachment.name })}
                  disabled={submitting || attachment.state === 'uploading' || removing.includes(attachment.id)}
                  aria-busy={removing.includes(attachment.id)}
                  onClick={() => void removeFile(attachment.id)}
                >
                  {removing.includes(attachment.id)
                    ? <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                    : <X size={11} />}
                </Button>
              </motion.span>
            ))}
            </AnimatePresence>
          </motion.div>
        )}
        </AnimatePresence>
        {disabledReason && (
          <p id="cloud-composer-warning" className="composer-hint cloud-composer-warning m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">
            {disabledReason}
          </p>
        )}
        {modelRequired && (
          <p className="composer-hint cloud-composer-warning m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">{t('workspace.noModel')}</p>
        )}
        {models?.error && models.error !== 'load' && (
          <p className="composer-hint cloud-composer-warning is-error m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="alert">{t(`chat.model.${models.error}`)}</p>
        )}
        {unavailable && (
          <p className="composer-hint cloud-composer-warning m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">
            {t(checking ? 'cloud.resources.checking' : 'cloud.resources.removeUnavailable')}
          </p>
        )}
        {fileError && (
          <p className="composer-hint cloud-composer-warning is-error m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="alert">{t('start.pickFailed')}</p>
        )}
        {preparing && <p className="composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">{t('composerFeedback.preparing')}</p>}
        {busy && hasContent && !preparing && (
          <p className="composer-hint m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]" role="status">{waiting ? t('start.wait') : sendLabel}</p>
        )}
        <div className="composer-row cloud-composer-footer flex items-end justify-between gap-2 cursor-text" onMouseDown={event => focusComposerFromToolbar(event, textareaRef.current)}>
          <div className="composer-group flex items-center gap-0.5 min-w-0">
            <CloudComposerAddMenu
              disabled={disabled || submitting}
              resourceDisabled={disabled || !allowFiles || submitting}
              resourcePickerAvailable={resourcePickerAvailable}
              resources={resources}
              onResourcesChange={onResourcesChange}
              onPickFiles={() => fileInputRef.current?.click()}
              onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
            />
          </div>
          <ComposerTextInput
            inputRef={textareaRef}
            value={submitting ? '' : value}
            workspace={workspace}
            mentions={submitting ? undefined : mentions}
            onMentionsChange={onMentionsChange}
            disabled={disabled}
            readOnly={submitting}
            commandPicker={commandPicker}
            commands={cloudCommands}
            onCommand={runCloudCommand}
            placeholder={editorPlaceholder}
            ariaLabel={t('cloud.composer.messageAria')}
            ariaKeyShortcuts={busy && steerAvailable ? 'Enter Control+Enter' : 'Enter'}
            ariaDescribedBy={disabledReason ? 'cloud-composer-warning' : undefined}
            onChange={value => { if (!submitting) { onSuggestionDismiss?.(); onChange(value) } }}
            onSubmit={() => submit()}
            guideShortcutEnabled={busy}
            onGuideShortcut={() => { if (steerAvailable) submit('steer') }}
            onPasteFiles={allowFiles && !submitting ? addFiles : undefined}
            promptHistory={promptHistory}
            promptHistoryEnabled={promptHistoryEnabled}
            suggestion={suggestion && !value.trim() ? suggestion : null}
            onAcceptSuggestion={acceptSuggestion}
          />
          <div className="composer-group flex items-center gap-0.5 min-w-0 ml-auto">
            {busy && (
              <Button bare
                type="button"
                className={`send flex-none w-[30px] h-[30px] ml-[3px] rounded-full inline-flex items-center justify-center bg-accent text-accent-fg transition-[opacity,transform,background-color] duration-[120ms] enabled:hover:opacity-[0.85] stop cloud-stop${cancelling ? ' is-cancelling' : ''}`}
                aria-busy={cancelling}
                aria-keyshortcuts="Escape"
                aria-label={t(cancelling ? 'chat.composer.stoppingResponseAria' : 'cloud.composer.stopAria')}
                disabled={cancelling}
                onClick={onCancel}
              >
                <IconSwap swapKey={cancelling ? 'stopping' : 'stop'}>
                  {cancelling ? (
                    <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                  ) : (
                    <Square size={13} fill="currentColor" />
                  )}
                </IconSwap>
              </Button>
            )}
            {(!busy || hasContent) && (
              <Button bare
                type="submit"
                className="send disabled:bg-edge disabled:text-subtle flex-none w-[30px] h-[30px] ml-[3px] rounded-full inline-flex items-center justify-center bg-accent text-accent-fg transition-[opacity,transform,background-color] duration-[120ms] enabled:hover:opacity-[0.85] cloud-send"
                aria-busy={submitting}
                aria-label={submitting ? t('composerFeedback.sending') : sendLabel}
                disabled={!canSend}
              >
                <IconSwap swapKey={submitting ? 'sending' : delivery ?? 'send'}>
                  {submitting ? (
                    <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
                  ) : (
                    delivery === 'queue' ? <ListPlus size={16} />
                      : delivery === 'steer' ? <CornerUpRight size={16} /> : <ArrowUp size={18} />
                  )}
                </IconSwap>
              </Button>
            )}
            {busy && hasContent && canQueue && <RunningMessageMenu
              disabled={!canSend} canSteer={steerAvailable} onSend={submit}
            />}
          </div>
        </div>
      </div>
      <ComposerContextBar agent={agent} agentName={agentName} context={sessionContext}>
        {contextIndicator}
        {models && <CloudModelPicker models={models} disabled={disabled || submitting} />}
      </ComposerContextBar>
      {draftControls}
    </form>
  )
  return (
    <>
      {composer}
      {promptLibraryOpen && <PromptLibraryDialog
        onClose={() => setPromptLibraryOpen(false)}
        onInsert={content => {
          onSuggestionDismiss?.()
          onChange(insertPromptTemplate(value, content))
          setPromptLibraryOpen(false)
          requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
        }}
      />}
    </>
  )
}
