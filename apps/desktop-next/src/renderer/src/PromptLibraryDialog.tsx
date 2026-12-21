import { ArrowDownLeft, BookOpen, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  contentLimit,
  createPromptTemplate,
  promptLimit,
  promptTemplateId,
  readPromptLibrary,
  removePromptTemplate,
  savePromptTemplate,
  titleLimit,
  writePromptLibrary,
  type PromptTemplate,
} from './promptLibrary'
import './promptLibrary.css'

export function PromptLibraryDialog({ onInsert, onClose }: {
  onInsert: (content: string) => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const headingId = useId()
  const [templates, setTemplates] = useState(() => readPromptLibrary())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const matches = useMemo(() => {
    const term = search.trim().toLowerCase()
    const items = templates ?? []
    return term ? items.filter(item => item.title.toLowerCase().includes(term) ||
      item.content.toLowerCase().includes(term)) : items
  }, [search, templates])
  const selected = matches.find(item => item.id === selectedId) ?? matches[0]
  const count = templates?.length ?? 0
  const full = count >= promptLimit
  const text = editing ? content : selected?.content ?? ''
  const chars = useMemo(() => [...text].length, [text])
  const titleTooLong = [...title].length > titleLimit
  const tooLong = titleTooLong || chars > contentLimit
  const canSave = !tooLong && Boolean(title.trim() && content.trim())

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    return () => element.close()
  }, [])

  useEffect(() => {
    if (editing) nameRef.current?.focus()
  }, [editing])

  function store(next: PromptTemplate[]) {
    if (!templates || !writePromptLibrary(undefined, next, templates)) {
      setSaveFailed(true)
      return false
    }
    setTemplates(next)
    setSaveFailed(false)
    return true
  }

  function resetAction() {
    setConfirming(false)
    setSaveFailed(false)
    setEditing(null)
  }

  function edit(item?: PromptTemplate) {
    resetAction()
    setTitle(item?.title ?? '')
    setContent(item?.content ?? '')
    setEditing(item?.id ?? 'new')
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!templates || !editing || !canSave) return
    const item = createPromptTemplate({ title, content }, editing === 'new' ? promptTemplateId() : editing)
    if (!item || !store(savePromptTemplate(templates, item))) return
    setSearch('')
    setSelectedId(item.id)
    resetAction()
  }

  function remove(item: PromptTemplate) {
    if (!templates || !store(removePromptTemplate(templates, item.id))) return
    const index = matches.indexOf(item)
    setSelectedId((matches[index + 1] ?? matches[index - 1])?.id ?? null)
    resetAction()
  }

  const newPrompt = (
    <button type="button" className="prompt-library-button primary prompt-library-add"
      disabled={full || Boolean(editing)} onClick={() => edit()}>
      <Plus size={15} aria-hidden="true" />{t('promptLibrary.newTitle')}
    </button>
  )
  const error = saveFailed ? t('promptLibrary.saveFailed')
    : editing && tooLong ? t('promptLibrary.tooLong', { title: titleLimit, content: contentLimit }) : null
  const counter = (
    <span className="prompt-library-counter">{t('promptLibrary.characters', {
      count: chars, total: chars.toLocaleString(i18n.language),
    })}</span>
  )
  return createPortal(
    <dialog ref={dialog} className="prompt-library-dialog" aria-labelledby={headingId}
      onCancel={event => { event.preventDefault(); if (editing || confirming) resetAction(); else onClose() }}
      onClick={event => { if (event.target === event.currentTarget && !editing && !confirming) onClose() }}>
      <header className="prompt-library-header">
        <BookOpen size={18} aria-hidden="true" />
        <h2 id={headingId}>{t('promptLibrary.title')}</h2>
        {count > 0 && newPrompt}
        <button type="button" className="icon-btn" aria-label={t('promptLibrary.close')}
          title={t('promptLibrary.close')} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="prompt-library-body">
        {count > 0 && (
          <aside className="prompt-library-list-pane" aria-label={t('promptLibrary.savedHeading')}>
            <label className="prompt-library-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" aria-label={t('promptLibrary.search')} placeholder={t('promptLibrary.search')}
                disabled={Boolean(editing)} value={search}
                onChange={event => { setSearch(event.target.value); resetAction() }} />
            </label>
            <div className="prompt-library-list-head">
              <span>{t('promptLibrary.savedHeading')}</span>
              <span>{search.trim() ? matches.length : count}</span>
            </div>
            <div className="prompt-library-items">
              {matches.map(item => (
                <button key={item.id} type="button" className="prompt-library-item"
                  aria-current={item.id === (editing ?? selected?.id) || undefined}
                  disabled={Boolean(editing)}
                  onClick={() => { setSelectedId(item.id); resetAction() }}>
                  <span className="prompt-library-item-title">{item.title}</span>
                  <span className="prompt-library-item-preview">{item.content.slice(0, 160)}</span>
                </button>
              ))}
            </div>
            {full && <p className="prompt-library-limit" role="status">{t('promptLibrary.full', { limit: promptLimit })}</p>}
          </aside>
        )}
        <section className="prompt-library-pane">
          {editing ? (
            <form className="prompt-library-form" onSubmit={save}>
              <div className="prompt-library-pane-body">
                <h3>{t(editing === 'new' ? 'promptLibrary.newTitle' : 'promptLibrary.editTitle')}</h3>
                <label className="prompt-library-field">
                  <span>{t('promptLibrary.name')}</span>
                  <input ref={nameRef} className="prompt-library-input" placeholder={t('promptLibrary.namePlaceholder')}
                    value={title} aria-invalid={titleTooLong} onChange={event => setTitle(event.target.value)} />
                </label>
                <label className="prompt-library-field prompt-library-field-grow">
                  <span>{t('promptLibrary.content')}</span>
                  <textarea className="prompt-library-textarea" placeholder={t('promptLibrary.contentPlaceholder')}
                    value={content} aria-invalid={chars > contentLimit} onChange={event => setContent(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        event.currentTarget.form?.requestSubmit()
                      }
                    }} />
                </label>
              </div>
              {error && <p className="prompt-library-error" role="alert">{error}</p>}
              <footer className="prompt-library-footer">
                {counter}
                <button type="button" className="prompt-library-button" onClick={resetAction}>{t('promptLibrary.cancel')}</button>
                <button type="submit" className="prompt-library-button primary" disabled={!canSave}>
                  {t(editing === 'new' ? 'promptLibrary.save' : 'promptLibrary.update')}
                </button>
              </footer>
            </form>
          ) : selected ? (
            <>
              <div className="prompt-library-pane-body" key={selected.id}>
                <div className="prompt-library-actions">
                  <h3>{selected.title}</h3>
                  <button type="button" className="icon-btn prompt-library-edit" onClick={() => edit(selected)}
                    aria-label={t('promptLibrary.edit')} title={t('promptLibrary.edit')}>
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                  <button type="button" className="icon-btn prompt-library-delete" onClick={() => setConfirming(true)}
                    aria-label={t('promptLibrary.delete')} title={t('promptLibrary.delete')}>
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
                <pre className="prompt-library-content">{selected.content}</pre>
              </div>
              {error && <p className="prompt-library-error" role="alert">{error}</p>}
              <footer className="prompt-library-footer">
                {confirming ? <>
                  <button type="button" className="prompt-library-button" onClick={resetAction}>{t('common.cancel')}</button>
                  <button type="button" className="prompt-library-button danger" onClick={() => remove(selected)}>
                    {t('common.confirmDelete')}
                  </button>
                </> : <>
                  {counter}
                  <button type="button" className="prompt-library-button primary" onClick={() => onInsert(selected.content)}>
                    <ArrowDownLeft size={15} aria-hidden="true" />{t('promptLibrary.insert')}
                  </button>
                </>}
              </footer>
            </>
          ) : (
            <div className="prompt-library-empty">
              {count > 0 ? <Search size={26} aria-hidden="true" /> : <BookOpen size={30} aria-hidden="true" />}
              <p role="status">{t(!templates ? 'promptLibrary.readFailed' : count ? 'promptLibrary.noMatches' : 'promptLibrary.empty')}</p>
              {templates && count === 0 && newPrompt}
            </div>
          )}
        </section>
      </div>
    </dialog>, document.body,
  )
}
