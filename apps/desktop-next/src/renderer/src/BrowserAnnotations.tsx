import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Image as ImageIcon, X } from 'lucide-react'
import type { BrowserAnnotationDraft } from '../../shared/in-app-browser'
import { browserAnnotationNoteLimit } from '../../shared/in-app-browser'
import { useBrowserAnnotationPageInfo } from './browserAnnotationBridge'
import './browserAnnotations.css'

export function BrowserAnnotations({
  annotations, onUpdateNote, onRemove, onSetIncluded,
}: {
  annotations: BrowserAnnotationDraft[]
  onUpdateNote: (id: string, note: string) => void
  onRemove: (id: string) => void
  onSetIncluded: (id: string, included: boolean) => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState<string | null>(null)
  const [includePageInfo, setIncludePageInfo] = useBrowserAnnotationPageInfo()
  if (!annotations.length) return null
  return (
    <div className="browser-annotations" aria-label={t('browserAnnotations.title')}>
      <label className="browser-annotation-page-info">
        <input
          type="checkbox"
          checked={includePageInfo}
          onChange={event => setIncludePageInfo(event.currentTarget.checked)}
        />
        <span>{t('browserAnnotations.includePageInfo')}</span>
      </label>
      {annotations.map(annotation => {
        const open = expanded === annotation.id
        const summary = annotation.note.trim() || annotation.label
        const screenshot = annotation.screenshot
          ? `data:${annotation.screenshot.mimeType};base64,${annotation.screenshot.data}` : null
        return (
          <div key={annotation.id} className={`browser-annotation${open ? ' is-open' : ''}`}>
            <div className="browser-annotation-row">
              <button type="button" className="browser-annotation-chip" aria-expanded={open}
                aria-label={t('browserAnnotations.expand', { number: annotation.number, label: summary })}
                onClick={() => setExpanded(open ? null : annotation.id)}>
                <span className="browser-annotation-number">{annotation.number}</span>
                {screenshot
                  ? <img className="browser-annotation-mini" src={screenshot} alt="" />
                  : <ImageIcon size={13} aria-hidden="true" />}
                <span className="browser-annotation-label" title={summary}>{summary}</span>
                {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              </button>
              <button type="button" className="icon-btn small browser-annotation-remove"
                aria-label={t('browserAnnotations.remove', { number: annotation.number, label: annotation.label })}
                title={t('browserAnnotations.remove', { number: annotation.number, label: annotation.label })}
                onClick={() => onRemove(annotation.id)}>
                <X size={12} aria-hidden="true" />
              </button>
            </div>
            {open && (
              <div className="browser-annotation-card">
                <label className="browser-annotation-include">
                  <input type="checkbox" checked={annotation.included !== false}
                    onChange={event => onSetIncluded(annotation.id, event.currentTarget.checked)} />
                  <span>{t('browserAnnotations.included')}</span>
                </label>
                {screenshot && <img className="browser-annotation-preview" src={screenshot}
                  alt={t('browserAnnotations.screenshot', { number: annotation.number })} />}
                <label className="browser-annotation-note-label">
                  <span>{t('browserAnnotations.note')}</span>
                  <textarea rows={2} maxLength={browserAnnotationNoteLimit} value={annotation.note}
                    placeholder={t('browserAnnotations.notePlaceholder')}
                    onChange={event => onUpdateNote(annotation.id, event.currentTarget.value)} />
                </label>
                {(annotation.element || annotation.selector) && (
                  <dl className="browser-annotation-meta">
                    {annotation.element && <>
                      <dt>{t('browserAnnotations.element')}</dt>
                      <dd><code>{annotation.element}</code></dd>
                    </>}
                    {annotation.selector && <>
                      <dt>{t('browserAnnotations.selector')}</dt>
                      <dd><code>{annotation.selector}</code></dd>
                    </>}
                    {annotation.context?.styles && Object.keys(annotation.context.styles).length > 0 && <>
                      <dt>{t('browserAnnotations.computedStyles')}</dt>
                      <dd title={Object.entries(annotation.context.styles).map(([name, value]) => `${name}: ${value}`).join('; ')}>
                        <code>{Object.entries(annotation.context.styles).map(([name, value]) => `${name}: ${value}`).join('; ')}</code>
                      </dd>
                    </>}
                    {annotation.context?.ancestors?.length ? <>
                      <dt>{t('browserAnnotations.ancestors')}</dt>
                      <dd title={annotation.context.ancestors.join(' ← ')}>
                        <code>{annotation.context.ancestors.join(' ← ')}</code>
                      </dd>
                    </> : null}
                    {annotation.context?.siblings?.length ? <>
                      <dt>{t('browserAnnotations.siblings')}</dt>
                      <dd title={annotation.context.siblings.join(' | ')}>
                        <code>{annotation.context.siblings.join(' | ')}</code>
                      </dd>
                    </> : null}
                  </dl>
                )}
                <p className="browser-annotation-position">
                  {t('browserAnnotations.position', {
                    x: Math.round(annotation.rect.x), y: Math.round(annotation.rect.y),
                    width: Math.round(annotation.rect.width), height: Math.round(annotation.rect.height),
                  })}
                </p>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
