import { conversationSchema } from '@linksense/shared'
import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button, IconButton } from '@/components/ui/button'

export function ChatRenameDialog({ title, onSave, onClose }: {
  title: string
  onSave: (title: string) => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(title)
  const [status, setStatus] = useState<'editing' | 'saving' | 'failed'>('editing')
  const saving = status === 'saving'
  const normalized = name.trim()

  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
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
    <Dialog open onOpenChange={next => { if (!next) close() }}>
      <DialogContent
        bare
        showCloseButton={false}
        aria-labelledby={headingId}
        overlayClassName="bg-black/36"
        className="editor-modal chat-rename z-50 fixed inset-0 h-fit max-h-[calc(100vh-24px)] overflow-y-auto border border-edge rounded-[var(--r-md)] bg-elevated shadow-[0_24px_72px_rgba(0,0,0,0.44)] [animation:confirm-dialog-in_0.16s_cubic-bezier(0.2,0.8,0.2,1)] w-[min(420px,calc(100vw-20px))] p-0 m-auto text-ink"
      >
      <form className="p-4" onSubmit={event => void submit(event)}>
        <header className="editor-header flex items-center justify-between min-h-[34px]">
          <h2 className="m-0 text-[15px] leading-[22px] font-semibold" id={headingId}>{t('nav.renameChat')}</h2>
          <IconButton bare type="button" className="editor-close grid w-[30px] h-[30px] -mr-1 rounded-lg text-muted place-items-center hover:not-disabled:bg-hover hover:not-disabled:text-ink" aria-label={t('nav.closeRenameChat')}
            disabled={saving} onClick={close}>
            <X size={17} aria-hidden="true" />
          </IconButton>
        </header>
        <Input ref={input} className="chat-rename-input w-full h-[34px] mt-2 px-[10px] py-0 border border-edge rounded-[9px] outline-0 bg-[color-mix(in_srgb,var(--bg)_36%,var(--bg-elevated))] text-ink [font:inherit] text-ui select-text focus:border-[var(--text-secondary)]" aria-label={t('nav.chatName')}
          value={name} maxLength={conversationSchema.shape.title.maxLength ?? undefined} readOnly={saving}
          onChange={event => { setName(event.target.value); setStatus('editing') }} />
        {status === 'failed' && <p className="chat-rename-error m-0 mt-2 text-danger text-[13px]" role="alert">{t('nav.renameChatFailed')}</p>}
        <footer className="editor-footer chat-rename-footer flex items-center justify-between gap-[10px] justify-end mt-3">
          <div className="editor-actions flex items-center gap-2">
            <Button bare type="button" className="editor-cancel chat-rename-cancel min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium text-muted hover:not-disabled:bg-hover hover:not-disabled:text-ink min-w-[82px] border border-edge text-ink" disabled={saving} onClick={close}>
              {t('nav.cancel')}
            </Button>
            <Button bare type="submit" className="editor-save min-h-8 px-3 py-0 text-[13px] rounded-lg font-medium bg-accent text-accent-fg hover:not-disabled:opacity-[0.9] min-w-[67px]" disabled={saving || !normalized} aria-busy={saving}>
              {t(saving ? 'nav.saving' : 'nav.save')}
            </Button>
          </div>
        </footer>
      </form>
      </DialogContent>
    </Dialog>
  )
}
