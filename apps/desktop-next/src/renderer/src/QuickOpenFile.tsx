import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Combobox } from '@base-ui/react/combobox'
import { FileCode, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectFileSearchResult } from '../../shared/protocol'

interface Props {
  taskId: string
  onSelect: (file: ProjectFileSearchResult) => void
  onClose: () => void
}

/** Codex-style Cmd/Ctrl+P quick file open: empty query lists root files, typing searches recursively. */
export function QuickOpenFile({ taskId, onSelect, onClose }: Props) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const requestSeq = useRef(0)
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ProjectFileSearchResult[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(input.trim()), 120)
    return () => window.clearTimeout(timer)
  }, [input])

  useEffect(() => {
    let cancelled = false
    const sequence = ++requestSeq.current
    setLoading(true)
    setFailed(false)
    void window.linksense.searchProjectFiles(taskId, query)
      .then(list => {
        if (cancelled || sequence !== requestSeq.current) return
        setResults(list.filter(item => !item.directory).slice(0, 80))
      })
      .catch(() => {
        if (cancelled || sequence !== requestSeq.current) return
        setResults([])
        setFailed(true)
      })
      .finally(() => {
        if (!cancelled && sequence === requestSeq.current) setLoading(false)
      })
    return () => { cancelled = true }
  }, [query, taskId])

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  const label = t('quickOpen.placeholder')
  const visibleResults = results.slice(0, 40)
  return createPortal(
    <dialog className="task-finder quick-open-file" aria-label={t('quickOpen.label')} ref={dialog}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <Combobox.Root<string> inline open autoHighlight filter={null}
        items={visibleResults.map(item => item.path)} inputValue={input}
        onInputValueChange={value => setInput(value)}
        onValueChange={value => {
          const choice = visibleResults.find(item => item.path === value)
          if (!choice) return
          onClose()
          onSelect(choice)
        }}>
        <header className="task-search">
          <span className="nav-glyph nav-search inline-block flex-none w-4 h-4 bg-current [mask:var(--nav-icon)_center/contain_no-repeat]" aria-hidden="true" />
          <Combobox.Input maxLength={500} placeholder={label} aria-label={label}
            onKeyDownCapture={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation()
              else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
            }} />
          <kbd className="ml-2 flex-none rounded border border-edge px-1.5 py-0.5 text-[10.5px] leading-4 text-subtle">Esc</kbd>
          <button type="button" className="icon-btn small" aria-label={t('chat.dismiss')} onClick={onClose}><X size={15} /></button>
        </header>
        <Combobox.List aria-label={label}>
          {visibleResults.map(item => (
            <Combobox.Item key={item.path} value={item.path}>
              <FileCode size={15} aria-hidden="true" /><bdi>{item.name}</bdi>
              <small dir="auto">{item.path}</small>
            </Combobox.Item>
          ))}
        </Combobox.List>
        {failed ? (
          <p role="alert">{t('quickOpen.empty')}</p>
        ) : loading && !visibleResults.length ? (
          <p role="status">{t('cloud.list.loading')}</p>
        ) : !visibleResults.length ? (
          <p role="status">{query ? t('quickOpen.empty') : t('quickOpen.startHint')}</p>
        ) : null}
      </Combobox.Root>
    </dialog>, document.body,
  )
}
