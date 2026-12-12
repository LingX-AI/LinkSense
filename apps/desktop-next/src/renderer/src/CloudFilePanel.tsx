import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { ArtifactPreview } from '../../shared/protocol'
import { FilePreviewContent } from './FilePreviewContent'
import { IconCheck, IconClose, IconFile, IconWarning } from './icons'
import { cloudFileSize } from './cloudAttachments'

interface Props {
  file: LinkSenseCloudFile
  visible: boolean
  preview: ArtifactPreview | null
  loading: boolean
  error: string | null
  onClose: () => void
  onSave: () => Promise<boolean>
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : ''
}

export function CloudFilePanel({
  file,
  visible,
  preview,
  loading,
  error,
  onClose,
  onSave,
}: Props) {
  const { t } = useTranslation()
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, visible])

  const save = async () => {
    if (saveState === 'saving') return
    setSaveState('saving')
    try {
      const saved = await onSave()
      setSaveState(saved ? 'saved' : 'idle')
      if (saved) window.setTimeout(() => setSaveState('idle'), 1_800)
    } catch {
      setSaveState('error')
      window.setTimeout(() => setSaveState('idle'), 1_800)
    }
  }

  return (
    <aside className="cloud-file-panel" aria-label={t('filePreview.cloudAria')}>
      <header className="cloud-file-panel-header">
        <div className="cloud-file-panel-title">
          <span className="cloud-file-panel-icon" aria-hidden="true">
            <IconFile size={15} />
          </span>
          <div>
            <strong title={file.filename}>{file.filename}</strong>
            <span>{cloudFileSize(file.size_bytes)}</span>
          </div>
        </div>
        <div className="cloud-file-panel-actions">
          <button
            type="button"
            className={`cloud-file-save${saveState === 'error' ? ' is-error' : ''}`}
            disabled={saveState === 'saving'}
            aria-label={saveState === 'saved' ? t('filePreview.saved') : t('filePreview.downloadAria')}
            title={saveState === 'saved' ? t('filePreview.savedTitle') : t('filePreview.download')}
            onClick={() => void save()}
          >
            {saveState === 'saving' ? (
              <span className="cloud-spinner" aria-hidden="true" />
            ) : saveState === 'saved' ? (
              <IconCheck size={16} />
            ) : saveState === 'error' ? (
              <IconWarning size={16} />
            ) : (
              t('filePreview.download')
            )}
          </button>
          <button
            type="button"
            className="icon-btn no-drag"
            onClick={onClose}
            aria-label={t('filePreview.closeAria')}
            title={t('filePreview.closeTitle')}
          >
            <IconClose size={16} />
          </button>
        </div>
      </header>
      <div className="cloud-file-panel-body">
        {loading ? (
          <div className="cloud-file-panel-state" role="status">
            <span className="cloud-spinner" aria-hidden="true" />
            {t('filePreview.preparing')}
          </div>
        ) : error ? (
          <div className="cloud-file-panel-state is-error" role="alert">
            <IconWarning size={22} />
            <strong>{t('filePreview.unavailableTitle')}</strong>
            <span>{error}</span>
            <button type="button" className="cloud-secondary" onClick={() => void save()}>
              {t('filePreview.downloadAria')}
            </button>
          </div>
        ) : preview ? (
          <FilePreviewContent
            name={preview.name}
            extension={preview.extension || extensionOf(file.filename)}
            previewUrl={preview.previewUrl}
            content={preview.content}
            renderedHtml={preview.renderedHtml}
            truncated={preview.truncated}
            trustedArtifact={file.kind === 'artifact'}
            onOpen={() => void save()}
          />
        ) : null}
      </div>
    </aside>
  )
}
