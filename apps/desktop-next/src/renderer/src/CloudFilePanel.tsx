import { useEffect, useId, useRef, useState } from 'react'
import { PREVIEW_PANE_CLASS, PREVIEW_TOPBAR_CLASS, WORKBENCH_DOC_ACTIONS_CLASS, WORKBENCH_DOC_NAME_CLASS, WORKBENCH_DOC_TOOLBAR_CLASS, WORKBENCH_OPEN_CLASS, WORKBENCH_PANELS_CLASS, WORKBENCH_PANEL_CLASS } from './workbenchClasses'
import { useTranslation } from 'react-i18next'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { ArtifactPreview } from '../../shared/protocol'
import { FilePreviewContent } from './FilePreviewContent'
import { PreviewFileIcon, PreviewTabs } from './PreviewTabs'
import { PreviewRevisionActions } from './PreviewRevisionActions'
import { CheckIcon, DownloadIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import { cloudFileSize } from './cloudAttachments'
import { cloudPreviewTabs, type CloudFileTab } from './cloudFileTabs'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  file: LinkSenseCloudFile
  tabs: CloudFileTab[]
  preview: ArtifactPreview | null
  loading: boolean
  error: string | null
  onHide: () => void
  onSelectTab: (key: string) => void
  onCloseTab: (key: string) => void
  onSave: () => Promise<boolean>
  onRetry: () => void
  onRequestRevision?: (request: string) => void
}

type DocumentProps = Pick<Props, 'file' | 'preview' | 'loading' | 'error' | 'onSave' | 'onRetry' | 'onRequestRevision'> & {
  id: string
  tabId: string
}

function CloudPreviewDocument({ file, preview, loading, error, onSave, onRetry, onRequestRevision, id, tabId }: DocumentProps) {
  const { t } = useTranslation()
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const actionLabel = saveState === 'saved' ? t('filePreview.saved')
    : saveState === 'error' ? t('cloud.list.retry') : t('filePreview.downloadAria')
  const dot = file.filename.lastIndexOf('.')
  const extension = dot >= 0 ? file.filename.slice(dot + 1).toLowerCase() : ''
  const mounted = useRef(false)
  const resetTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(resetTimer.current)
    }
  }, [])

  async function save() {
    if (saveState === 'saving') return
    window.clearTimeout(resetTimer.current)
    setSaveState('saving')
    let next: typeof saveState
    try {
      next = await onSave() ? 'saved' : 'idle'
    } catch {
      next = 'error'
    }
    if (!mounted.current) return
    setSaveState(next)
    if (next !== 'idle') resetTimer.current = window.setTimeout(() => setSaveState('idle'), 1_800)
  }

  return (
    <>
      <div className={WORKBENCH_DOC_TOOLBAR_CLASS}>
        <div className={WORKBENCH_DOC_NAME_CLASS}>
          <PreviewFileIcon name={file.filename} size={17} />
          <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-ink text-[13px] font-medium">{file.filename}</strong>
          <span className="flex-none max-w-[42%] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-muted text-xs tabular-nums">{cloudFileSize(file.size_bytes)}</span>
        </div>
        <div className={WORKBENCH_DOC_ACTIONS_CLASS}>
          <Button bare
            type="button"
            className={`${WORKBENCH_OPEN_CLASS} cloud-file-save${saveState === 'error' ? ' is-error' : ''}`}
            disabled={saveState === 'saving'}
            aria-label={actionLabel}
            aria-busy={saveState === 'saving'}
            onClick={() => void save()}
          >
            {saveState === 'saving' ? <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" /> :
              saveState === 'saved' ? <CheckIcon size={15} /> :
                saveState === 'error' ? <TriangleAlertIcon size={15} /> : <DownloadIcon size={15} />}
            <span className="preview-action-label" aria-live="polite">
              {saveState === 'saved' ? t('filePreview.savedTitle') : saveState === 'error' ? t('cloud.list.retry') : t('filePreview.download')}
            </span>
          </Button>
        </div>
      </div>
      <div className={WORKBENCH_PANELS_CLASS}>
        <section
          className={WORKBENCH_PANEL_CLASS}
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={tabId}
          tabIndex={0}
          aria-busy={loading}
        >
          {loading ? (
            <div className="cloud-file-panel-state m-auto flex min-w-0 max-w-full flex-col items-center gap-2 p-6 text-muted text-center [overflow-wrap:anywhere] text-[13px] [&_strong]:text-ink [&_strong]:text-[var(--desktop-ui-size)] [&_strong]:font-medium" role="status">
              <span className="cloud-spinner inline-block w-[13px] h-[13px] border-2 border-[color-mix(in_srgb,currentColor_24%,transparent)] border-t-current rounded-full" aria-hidden="true" />
              {t('filePreview.preparing')}
            </div>
          ) : error ? (
            <div className="cloud-file-panel-state m-auto flex min-w-0 max-w-full flex-col items-center gap-2 p-6 text-muted text-center [overflow-wrap:anywhere] text-[13px] [&_strong]:text-ink [&_strong]:text-[var(--desktop-ui-size)] [&_strong]:font-medium is-error" role="alert">
              <TriangleAlertIcon size={22} />
              <strong>{t('filePreview.unavailableTitle')}</strong>
              <span>{error}</span>
              <Button bare type="button" className={WORKBENCH_OPEN_CLASS} onClick={onRetry}>{t('cloud.list.retry')}</Button>
            </div>
          ) : preview && (
            <FilePreviewContent
              name={preview.name}
              extension={preview.extension || extension}
              previewUrl={preview.previewUrl}
              content={preview.content}
              workbook={preview.workbook}
              renderedHtml={preview.renderedHtml}
              truncated={preview.truncated}
              trustedArtifact={file.kind === 'artifact'}
              onOpen={() => void save()}
            />
          )}
          {preview && !loading && !error && (
            <PreviewRevisionActions name={file.filename} onRequestRevision={onRequestRevision} />
          )}
        </section>
      </div>
    </>
  )
}

export function CloudFilePanel({ file, tabs, preview, loading, error, onHide, onSelectTab, onCloseTab, onSave, onRetry, onRequestRevision }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const label = t('filePreview.cloudAria')

  return (
    <aside
      className={`cloud-file-panel ${PREVIEW_PANE_CLASS}`}
      aria-label={label}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        onHide()
      }}
    >
      <header className={PREVIEW_TOPBAR_CLASS}>
        <PreviewTabs
          id={id}
          label={t('workbench.tabsAria')}
          tabs={cloudPreviewTabs(tabs)}
          activeKey={file.id}
          manual
          onSelect={onSelectTab}
          onClose={onCloseTab}
        />
        <IconButton size="small" type="button" onClick={onHide} aria-label={t('filePreview.closeAria')}>
          <XIcon size={16} />
        </IconButton>
      </header>
      <CloudPreviewDocument
        key={file.id}
        file={file}
        preview={preview}
        loading={loading}
        error={error}
        onSave={onSave}
        onRetry={onRetry}
        onRequestRevision={onRequestRevision}
        id={id}
        tabId={`${id}-tab-${tabs.findIndex(tab => tab.key === file.id)}`}
      />
    </aside>
  )
}
