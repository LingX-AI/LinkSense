import {
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import { CloudResourceChips, CloudResourcePicker } from './CloudResourcePicker'
import type { CloudResource } from './cloudResources'
import { ArrowUp, BookOpen, CornerUpRight, FileIcon, ListPlus, Paperclip, Square, X } from 'lucide-react'
import type { RunningMessageAction } from '../../shared/linksense'
import type { AgentId } from '../../shared/protocol'
import { CloudModelPicker } from './CloudModelPicker'
import { ComposerTextInput } from './ComposerInput'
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
  skillsAvailable?: boolean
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
  skillsAvailable = true,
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
  const unavailable = checking || resources.some(item =>
    item.unavailable || (!skillsAvailable && item.kind === 'skill'))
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

  const editorPlaceholder = suggestion && !value.trim()
    ? t('chat.nextStepSuggestion.placeholder', {
        label: t('chat.nextStepSuggestion.label'),
        suggestion,
        key: t('chat.nextStepSuggestion.key'),
      })
    : placeholder

  const formSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit()
  }

  const resourceProps = {
    selection: resources,
    skillsAvailable,
    disabled: disabled || !allowFiles || submitting,
    onChange: onResourcesChange,
  }
  const sendLabel = t(delivery === 'steer' ? 'runningMessages.steer'
    : delivery === 'queue' ? 'runningMessages.queue' : 'cloud.composer.sendAria')

  return (
    <form
      className={`cloud-composer-area${dragging ? ' is-dragging' : ''}`}
      onSubmit={formSubmit}
      {...dragHandlers}
    >
      {queue}
      {disabledReason && (
        <div id="cloud-composer-warning" className="cloud-composer-warning" role="status">
          {disabledReason}
        </div>
      )}
      {modelRequired && <div className="cloud-composer-warning" role="status">{t('workspace.noModel')}</div>}
      {models?.error && models.error !== 'load' && (
        <div className="cloud-composer-warning" role="alert">{t(`chat.model.${models.error}`)}</div>
      )}
      {unavailable && (
        <div className="cloud-composer-warning" role="status">
          {t(checking ? 'cloud.resources.checking' : 'cloud.resources.removeUnavailable')}
        </div>
      )}
      {fileError && <div className="cloud-composer-warning" role="alert">{t('start.pickFailed')}</div>}
      <div className={`cloud-composer${disabled ? ' is-disabled' : ''}`}>
        {quotes && onQuotesChange && <QuoteDrafts quotes={quotes} onChange={onQuotesChange}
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
          className="cloud-file-input"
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
        {attachments.length > 0 && (
          <div className="cloud-composer-attachments" aria-label={t('cloud.composer.attachmentsAria')}>
            {attachments.map(attachment => (
              <span
                key={attachment.id}
                className={`cloud-composer-attachment state-${attachment.state}`}
                title={attachment.path ?? attachment.name}
              >
                <FileIcon size={13} />
                <span className="cloud-composer-attachment-name">{attachment.name}</span>
                <span className="cloud-composer-attachment-size">
                  {attachment.state === 'uploading'
                    ? t('cloud.composer.uploading')
                    : attachment.state === 'error'
                      ? t('cloud.composer.failed')
                      : cloudFileSize(attachment.size)}
                </span>
                <button
                  type="button"
                  className="cloud-composer-attachment-remove"
                  aria-label={t('cloud.composer.removeAria', { name: attachment.name })}
                  title={t('cloud.composer.removeTitle')}
                  disabled={submitting || attachment.state === 'uploading' || removing.includes(attachment.id)}
                  aria-busy={removing.includes(attachment.id)}
                  onClick={() => void removeFile(attachment.id)}
                >
                  {removing.includes(attachment.id)
                    ? <span className="cloud-spinner" aria-hidden="true" />
                    : <X size={11} />}
                </button>
              </span>
            ))}
          </div>
        )}
        {preparing && <p className="composer-hint" role="status">{t('composerFeedback.preparing')}</p>}
        {busy && hasContent && !preparing && (
          <p className="composer-hint" role="status">{waiting ? t('start.wait') : sendLabel}</p>
        )}
        <div className="cloud-composer-footer" onMouseDown={event => focusComposerFromToolbar(event, textareaRef.current)}>
          <button
            type="button"
            className="cloud-add-files"
            aria-label={t('cloud.composer.addFilesAria')}
            title={t('cloud.composer.addFilesTitle')}
            disabled={disabled || !allowFiles || submitting}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={16} />
          </button>
          <button
            type="button"
            className="cloud-add-files"
            aria-label={t('promptLibrary.open')}
            title={t('promptLibrary.open')}
            disabled={disabled || submitting}
            onClick={() => setPromptLibraryOpen(true)}
          >
            <BookOpen size={16} />
          </button>
          {resourcePickerAvailable && <CloudResourcePicker key={skillsAvailable ? 'all' : 'knowledge'} {...resourceProps} />}
          <ComposerTextInput
            inputRef={textareaRef}
            value={value}
            workspace={workspace}
            mentions={mentions}
            onMentionsChange={onMentionsChange}
            disabled={disabled}
            placeholder={editorPlaceholder}
            ariaLabel={t('cloud.composer.messageAria')}
            ariaKeyShortcuts={busy && steerAvailable ? 'Enter Control+Enter' : 'Enter'}
            ariaDescribedBy={disabledReason ? 'cloud-composer-warning' : undefined}
            onChange={value => { onSuggestionDismiss?.(); onChange(value) }}
            onSubmit={() => submit()}
            guideShortcutEnabled={busy}
            onGuideShortcut={() => { if (steerAvailable) submit('steer') }}
            onPasteFiles={allowFiles && !submitting ? addFiles : undefined}
            promptHistory={promptHistory}
            promptHistoryEnabled={promptHistoryEnabled}
            suggestion={suggestion && !value.trim() ? suggestion : null}
            onAcceptSuggestion={acceptSuggestion}
          />
          {dragging && (
            <span className="cloud-composer-hint" aria-hidden="true">
              {t('cloud.composer.dropHint')}
            </span>
          )}
          <div className="cloud-composer-actions">
            {busy && (
              <button
                type="button"
                className="cloud-stop"
                aria-busy={cancelling}
                aria-keyshortcuts="Escape"
                aria-label={t(cancelling ? 'chat.composer.stoppingResponseAria' : 'cloud.composer.stopAria')}
                title={t('cloud.composer.stopTitle')}
                disabled={cancelling}
                onClick={onCancel}
              >
                {cancelling ? (
                  <span className="cloud-spinner" aria-hidden="true" />
                ) : (
                  <Square size={13} fill="currentColor" />
                )}
              </button>
            )}
            {(!busy || hasContent) && (
              <button
                type="submit"
                className="cloud-send"
                aria-busy={submitting}
                aria-label={submitting ? t('composerFeedback.sending') : sendLabel}
                title={sendLabel}
                disabled={!canSend}
              >
                {submitting ? (
                  <span className="cloud-spinner" aria-hidden="true" />
                ) : (
                  delivery === 'queue' ? <ListPlus size={16} />
                    : delivery === 'steer' ? <CornerUpRight size={16} /> : <ArrowUp size={18} />
                )}
              </button>
            )}
            {busy && hasContent && canQueue && <RunningMessageMenu
              disabled={!canSend} canSteer={steerAvailable} onSend={submit}
            />}
          </div>
        </div>
      </div>
      {(sessionContext || models) && (
        <ComposerContextBar agent={agent} agentName={agentName} context={sessionContext}>
          {contextIndicator}
          {models && <CloudModelPicker models={models} disabled={disabled || submitting} />}
        </ComposerContextBar>
      )}
      {draftControls}
      {promptLibraryOpen && <PromptLibraryDialog
        onClose={() => setPromptLibraryOpen(false)}
        onInsert={content => {
          onSuggestionDismiss?.()
          onChange(insertPromptTemplate(value, content))
          setPromptLibraryOpen(false)
          requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }))
        }}
      />}
    </form>
  )
}
