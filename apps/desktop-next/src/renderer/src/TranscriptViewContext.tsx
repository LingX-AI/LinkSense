import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { isTranscriptCycleShortcut, nextTranscriptView, readTranscriptView, writeTranscriptView, type TranscriptViewMode } from './transcriptView'

export const TranscriptViewContext = createContext<TranscriptViewMode>('normal')

export interface TranscriptViewControls {
  mode: TranscriptViewMode
  setMode: (mode: TranscriptViewMode) => void
  cycle: () => void
  notify: (message: string) => void
}

export const TranscriptViewControlsContext = createContext<TranscriptViewControls>({
  mode: 'normal',
  setMode: () => undefined,
  cycle: () => undefined,
  notify: () => undefined,
})

export function useTranscriptViewControls(): TranscriptViewControls {
  return useContext(TranscriptViewControlsContext)
}

export function TranscriptViewProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const [mode, setModeState] = useState<TranscriptViewMode>(() => readTranscriptView())
  const [notice, setNotice] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const notify = useCallback((message: string) => {
    window.clearTimeout(timer.current)
    setNotice(message)
    timer.current = window.setTimeout(() => setNotice(null), 2000)
  }, [])

  const applyMode = useCallback((next: TranscriptViewMode, announce: boolean) => {
    writeTranscriptView(next)
    setModeState(next)
    if (announce) notify(t('transcriptView.current', { name: t(`transcriptView.${next}`) }))
  }, [notify, t])

  const setMode = useCallback((next: TranscriptViewMode) => applyMode(next, false), [applyMode])
  const cycle = useCallback(() => {
    applyMode(nextTranscriptView(mode), true)
  }, [applyMode, mode])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTranscriptCycleShortcut(event)) return
      if (document.querySelector('[data-slot="dialog-content"], [role=menu], [data-popup-open]:not([data-slot="tooltip-trigger"])')) return
      event.preventDefault()
      event.stopPropagation()
      cycle()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [cycle])

  const controls = useMemo<TranscriptViewControls>(() => ({ mode, setMode, cycle, notify }), [mode, setMode, cycle, notify])
  return (
    <TranscriptViewControlsContext value={controls}>
      <TranscriptViewContext value={mode}>
        {children}
        {notice && (
          <div
            className="pointer-events-none fixed bottom-24 left-1/2 z-[80] flex -translate-x-1/2 items-center rounded-full border border-edge bg-elevated px-4 py-2 text-[12.5px] text-ink shadow-[var(--shadow)]"
            role="status"
            data-testid="transcript-status-notice"
          >
            {notice}
          </div>
        )}
      </TranscriptViewContext>
    </TranscriptViewControlsContext>
  )
}
