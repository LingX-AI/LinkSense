import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LinkSenseWebEditor } from '../../shared/linksense'

interface Props {
  title: string
  editor: LinkSenseWebEditor
  signedIn: boolean
  onReturn(): Promise<void>
}

export function LinkSenseManagementHeading({ title, editor, signedIn, onReturn }: Props) {
  const { t } = useTranslation()
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState(false)
  const opened = useRef(false)

  useEffect(() => {
    const refreshAfterEditing = () => {
      if (!opened.current || !signedIn) return
      opened.current = false
      void onReturn()
    }
    window.addEventListener('focus', refreshAfterEditing)
    return () => window.removeEventListener('focus', refreshAfterEditing)
  }, [onReturn, signedIn])

  const open = async () => {
    if (!signedIn || opening) return
    setError(false)
    setOpening(true)
    try {
      await window.linksense.openLinkSenseEditor(editor)
      opened.current = true
    } catch {
      setError(true)
    } finally {
      setOpening(false)
    }
  }

  return (
    <>
      <div className="management-page-heading">
        <h1>{title}</h1>
        {signedIn && (
          <button type="button" className="settings-action" disabled={opening} aria-busy={opening} onClick={() => void open()}>
            {t('common.openLinkSenseEditor')}
          </button>
        )}
      </div>
      {error && <div className="settings-inline-error" role="alert">{t('common.linkSenseEditorError')}</div>}
    </>
  )
}
