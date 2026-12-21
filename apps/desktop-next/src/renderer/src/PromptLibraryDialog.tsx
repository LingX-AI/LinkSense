import { Pencil, Trash2, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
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
  const [editingId, setEditingId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    nameRef.current?.focus()
    return () => {
      if (element.open) element.close()
    }
  }, [])

  const store = (next: PromptTemplate[]) => {
    setTemplates(next)
    writePromptLibrary(localStorage, next)
  }
  const resetForm = () => {
    setEditingId(null)
    setTitle('')
    setContent('')
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    const template = createPromptTemplate({ title, content }, editingId ?? promptTemplateId())
    if (!template) return
    store(savePromptTemplate(templates, template))
    resetForm()
  }
  const edit = (template: PromptTemplate) => {
    setEditingId(template.id)
    setTitle(template.title)
    setContent(template.content)
    nameRef.current?.focus()
  }
  const remove = (id: string) => {
    store(removePromptTemplate(templates, id))
    if (editingId === id) resetForm()
  }

  return createPortal(
    <dialog ref={dialog} className="prompt-library-dialog" aria-labelledby={headingId}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <header className="prompt-library-header">
        <h2 id={headingId}>{t('promptLibrary.title')}</h2>
        <button type="button" className="icon-btn small" aria-label={t('promptLibrary.close')}
          title={t('promptLibrary.close')} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="prompt-library-body">
        <div className="prompt-library-list">
          {templates.length === 0 && <p className="prompt-library-empty">{t('promptLibrary.empty')}</p>}
          {templates.map(template => (
            <article key={template.id} className="prompt-library-item"
              data-editing={template.id === editingId || undefined}>
              <div className="prompt-library-item-head">
                <span className="prompt-library-item-title" title={template.title}>{template.title}</span>
                <div className="prompt-library-item-actions">
                  <button type="button" className="prompt-library-insert" onClick={() => onInsert(template.content)}>
                    {t('promptLibrary.insert')}
                  </button>
                  <button type="button" className="icon-btn small" aria-label={t('promptLibrary.edit')}
                    title={t('promptLibrary.edit')} onClick={() => edit(template)}>
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                  <button type="button" className="icon-btn small" aria-label={t('promptLibrary.delete')}
                    title={t('promptLibrary.delete')} onClick={() => remove(template.id)}>
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p className="prompt-library-item-preview">{template.content}</p>
            </article>
          ))}
        </div>
        <form className="prompt-library-form" onSubmit={save}>
          <h3>{t(editingId ? 'promptLibrary.editTitle' : 'promptLibrary.newTitle')}</h3>
          <input ref={nameRef} className="prompt-library-input" aria-label={t('promptLibrary.name')}
            placeholder={t('promptLibrary.namePlaceholder')} value={title} maxLength={120}
            onChange={event => setTitle(event.target.value)} />
          <textarea className="prompt-library-textarea" aria-label={t('promptLibrary.content')}
            placeholder={t('promptLibrary.contentPlaceholder')} value={content}
            onChange={event => setContent(event.target.value)} />
          <div className="prompt-library-form-actions">
            {editingId && <button type="button" className="prompt-library-cancel" onClick={resetForm}>
              {t('promptLibrary.cancel')}
            </button>}
            <button type="submit" className="prompt-library-save" disabled={!title.trim() || !content.trim()}>
              {t(editingId ? 'promptLibrary.update' : 'promptLibrary.save')}
            </button>
          </div>
        </form>
      </div>
    </dialog>, document.body,
  )
}
