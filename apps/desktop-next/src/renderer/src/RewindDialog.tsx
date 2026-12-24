import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { GitBranch, ShieldCheck, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button, IconButton } from '@/components/ui/button'
import type { RewindMode, RewindTurnOption } from './rewindPlan'

interface Props {
  title: string
  options: RewindTurnOption[]
  priorHistoryIds: ReadonlySet<string>
  initialTargetId?: string | null
  busy: boolean
  onClose: () => void
  onConfirm: (mode: RewindMode, targetMessageId: string) => void
}

export function RewindDialog({
  title,
  options,
  priorHistoryIds,
  initialTargetId = null,
  busy,
  onClose,
  onConfirm,
}: Props) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const [targetId, setTargetId] = useState(() =>
    initialTargetId && options.some(option => option.messageId === initialTargetId)
      ? initialTargetId
      : options.at(-1)?.messageId ?? '',
  )
  const [mode, setMode] = useState<RewindMode>('before')
  const selected = options.find(option => option.messageId === targetId) ?? options[0]
  const canImportPrior = Boolean(selected && priorHistoryIds.has(selected.messageId))

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return createPortal(
    <dialog
      ref={dialog}
      aria-label={t('rewind.title')}
      className="rewind-dialog fixed inset-0 m-auto flex max-h-[84vh] w-[min(600px,92vw)] flex-col overflow-hidden rounded-[16px] border border-edge bg-elevated p-0 text-ink shadow-[var(--shadow)] backdrop:bg-[rgb(12_26_55_/_28%)]"
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
      onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={event => {
          event.preventDefault()
          if (!selected || busy) return
          onConfirm(mode, selected.messageId)
        }}
      >
        <header className="flex items-start justify-between gap-3 border-b border-edge px-5 pt-4 pb-3.5">
          <div className="min-w-0">
            <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold leading-6 text-ink">
              <GitBranch size={16} aria-hidden="true" className="flex-none text-brand" />
              <span>{t('rewind.title')}</span>
            </h2>
            <p className="mt-1 mb-0 truncate text-[12px] text-muted">{title}</p>
          </div>
          <IconButton type="button" size="small" className="flex-none" aria-label={t('chat.dismiss')} disabled={busy} onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </IconButton>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <p className="m-0 text-[12px] leading-5 text-muted">{t('rewind.subtitle')}</p>

          <div>
            <div className="mb-2 text-[12px] font-medium text-subtle">{t('rewind.pickTurn')}</div>
            <div className="flex max-h-[26vh] flex-col gap-1.5 overflow-y-auto rounded-[12px] border border-edge bg-canvas p-2">
              {options.map(option => {
                const active = option.messageId === selected?.messageId
                return (
                  <label
                    key={option.key}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-[8px] border px-3 py-2 transition-colors duration-150 ease-out ${
                      active ? 'border-brand bg-[color-mix(in_srgb,var(--brand)_9%,transparent)]' : 'border-transparent bg-transparent hover:bg-hover'
                    }`}
                  >
                    <input
                      type="radio"
                      name="rewind-target"
                      className="mt-0.5 flex-none accent-[var(--brand)]"
                      checked={active}
                      onChange={() => setTargetId(option.messageId)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2 text-[11px] text-subtle">
                        <span className="tabular-nums">#{option.userIndex}</span>
                        {option.remainingAfterUser > 0 && (
                          <span>{t('rewind.afterTurns', { total: option.remainingAfterUser })}</span>
                        )}
                      </span>
                      <span className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[13px] leading-[1.5] text-ink">
                        {option.preview}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {([
              ['before', t('rewind.modeBefore'), t('rewind.modeBeforeDesc')],
              ['after', t('rewind.modeAfter'), t('rewind.modeAfterDesc')],
            ] as const).map(([value, label, description]) => {
              const active = mode === value
              return (
                <label
                  key={value}
                  className={`flex cursor-pointer items-start gap-2 rounded-[10px] border px-3 py-2.5 transition-colors duration-150 ease-out ${
                    active ? 'border-brand bg-[color-mix(in_srgb,var(--brand)_7%,transparent)]' : 'border-edge bg-canvas hover:bg-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="rewind-mode"
                    className="mt-1 flex-none accent-[var(--brand)]"
                    checked={active}
                    onChange={() => setMode(value)}
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-ink">{label}</span>
                    <span className="mt-0.5 block text-[12px] leading-5 text-muted">{description}</span>
                  </span>
                </label>
              )
            })}
          </div>

          {mode === 'before' && (
            <div className="rounded-[10px] border border-edge bg-canvas px-3 py-2 text-[12px] leading-5 text-muted" role="status">
              {canImportPrior ? t('rewind.prefillNote') : t('rewind.firstTurnNote')}
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-edge px-5 py-3">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-subtle">
            <ShieldCheck size={14} aria-hidden="true" className="text-brand" />
            {t('rewind.codeSafeNote')}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" disabled={busy} onClick={onClose}>{t('rewind.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!selected || busy}>
              {busy ? t('rewind.creating') : t('rewind.confirm')}
            </Button>
          </div>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
