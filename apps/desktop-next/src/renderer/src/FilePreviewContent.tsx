import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Highlight, themes } from 'prism-react-renderer'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { PreviewData } from '../../shared/spreadsheet'
import { IconFile } from './icons'
import { markdownComponents, useDarkAppearance } from './MarkdownBlocks'
import { MARKDOWN_PROSE } from './markdownProse'
import { SpreadsheetPreview } from './SpreadsheetPreview'
import { codePreviewLanguage, filePreviewKind } from './filePreviewPresentation'
import { markdownUrlTransform } from './markdownUrlTransform'
import { Button } from '@/components/ui/button'

interface Props extends PreviewData {
  name: string
  extension: string
  previewUrl: string
  renderedHtml?: string
  line?: number
  column?: number
  trustedArtifact?: boolean
  onOpen: () => void
  onRetry: () => void
}

function docxDocument(content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light"><style>
    *{box-sizing:border-box}html{background:#e9e9e7}body{max-width:850px;min-height:calc(100vh - 48px);margin:24px auto;padding:64px 72px;background:#fff;color:#202124;font:15px/1.62 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 1px 5px rgba(0,0,0,.16)}
    h1,h2,h3,h4{line-height:1.25;margin:1.35em 0 .55em}p{margin:.7em 0}img{max-width:100%;height:auto}table{width:100%;border-collapse:collapse;margin:1em 0}td,th{padding:7px 9px;border:1px solid #d2d5d9;text-align:left}a{color:#0969da}pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}blockquote{margin:1em 0;padding-left:1em;border-left:3px solid #d0d7de;color:#57606a}
    @media(max-width:700px){html{background:#fff}body{margin:0;padding:28px 24px;box-shadow:none}}
  </style></head><body>${content}</body></html>`
}

function SourcePreview({
  content,
  extension,
  line,
  name,
  truncated,
}: Pick<Props, 'content' | 'extension' | 'line' | 'name' | 'truncated'>) {
  const { t } = useTranslation()
  const container = useRef<HTMLDivElement>(null)
  const dark = useDarkAppearance()
  const language = codePreviewLanguage(extension)

  useEffect(() => {
    if (!line) return
    container.current
      ?.querySelector<HTMLElement>(`[data-line="${line}"]`)
      ?.scrollIntoView({ block: 'center' })
  }, [line, name])

  return (
    <div className="workbench-content project-file-content scroll-fade-y flex-1 min-h-0 overflow-auto block bg-canvas" ref={container}>
      <Highlight theme={dark ? themes.vsDark : themes.vsLight} code={content ?? ''} language={language}>
        {({ className, style, tokens, getLineProps, getTokenProps }) => (
          <pre
            className={`${className} project-file-source min-w-max m-0 pt-3 pb-10 px-0 bg-transparent text-muted font-mono text-[12.5px] leading-[1.65] [tab-size:2]`}
            style={{ ...style, background: 'transparent' }}
            aria-label={name}
          >
            {tokens.map((tokensForLine, index) => {
              const number = index + 1
              const lineProps = getLineProps({ line: tokensForLine })
              return (
                <span
                  {...lineProps}
                  className={`${lineProps.className ?? ''} project-file-line flex min-h-5 pr-5${number === line ? ' is-target' : ''}`.trim()}
                  data-line={number}
                  key={number}
                >
                  <span className="project-file-line-number sticky left-0 w-[52px] flex-none pr-3 bg-canvas text-subtle text-right select-none" aria-hidden="true">{number}</span>
                  <span className="project-file-line-text whitespace-pre">
                    {tokensForLine.map((token, tokenIndex) => (
                      <span {...getTokenProps({ token })} key={`${number}:${tokenIndex}`} />
                    ))}
                  </span>
                </span>
              )
            })}
            {truncated && <span className="project-file-truncated block pt-4 px-5 pb-0 pl-[52px] text-subtle font-sans text-[12px]">{t('filePreview.truncated')}</span>}
          </pre>
        )}
      </Highlight>
    </div>
  )
}

type HtmlPreviewStatus = 'loading' | 'ready' | 'slow' | 'failed'

function HtmlPreview({ name, previewUrl, trustedArtifact, onRetry }: Pick<Props, 'name' | 'previewUrl' | 'trustedArtifact' | 'onRetry'>) {
  const { t } = useTranslation()
  const [{ retried, status }, setNavigation] = useState<{ retried: boolean; status: HtmlPreviewStatus }>({
    retried: false, status: 'loading',
  })
  const url = retried ? new URL('?retry=1', previewUrl).href : previewUrl

  useLayoutEffect(() => {
    // Chromium also fires iframe load for an error page. Use the native navigation result for failures.
    const unsubscribe = window.linksense.onFilePreviewNavigationFailed(url, retryable => {
      setNavigation(current => {
        if (current.retried !== retried) return current
        if (retryable && !retried) return { retried: true, status: 'loading' }
        return { retried, status: 'failed' }
      })
    })
    const timer = window.setTimeout(() => {
      setNavigation(current => current.retried === retried && current.status === 'loading'
        ? { retried, status: 'slow' } : current)
    }, 6_000)
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [retried, url])

  return (
    <div className="workbench-content file-preview-frame flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
      {status !== 'ready' && (
        <div className="flex flex-wrap items-center justify-center gap-2 p-2 text-xs text-muted">
          <span role={status === 'failed' ? 'alert' : 'status'}>
            {t(status === 'failed' ? 'filePreview.unavailableTitle' : 'filePreview.preparing')}
          </span>
          {(status === 'failed' || status === 'slow') && (
            <Button type="button" variant="ghost" onClick={onRetry}>{t('cloud.list.retry')}</Button>
          )}
        </div>
      )}
      <iframe
        key={url}
        className="min-h-0 w-full flex-1 border-0 bg-white"
        src={url}
        aria-label={name}
        hidden={status === 'failed'}
        onLoad={() => setNavigation(current => current.retried === retried && current.status !== 'failed'
          ? { retried, status: 'ready' } : current)}
        sandbox={trustedArtifact
          ? 'allow-scripts allow-forms allow-modals allow-popups allow-same-origin'
          : 'allow-same-origin'}
      />
    </div>
  )
}

export function FilePreviewContent(props: Props) {
  const { t } = useTranslation()
  const kind = filePreviewKind(props.extension, props.content !== null, Boolean(props.renderedHtml))
  const docx = useMemo(
    () => props.renderedHtml ? docxDocument(props.renderedHtml) : undefined,
    [props.renderedHtml],
  )

  if (kind === 'markdown') {
    return (
      <div className={`workbench-content workbench-markdown flex-1 min-h-0 overflow-auto pt-4 pb-8 px-[clamp(12px,4cqi,20px)] text-muted select-text ${MARKDOWN_PROSE}`}>
        <Markdown
          urlTransform={markdownUrlTransform}
          remarkPlugins={[remarkGfm]}
          components={markdownComponents}
        >
          {props.content ?? ''}
        </Markdown>
        {props.truncated && <div className="file-preview-notice mt-6 pt-3 border-t border-divider text-subtle text-xs">{t('filePreview.truncated')}</div>}
      </div>
    )
  }

  if (kind === 'html') {
    return <HtmlPreview key={props.previewUrl} {...props} />
  }

  if (kind === 'pdf') {
    return (
      <div className="workbench-content file-preview-frame flex-1 min-h-0 overflow-auto flex overflow-hidden bg-[color-mix(in_srgb,var(--text)_2%,var(--bg))]">
        <iframe className="w-full h-full border-0 bg-white" src={props.previewUrl} aria-label={props.name} />
      </div>
    )
  }

  if (kind === 'docx' && docx) {
    return (
      <div className="workbench-content file-preview-frame file-preview-docx flex-1 min-h-0 overflow-hidden flex bg-[#e9e9e7]">
        <iframe className="w-full h-full border-0 bg-white" srcDoc={docx} aria-label={props.name} sandbox="" />
      </div>
    )
  }

  if (kind === 'spreadsheet') {
    return (
      <SpreadsheetPreview
        key={props.previewUrl}
        name={props.name}
        extension={props.extension.toLowerCase()}
        content={props.content}
        workbook={props.workbook}
        truncated={props.truncated}
      />
    )
  }

  if (kind === 'image') {
    return (
      <div className="workbench-content file-preview-image flex-1 min-h-0 overflow-auto flex p-3.5 bg-[color-mix(in_srgb,var(--text)_2%,var(--bg))]">
        <img className="max-w-full max-h-full m-auto object-contain" src={props.previewUrl} alt={props.name} />
      </div>
    )
  }

  if (kind === 'source') {
    return (
      <SourcePreview
        content={props.content}
        extension={props.extension}
        line={props.line}
        name={props.name}
        truncated={props.truncated}
      />
    )
  }

  return (
    <div className="workbench-content artifact-empty flex-1 min-h-0 overflow-auto w-full">
      <IconFile size={32} />
      <strong>{t('filePreview.unavailable')}</strong>
      <span>{t('filePreview.unavailableHint')}</span>
      <Button bare type="button" onClick={props.onOpen}>{t('filePreview.openFile', { name: props.name })}</Button>
    </div>
  )
}
