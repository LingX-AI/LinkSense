import { BookOpen, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  createPromptTemplate,
  promptTemplateId,
  readPromptLibrary,
  removePromptTemplate,
  savePromptTemplate,
  writePromptLibrary,
  type PromptTemplate,
} from './promptLibrary'
import './promptLibrary.css'

export function PromptLibraryDialog({ onInsert, onClose }: {
  onInsert: (content: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const headingId = useId()
  const [templates, setTemplates] = useState<PromptTemplate[]>(() => readPromptLibrary(localStorage))
  const [selectedId, setSelectedId] = useState<string | null>(() => templates[0]?.id ?? null)
  const [editing, setEditing] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const selected = templates.find(template => template.id === selectedId) ?? null
  const editingTemplate = editing && editing !== 'new'
    ? templates.find(template => template.id === editing) ?? null
    : null
  const showForm = editing === 'new' || editingTemplate !== null
  const hasTemplates = templates.length > 0
  const canSave = title.trim().length > 0 && content.trim().length > 0

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    return () => {
      if (element.open) element.close()
    }
  }, [])

  useEffect(() => {
    if (showForm) nameRef.current?.focus()
  }, [showForm])

  const store = (next: PromptTemplate[]) => {
    setTemplates(next)
    writePromptLibrary(localStorage, next)
  }
  const stopEditing = () => {
    setEditing(null)
    setTitle('')
    setContent('')
  }
  const startNew = () => {
    setTitle('')
    setContent('')
    setEditing('new')
  }
  const startEdit = () => {
    if (!selected) return
    setTitle(selected.title)
    setContent(selected.content)
    setEditing(selected.id)
  }
  const selectTemplate = (id: string) => {
    setSelectedId(id)
    stopEditing()
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    const template = createPromptTemplate({ title, content }, editing && editing !== 'new' ? editing : promptTemplateId())
    if (!template) return
    store(savePromptTemplate(templates, template))
    setSelectedId(template.id)
    stopEditing()
  }
  const remove = (id: string) => {
    const index = templates.findIndex(template => template.id === id)
    const next = removePromptTemplate(templates, id)
    store(next)
    if (selectedId === id) setSelectedId(next[Math.min(index, next.length - 1)]?.id ?? null)
    if (editing === id) stopEditing()
  }

  return createPortal(
    <dialog ref={dialog} className="prompt-library-dialog" aria-labelledby={headingId}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <header className="prompt-library-header">
        <span className="prompt-library-mark" aria-hidden="true"><BookOpen size={16} /></span>
        <div className="prompt-library-heading">
          <h2 id={headingId}>{t('promptLibrary.title')}</h2>
          <p>{t('promptLibrary.openDescription')}</p>
        </div>
        <button type="button" className="icon-btn small" aria-label={t('promptLibrary.close')}
          title={t('promptLibrary.close')} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="prompt-library-body">
        {hasTemplates && (
          <aside className="prompt-library-list-pane">
            <div className="prompt-library-list-head">
              <span>{t('promptLibrary.savedHeading')}</span>
              <span className="prompt-library-count">{templates.length}</span>
              <button type="button" className="prompt-library-add" onClick={startNew}>
                <Plus size={13} aria-hidden="true" />{t('promptLibrary.newTitle')}
              </button>
            </div>
            <div className="prompt-library-items">
              {templates.map(template => (
                <button key={template.id} type="button" className="prompt-library-item"
                  aria-current={template.id === selectedId && !showForm ? 'true' : undefined}
                  onClick={() => selectTemplate(template.id)}>
                  <span className="prompt-library-item-title">{template.title}</span>
                  <span className="prompt-library-item-preview">{template.content}</span>
                </button>
              ))}
            </div>
          </aside>
        )}
        <section className="prompt-library-pane">
          {showForm ? (
            <form className="prompt-library-form" onSubmit={save}>
              <div className="prompt-library-pane-body">
                <h3>{t(editing === 'new' ? 'promptLibrary.newTitle' : 'promptLibrary.editTitle')}</h3>
                <label className="prompt-library-field">
                  <span>{t('promptLibrary.name')}</span>
                  <input ref={nameRef} className="prompt-library-input" placeholder={t('promptLibrary.namePlaceholder')}
                    value={title} maxLength={120} onChange={event => setTitle(event.target.value)} />
                </label>
                <label className="prompt-library-field prompt-library-field-grow">
                  <span>{t('promptLibrary.content')}</span>
                  <textarea className="prompt-library-textarea" placeholder={t('promptLibrary.contentPlaceholder')}
                    value={content} onChange={event => setContent(event.target.value)} />
                </label>
              </div>
              <footer className="prompt-library-footer">
                <span className="prompt-library-spacer" />
                <button type="button" className="prompt-library-button" onClick={stopEditing}>{t('promptLibrary.cancel')}</button>
                <button type="submit" className="prompt-library-button primary" disabled={!canSave}>
                  {t(editing === 'new' ? 'promptLibrary.save' : 'promptLibrary.update')}
                </button>
              </footer>
            </form>
          ) : selected ? (
            <>
              <div className="prompt-library-pane-body prompt-library-detail">
                <h3>{selected.title}</h3>
                <pre className="prompt-library-content">{selected.content}</pre>
              </div>
              <footer className="prompt-library-footer">
                <button type="button" className="prompt-library-button danger" onClick={() => remove(selected.id)}>
                  <Trash2 size={14} aria-hidden="true" />{t('promptLibrary.delete')}
                </button>
                <span className="prompt-library-spacer" />
                <button type="button" className="prompt-library-button" onClick={startEdit}>
                  <Pencil size={13} aria-hidden="true" />{t('promptLibrary.edit')}
                </button>
                <button type="button" className="prompt-library-button primary" onClick={() => onInsert(selected.content)}>
                  {t('promptLibrary.insert')}
                </button>
              </footer>
            </>
          ) : (
            <div className="prompt-library-empty">
              <span className="prompt-library-empty-icon" aria-hidden="true"><BookOpen size={22} /></span>
              <p>{t('promptLibrary.empty')}</p>
              <button type="button" className="prompt-library-button primary" onClick={startNew}>
                <Plus size={14} aria-hidden="true" />{t('promptLibrary.newTitle')}
              </button>
            </div>
          )}
        </section>
      </div>
    </dialog>, document.body,
  )
}
