import { useEffect, useId, useRef, useState } from 'react'
import { PREVIEW_PANE_CLASS, PREVIEW_TOPBAR_CLASS, WORKBENCH_DOC_ACTIONS_CLASS, WORKBENCH_DOC_NAME_CLASS, WORKBENCH_DOC_TOOLBAR_CLASS, WORKBENCH_OPEN_CLASS, WORKBENCH_PANELS_CLASS, WORKBENCH_PANEL_CLASS } from './workbenchClasses'
import { useTranslation } from 'react-i18next'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { ArtifactPreview, Message } from '../../shared/protocol'
import { ChangeReviewTab } from './ChangeReview'
import { FilePreviewContent } from './FilePreviewContent'
import { PreviewFileIcon, PreviewTabs } from './PreviewTabs'
import { PreviewRevisionActions } from './PreviewRevisionActions'
import { CheckIcon, DownloadIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import { cloudFileSize } from './cloudAttachments'
import { cloudPreviewTabs, type CloudPreviewTab } from './cloudFileTabs'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  active: CloudPreviewTab
  tabs: CloudPreviewTab[]
  messages: Message[]
  reviewScope?: string
  hidden: boolean
  preview: ArtifactPreview | null
  loading: boolean
  error: string | null
  onHide: () => void
  onSelectTab: (key: string) => void
  onCloseTab: (key: string) => void
  onSave: (file: LinkSenseCloudFile) => Promise<boolean>
  onRetry: (file: LinkSenseCloudFile) => void
  onRequestRevision?: (request: string) => void
  onAddReview?: (request: string) => void
}

type DocumentProps = Pick<Props, 'preview' | 'loading' | 'error' | 'onSave' | 'onRetry' | 'onRequestRevision'> & {
  file: LinkSenseCloudFile
}

function CloudPreviewDocument({ file, preview, loading, error, onSave, onRetry, onRequestRevision }: DocumentProps) {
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
      next = await onSave(file) ? 'saved' : 'idle'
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
          <Button bare type="button" className={WORKBENCH_OPEN_CLASS} onClick={() => onRetry(file)}>{t('cloud.list.retry')}</Button>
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
          onRetry={() => onRetry(file)}
        />
      )}
      {preview && !loading && !error && (
        <PreviewRevisionActions name={file.filename} onRequestRevision={onRequestRevision} />
      )}
    </>
  )
}

export function CloudFilePanel({
  active, tabs, messages, reviewScope, hidden, preview, loading, error, onHide, onSelectTab, onCloseTab, onSave, onRetry,
  onRequestRevision, onAddReview,
}: Props) {
  const { t } = useTranslation()
  const id = useId()
  const label = t('filePreview.cloudAria')

  return (
    <aside
      className={`cloud-file-panel ${PREVIEW_PANE_CLASS}${'file' in active ? '' : ' change-workbench'}`}
      aria-label={label}
      hidden={hidden}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        onHide()
      }}
    >
      <header className={`workbench-header ${PREVIEW_TOPBAR_CLASS}`}>
        <PreviewTabs
          id={id}
          label={t('workbench.tabsAria')}
          tabs={cloudPreviewTabs(tabs)}
          activeKey={active.key}
          manual
          onSelect={onSelectTab}
          onClose={onCloseTab}
        />
        <IconButton size="small" type="button" onClick={onHide} aria-label={t('filePreview.closeAria')}>
          <XIcon size={16} />
        </IconButton>
      </header>
      <div className={WORKBENCH_PANELS_CLASS}>
        {tabs.map((tab, index) => {
          const selected = tab.key === active.key
          if ('file' in tab && (!selected || hidden)) return null
          return (
            <section key={tab.key} className={WORKBENCH_PANEL_CLASS} role="tabpanel" hidden={!selected}
              id={selected ? `${id}-panel` : undefined} aria-labelledby={`${id}-tab-${index}`}
              tabIndex={selected ? 0 : undefined} aria-busy={'file' in tab ? loading : undefined}>
              {'file' in tab
                ? <CloudPreviewDocument file={tab.file} preview={preview} loading={loading} error={error}
                    onSave={onSave} onRetry={onRetry} onRequestRevision={onRequestRevision} />
                : <ChangeReviewTab tab={tab} messages={messages} source="cloud" reviewScope={reviewScope}
                    onAddReview={onAddReview} />}
            </section>
          )
        })}
      </div>
    </aside>
  )
}
