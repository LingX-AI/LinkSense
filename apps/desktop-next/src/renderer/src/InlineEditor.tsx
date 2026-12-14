import { ArrowLeft, RotateCw } from 'lucide-react'
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EditorBounds } from '../../shared/inline-editor'
import type { LinkSenseWebEditor } from '../../shared/linksense'
import { normalizeLanguage } from './i18n/language'
import { readThemePreference } from './theme'

interface Props {
  target: LinkSenseWebEditor
  accountScope: string
  onBack?: () => void
  onReady?: () => void
}

function panelBounds(element: HTMLElement): EditorBounds {
  const { left, top, right, bottom } = element.getBoundingClientRect()
  const x = Math.max(0, Math.round(left))
  const y = Math.max(0, Math.round(top))
  return {
    x, y,
    width: Math.max(0, Math.round(right) - x),
    height: Math.max(0, Math.round(bottom) - y),
  }
}

export function InlineEditor({ target, accountScope, onBack, onReady }: Props) {
  const { t, i18n } = useTranslation()
  const locale = normalizeLanguage(i18n.language) ?? 'zh-CN'
  const panel = useRef<HTMLDivElement>(null)
  const [id] = useState(() => crypto.randomUUID())
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const success = useEffectEvent(() => {
    setStatus('ready')
    onReady?.()
  })
  const fail = useEffectEvent(() => {
    setStatus('failed')
  })

  // The view belongs to this panel, not the application lifetime. Keep its
  // session between adjacent account tabs and discard it when leaving settings.
  useLayoutEffect(() => {
    const api = window.linksense
    const unsubscribe = api.onInlineEditorFailed(failedId => {
      if (id === failedId) fail()
    })
    return () => {
      unsubscribe()
      void api.inlineEditor({ type: 'close', id }).catch(() => undefined)
    }
  }, [id])

  useLayoutEffect(() => {
    const element = panel.current
    if (!element) return
    let active = true
    setStatus('loading')
    let previous: EditorBounds | null = null
    const layout = () => {
      if (!active) return
      const bounds = panelBounds(element)
      if (!previous) {
        previous = bounds
        void window.linksense.inlineEditor({
          id, type: 'show', target, accountScope, locale, theme: readThemePreference(), bounds,
        }).then(() => { if (active) success() }, () => { if (active) fail() })
      } else if (previous.width !== bounds.width || previous.height !== bounds.height ||
        previous.x !== bounds.x || previous.y !== bounds.y) {
        previous = bounds
        void window.linksense.inlineEditor({ id, type: 'resize', bounds })
          .catch(() => { if (active) fail() })
      }
    }
    const observer = new ResizeObserver(layout)
    observer.observe(element)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [id, target, accountScope, attempt, locale])

  const name = typeof target === 'string' ? target : target.type
  return (
    <section className="instance-editor" data-editor-target={name} aria-busy={status === 'loading'}>
      {onBack && (
        <div className="instance-editor-toolbar">
          <button type="button" className="settings-action" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            {t('settings.editor.back')}
          </button>
        </div>
      )}
      <div className="instance-editor-viewport" ref={panel}
        tabIndex={status === 'ready' ? 0 : -1}
        aria-label={t('settings.editor.focus')} role="region"
        onFocus={event => {
          if (event.target === event.currentTarget && status === 'ready') {
            void window.linksense.inlineEditor({ type: 'focus', id }).catch(() => setStatus('failed'))
          }
        }}>
        {status === 'loading' && <div role="status">{t('common.loadingLinkSense')}</div>}
        {status === 'failed' && (
          <div className="instance-editor-error" role="alert">
            <p>{t(onBack ? 'common.linkSenseEditorError' : 'settings.editor.error')}</p>
            <button type="button" className="settings-action" onClick={() => setAttempt(value => value + 1)}>
              <RotateCw size={15} aria-hidden="true" />{t('cloud.list.retry')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
