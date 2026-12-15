import { conversationSchema } from '@linksense/shared'
import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

export function ChatRenameDialog({ title, onSave, onClose }: {
  title: string
  onSave: (title: string) => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(title)
  const [status, setStatus] = useState<'editing' | 'saving' | 'failed'>('editing')
  const saving = status === 'saving'
  const normalized = name.trim()

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    input.current?.focus()
    input.current?.select()
    return () => element.close()
  }, [])

  const close = () => {
    if (!saving) onClose()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving || !normalized) return
    if (normalized === title) {
      onClose()
      return
    }
    setStatus('saving')
    try {
      await onSave(normalized)
      onClose()
    } catch {
      setStatus('failed')
    }
  }

  return (
    <dialog ref={dialog} className="editor-modal chat-rename" aria-labelledby={headingId}
      onCancel={event => { event.preventDefault(); close() }}
      onClick={event => { if (event.target === event.currentTarget) close() }}>
      <form onSubmit={event => void submit(event)}>
        <header className="editor-header">
          <h2 id={headingId}>{t('nav.renameChat')}</h2>
          <button type="button" className="editor-close" aria-label={t('nav.closeRenameChat')}
            disabled={saving} onClick={close}>
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <input ref={input} className="chat-rename-input" aria-label={t('nav.chatName')}
          value={name} maxLength={conversationSchema.shape.title.maxLength ?? undefined} readOnly={saving}
          onChange={event => { setName(event.target.value); setStatus('editing') }} />
        {status === 'failed' && <p className="chat-rename-error" role="alert">{t('nav.renameChatFailed')}</p>}
        <footer className="editor-footer chat-rename-footer">
          <div className="editor-actions">
            <button type="button" className="editor-cancel chat-rename-cancel" disabled={saving} onClick={close}>
              {t('nav.cancel')}
            </button>
            <button type="submit" className="editor-save" disabled={saving || !normalized} aria-busy={saving}>
              {t(saving ? 'nav.saving' : 'nav.save')}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
