import {
  useEffect,
  useRef,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { IconArrowUp, IconClose, IconFile, IconPaperclip, IconStop } from './icons'
import {
  cloudFileSize,
  type CloudAttachmentDraft,
} from './cloudAttachments'
import {
  composerCanSend,
  useComposerDrop,
  useComposerSubmission,
} from './useComposer'

interface Props {
  value: string
  runLocation?: ReactNode
  busy: boolean
  cancelling: boolean
  disabledReason: string | null
  placeholder: string
  attachments: CloudAttachmentDraft[]
  onChange: (value: string) => void
  onAddFiles: (files: File[]) => void
  onRemoveAttachment: (id: string) => void
  onSend: () => Promise<boolean>
  onCancel: () => void
}

export function CloudComposer({
  value,
  runLocation,
  busy,
  cancelling,
  disabledReason,
  placeholder,
  attachments,
  onChange,
  onAddFiles,
  onRemoveAttachment,
  onSend,
  onCancel,
}: Props) {
  const { t } = useTranslation()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const disabled = disabledReason !== null
  const uploading = attachments.some(attachment => attachment.state === 'uploading')
  const hasContent = value.trim().length > 0 || attachments.length > 0
  const canSendContent =
    !disabled &&
    !busy &&
    !uploading &&
    hasContent
  const { submitting, submit: submitDraft } = useComposerSubmission({
    enabled: canSendContent,
    onSend,
    onSettled: () => textareaRef.current?.focus(),
  })
  const { dragging, dragHandlers } = useComposerDrop({
    disabled: disabled || busy,
    onFiles: onAddFiles,
  })
  const canSend = composerCanSend({
    unavailable: disabled,
    busy,
    submitting,
    uploading,
    hasContent,
  })

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = '0px'
    const next = Math.min(220, Math.max(48, textarea.scrollHeight))
    textarea.style.height = `${next}px`
  }, [value])

  const submit = () => {
    void submitDraft()
  }

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    submit()
  }

  const formSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit()
  }

  return (
    <form
      className={`cloud-composer-area${dragging ? ' is-dragging' : ''}`}
      onSubmit={formSubmit}
      {...dragHandlers}
    >
      {disabledReason && (
        <div id="cloud-composer-warning" className="cloud-composer-warning" role="status">
          {disabledReason}
        </div>
      )}
      <div className={`cloud-composer${disabled ? ' is-disabled' : ''}`}>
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
            if (files.length > 0) onAddFiles(files)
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
                <IconFile size={13} />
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
                  disabled={submitting || attachment.state === 'uploading'}
                  onClick={() => onRemoveAttachment(attachment.id)}
                >
                  <IconClose size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="cloud-composer-input"
          rows={1}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={t('cloud.composer.messageAria')}
          aria-describedby={disabledReason ? 'cloud-composer-warning' : undefined}
          onChange={event => onChange(event.currentTarget.value)}
          onKeyDown={keyDown}
          onPaste={event => {
            const files = [...event.clipboardData.files]
            if (files.length === 0) return
            event.preventDefault()
            onAddFiles(files)
          }}
        />
        <div className="cloud-composer-footer">
          <button
            type="button"
            className="cloud-add-files"
            aria-label={t('cloud.composer.addFilesAria')}
            title={t('cloud.composer.addFilesTitle')}
            disabled={disabled || busy || submitting}
            onClick={() => fileInputRef.current?.click()}
          >
            <IconPaperclip size={16} />
          </button>
          {runLocation}
          <span className="cloud-composer-hint" aria-hidden="true">
            {dragging ? t('cloud.composer.dropHint') : t('cloud.composer.enterHint')}
          </span>
          <div className="cloud-composer-actions">
            {busy && (
              <button
                type="button"
                className="cloud-stop"
                aria-label={t('cloud.composer.stopAria')}
                title={t('cloud.composer.stopTitle')}
                disabled={cancelling}
                onClick={onCancel}
              >
                {cancelling ? (
                  <span className="cloud-spinner" aria-hidden="true" />
                ) : (
                  <IconStop size={15} />
                )}
              </button>
            )}
            <button
              type="submit"
              className="cloud-send"
              aria-label={t('cloud.composer.sendAria')}
              title={t('cloud.composer.sendTitle')}
              disabled={!canSend}
            >
              {submitting ? (
                <span className="cloud-spinner" aria-hidden="true" />
              ) : (
                <IconArrowUp size={17} />
              )}
            </button>
          </div>
        </div>
      </div>
    </form>
  )
}
