import { ArrowsOutSimpleIcon as ArrowsOutSimple } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple'
import { CodeIcon as Code } from '@phosphor-icons/react/dist/csr/Code'
import { DownloadSimpleIcon as DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple'
import {
  createContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useContext,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { Components } from 'react-markdown'
import { interactiveHtmlPreviewSandbox } from '@linksense/shared'
import { IconCheck, IconClose, IconCopy, IconWarning } from './icons'
import {
  diagramOverflows,
  diagramViewBoxSize,
  draggedScrollPosition,
  inlineDiagramStyle,
} from './diagramPresentation'
import { codeBlockPresentation, type CodeBlockPresentation } from './markdownPresentation'
import { tableClipboardHtml, tableClipboardText, tableCsvText, tableRowsFromElement } from './tablePresentation'
import type { ProjectFileReference, ResolvedProjectFile } from '../../shared/protocol'
import { inlineFileReference, markdownFileReference } from './fileReferencePresentation'
import { useOnceInView } from './useOnceInView'
import { RichOutput, RichOutputProvider } from './RichOutput'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { PublicKnowledgeCitation } from '@linksense/shared'
import type { CitationForMarkdown } from './knowledgeCitationMarkdown'

const KnowledgeCitationContext = createContext<{ render: ((number: number) => ReactNode) | null; citations: readonly CitationForMarkdown[] }>({ render: null, citations: [] })

export function KnowledgeCitationProvider({
  renderCitation,
  citations = [],
  children,
}: {
  renderCitation?: (number: number) => ReactNode
  citations?: readonly CitationForMarkdown[]
  children: ReactNode
}) {
  const value = useMemo(() => ({ render: renderCitation ?? null, citations }), [citations, renderCitation])
  return <KnowledgeCitationContext.Provider value={value}>{children}</KnowledgeCitationContext.Provider>
}

export function useKnowledgeCitationNumbers(): ReadonlySet<number> {
  return new Set(useContext(KnowledgeCitationContext).citations.map(citation => citation.citation_no))
}

export function useKnowledgeCitations(): readonly CitationForMarkdown[] {
  return useContext(KnowledgeCitationContext).citations
}

export { knowledgeCitationRemarkPlugin, remarkKnowledgeCitations } from './knowledgeCitationMarkdown'

interface ProjectFileReferenceContextValue {
  taskId: string
  onOpen: (reference: ProjectFileReference) => void
}

const ProjectFileReferenceContext = createContext<ProjectFileReferenceContextValue | null>(null)

export function useProjectFileReference(taskId: string) {
  const context = useContext(ProjectFileReferenceContext)
  return context?.taskId === taskId ? context : null
}

export function InlineFileButton({ path, onOpen, children }: {
  path: string
  onOpen: () => void
  children: ReactNode
}) {
  return <button type="button" className="md-inline-file [background:var(--ls-prose-code-bg,var(--bg-code))]" title={path} onClick={onOpen}>{children}</button>
}

export function ProjectFileReferenceProvider({
  taskId,
  onOpen,
  children,
}: {
  taskId: string | null
  onOpen: (reference: ProjectFileReference) => void
  children: ReactNode
}) {
  const value = useMemo(
    () => (taskId ? { taskId, onOpen } : null),
    [onOpen, taskId],
  )
  return (
    <ProjectFileReferenceContext.Provider value={value}>
      {children}
    </ProjectFileReferenceContext.Provider>
  )
}

function MarkdownFileLink({
  href,
  children,
  ...props
}: Omit<React.ComponentPropsWithoutRef<'a'>, 'href'> & { href?: string }) {
  const renderCitation = useContext(KnowledgeCitationContext).render
  const citation = href?.match(/^#linksense-citation-(\d+)$/u)
  if (citation && renderCitation) return <>{renderCitation(Number(citation[1]))}</>
  const context = useContext(ProjectFileReferenceContext)
  const reference = href ? markdownFileReference(href) : null
  if (!reference) {
    const sameDocument = href?.startsWith('#')
    return (
      <a {...props} href={href} target={sameDocument ? undefined : '_blank'} rel={sameDocument ? undefined : 'noreferrer'}>
        {children}
      </a>
    )
  }
  return (
    <a
      {...props}
      href={href}
      className={`${props.className ?? ''} md-file-link`.trim()}
      aria-disabled={!context}
      onClick={(event) => {
        event.preventDefault()
        if (context) context.onOpen(reference)
      }}
    >
      {children}
    </a>
  )
}

function MarkdownInlineCode({ children, className, ...props }: React.ComponentPropsWithoutRef<'code'>) {
  const context = useContext(ProjectFileReferenceContext)
  const element = useRef<HTMLElement>(null)
  const text = typeof children === 'string' ? children.replace(/\n$/, '') : ''
  const candidate = inlineFileReference(text)
  const taskId = context?.taskId
  const candidatePath = candidate?.path
  const candidateLine = candidate?.line
  const candidateColumn = candidate?.column
  const lookupKey = taskId && candidatePath
    ? `${taskId}\0${candidatePath}\0${candidateLine ?? ''}\0${candidateColumn ?? ''}`
    : null
  const [resolution, setResolution] = useState<{
    key: string
    file: ResolvedProjectFile | null
  } | null>(null)
  const resolved = resolution?.key === lookupKey ? resolution.file : null

  useEffect(() => {
    let current = true
    if (!taskId || !candidatePath || !lookupKey || element.current?.closest('pre')) {
      return () => { current = false }
    }
    void window.linksense.resolveProjectFile(taskId, {
      path: candidatePath,
      ...(candidateLine ? { line: candidateLine } : {}),
      ...(candidateColumn ? { column: candidateColumn } : {}),
    })
      .then((file) => {
        if (current) setResolution({ key: lookupKey, file })
      })
      .catch(() => {
        if (current) setResolution({ key: lookupKey, file: null })
      })
    return () => { current = false }
  }, [candidateColumn, candidateLine, candidatePath, lookupKey, taskId])

  if (resolved && context && candidate) {
    const location = `${resolved.relativePath}${resolved.line ? `:${resolved.line}` : ''}${resolved.column ? `:${resolved.column}` : ''}`
    return (
      <InlineFileButton path={location} onOpen={() => context.onOpen(candidate)}>
        {children}
      </InlineFileButton>
    )
  }
  return <code {...props} ref={element} className={className}>{children}</code>
}

type HastNode = {
  type?: string
  tagName?: string
  value?: unknown
  children?: HastNode[]
  properties?: Record<string, unknown>
}

function hastText(node: HastNode | undefined): string {
  if (!node) return ''
  if (node.type === 'text' && typeof node.value === 'string') return node.value
  return node.children?.map(hastText).join('') ?? ''
}

function codeBlockFromPre(node: HastNode | undefined): {
  source: string
  presentation: CodeBlockPresentation
} | null {
  const code = node?.children?.find((child) => child.type === 'element' && child.tagName === 'code')
  if (!code) return null
  const classes = code.properties?.className
  const className = Array.isArray(classes)
    ? classes.filter((value): value is string => typeof value === 'string').join(' ')
    : typeof classes === 'string'
      ? classes
      : undefined
  return {
    source: hastText(code).replace(/\n$/, ''),
    presentation: codeBlockPresentation(className),
  }
}

async function writeClipboardText(value: string, html?: string): Promise<boolean> {
  if (html && typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function') {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([value], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })])
      return true
    } catch {
      // Fall through to plain-text writing when rich clipboard payloads are unavailable.
    }
  }
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    const input = document.createElement('textarea')
    input.value = value
    input.style.position = 'fixed'
    input.style.opacity = '0'
    document.body.appendChild(input)
    input.select()
    const copiedWithFallback = document.execCommand('copy')
    input.remove()
    return copiedWithFallback
  }
}

function ClipboardButton({ value, className = '' }: { value: string; className?: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  const copy = async () => {
    if (!await writeClipboardText(value)) return
    setCopied(true)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <button
      type="button"
      className={`markdown-block-action ${className}`.trim()}
      onClick={() => void copy()}
      aria-label={copied ? t('markdown.copied') : t('markdown.copyCode')}
      title={copied ? t('markdown.copied') : t('markdown.copyCode')}
    >
      {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
    </button>
  )
}

function CodeBlock({
  source,
  presentation,
  children,
}: {
  source: string
  presentation: CodeBlockPresentation
  children: ReactNode
}) {
  return (
    <figure className="markdown-code-block not-prose">
      <figcaption className="markdown-code-header">
        <span className="markdown-code-language">
          <Code size={16} weight="bold" aria-hidden="true" />
          {presentation.label}
        </span>
        <ClipboardButton value={source} />
      </figcaption>
      <div className="markdown-code-scroll">{children}</div>
    </figure>
  )
}

export function useDarkAppearance(): boolean {
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setDark(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  return dark
}

let mermaidQueue = Promise.resolve()
let mermaidInitializedDark: boolean | null = null
const MERMAID_CACHE_LIMIT = 80
const mermaidSvgCache = new Map<string, string>()

function enqueueMermaid<T>(task: () => Promise<T>): Promise<T> {
  const result = mermaidQueue.then(task, task)
  mermaidQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function mermaidCacheKey(source: string, dark: boolean): string {
  return `${dark ? 'dark' : 'light'}\0${source}`
}

async function renderMermaid(source: string, id: string, dark: boolean): Promise<string> {
  const cacheKey = mermaidCacheKey(source, dark)
  const cached = mermaidSvgCache.get(cacheKey)
  if (cached !== undefined) return cached
  return enqueueMermaid(async () => {
    const queued = mermaidSvgCache.get(cacheKey)
    if (queued !== undefined) return queued
    const { default: mermaid } = await import('mermaid')
    if (mermaidInitializedDark !== dark) mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: 'base',
      darkMode: dark,
      htmlLabels: false,
      fontFamily: getComputedStyle(document.body).fontFamily,
      themeVariables: dark
        ? {
            darkMode: true,
            background: '#202020',
            primaryColor: '#343434',
            primaryTextColor: '#f4f3e8',
            primaryBorderColor: '#a6a6a1',
            secondaryColor: '#2b2b2b',
            secondaryTextColor: '#f4f3e8',
            secondaryBorderColor: '#8f948f',
            tertiaryColor: '#202020',
            tertiaryTextColor: '#f4f3e8',
            tertiaryBorderColor: '#676b68',
            lineColor: '#b8b8b2',
            textColor: '#f4f3e8',
            noteBkgColor: '#343434',
            noteTextColor: '#f4f3e8',
            noteBorderColor: '#a6a6a1',
          }
        : {
            darkMode: false,
            background: '#ffffff',
            primaryColor: '#f2f3f5',
            primaryTextColor: '#18181b',
            primaryBorderColor: '#71717a',
            secondaryColor: '#f7f7f8',
            secondaryTextColor: '#18181b',
            secondaryBorderColor: '#71717a',
            tertiaryColor: '#ffffff',
            tertiaryTextColor: '#18181b',
            tertiaryBorderColor: '#a1a1aa',
            lineColor: '#62626a',
            textColor: '#18181b',
            noteBkgColor: '#f2f3f5',
            noteTextColor: '#18181b',
            noteBorderColor: '#71717a',
          },
      flowchart: { useMaxWidth: true },
      sequence: { useMaxWidth: true },
    })
    if (mermaidInitializedDark !== dark) mermaidInitializedDark = dark
    const { svg } = await mermaid.render(id, source)
    if (mermaidSvgCache.size >= MERMAID_CACHE_LIMIT) {
      const oldest = mermaidSvgCache.keys().next().value
      if (oldest !== undefined) mermaidSvgCache.delete(oldest)
    }
    mermaidSvgCache.set(cacheKey, svg)
    return svg
  })
}

function DiagramSvg({
  svg,
  className = '',
  style,
}: {
  svg: string
  className?: string
  style?: CSSProperties
}) {
  const { t } = useTranslation()
  return (
    <div
      className={`mermaid-svg ${className}`.trim()}
      style={style}
      aria-label={t('markdown.renderedDiagram')}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}

function MermaidFullscreen({
  svg,
  source,
  onClose,
}: {
  svg: string
  source: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [zoom, setZoom] = useState(1)
  const [dragging, setDragging] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const saveTimer = useRef<number | null>(null)
  const drag = useRef<{
    pointerId: number
    origin: { x: number; y: number }
    scroll: { left: number; top: number }
    onContent: boolean
  } | null>(null)

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    }
  }, [onClose])

  const resetSaveStateLater = () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => setSaveState('idle'), 1800)
  }

  const download = async () => {
    if (saveState === 'saving') return
    setSaveState('saving')
    try {
      const saved = await window.linksense.saveDiagram(svg)
      setSaveState(saved ? 'saved' : 'idle')
      if (saved) resetSaveStateLater()
    } catch {
      setSaveState('error')
      resetSaveStateLater()
    }
  }

  const downloadLabel =
    saveState === 'saved'
      ? t('markdown.diagramSaved')
      : saveState === 'error'
        ? t('markdown.diagramSaveError')
        : t('markdown.downloadDiagram')

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return
    drag.current = {
      pointerId: event.pointerId,
      origin: { x: event.clientX, y: event.clientY },
      scroll: { left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop },
      onContent: event.target instanceof Element && event.target.closest('.image-preview-frame, .mermaid-modal-sheet') !== null,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    event.preventDefault()
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const session = drag.current
    if (!session || session.pointerId !== event.pointerId) return
    const next = draggedScrollPosition(session.scroll, session.origin, {
      x: event.clientX,
      y: event.clientY,
    })
    event.currentTarget.scrollLeft = next.left
    event.currentTarget.scrollTop = next.top
    event.preventDefault()
  }

  const stopDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const session = drag.current
    const moved = Math.hypot(event.clientX - session.origin.x, event.clientY - session.origin.y)
    drag.current = null
    setDragging(false)
    if (!session.onContent && moved < 5) onClose()
  }

  return createPortal(
    <div className="mermaid-modal" role="dialog" aria-modal="true" aria-label={t('markdown.diagramPreview')}>
      <div className="mermaid-modal-actions">
        <button
          type="button"
          className={`mermaid-modal-action${saveState === 'error' ? ' is-error' : ''}`}
          onClick={() => void download()}
          disabled={saveState === 'saving'}
          aria-label={downloadLabel}
          title={downloadLabel}
        >
          {saveState === 'saved' ? (
            <IconCheck size={18} />
          ) : saveState === 'error' ? (
            <IconWarning size={18} />
          ) : (
            <DownloadSimple size={18} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="mermaid-modal-action"
          onClick={onClose}
          aria-label={t('markdown.closeDiagram')}
          title={t('markdown.closeDiagram')}
        >
          <IconClose size={18} />
        </button>
      </div>
      <div
        className={`mermaid-modal-canvas${dragging ? ' is-dragging' : ''}`}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        aria-label={t('markdown.diagramCanvas')}
      >
        <div className="mermaid-modal-stage">
          <div
            className="mermaid-modal-sheet"
            style={{
              width: `min(${Math.round(zoom * 88)}vw, ${Math.round(zoom * 1220)}px)`,
            }}
          >
            <DiagramSvg svg={svg} />
          </div>
        </div>
      </div>
      <div className="mermaid-zoom" aria-label={t('markdown.diagramZoomControls')}>
        <button
          type="button"
          onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
          disabled={zoom <= 0.5}
          aria-label={t('markdown.zoomOut')}
        >
          −
        </button>
        <span>{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => setZoom((value) => Math.min(2, value + 0.25))}
          disabled={zoom >= 2}
          aria-label={t('markdown.zoomIn')}
        >
          +
        </button>
      </div>
      <span className="sr-only">{source}</span>
    </div>,
    document.body,
  )
}

function MermaidDiagram({ source }: { source: string }) {
  const { t } = useTranslation()
  const dark = useDarkAppearance()
  const reactId = useId()
  const inlineCanvas = useRef<HTMLDivElement>(null)
  const [containerRef, visible] = useOnceInView<HTMLElement>('400px')
  const renderId = `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const renderKey = `${dark ? 'dark' : 'light'}:${source}`
  const [rendered, setRendered] = useState({ key: '', svg: '', error: false })
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const svg = rendered.key === renderKey ? rendered.svg : ''
  const error = rendered.key === renderKey && rendered.error

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    void renderMermaid(source, renderId, dark)
      .then((result) => {
        if (!cancelled) setRendered({ key: renderKey, svg: result, error: false })
      })
      .catch(() => {
        if (!cancelled) setRendered({ key: renderKey, svg: '', error: true })
      })
    return () => {
      cancelled = true
    }
  }, [dark, renderId, renderKey, source, visible])

  useEffect(() => {
    const canvas = inlineCanvas.current
    const naturalWidth = diagramViewBoxSize(svg)?.width
    if (!canvas || naturalWidth == null) return

    let frame = 0
    const update = () => {
      const style = window.getComputedStyle(canvas)
      const horizontalPadding =
        (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
      const availableWidth = Math.max(0, canvas.clientWidth - horizontalPadding)
      setOverflowing((current) => {
        const next = diagramOverflows(naturalWidth, availableWidth)
        return current === next ? current : next
      })
    }
    const scheduleUpdate = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(update)
    }

    // A freshly rendered diagram should always start from its fitted, centred position.
    canvas.scrollLeft = 0
    canvas.scrollTop = 0
    scheduleUpdate()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleUpdate)
    observer?.observe(canvas)
    if (canvas.parentElement) observer?.observe(canvas.parentElement)
    if (!observer) window.addEventListener('resize', scheduleUpdate)
    return () => {
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
      if (!observer) window.removeEventListener('resize', scheduleUpdate)
    }
  }, [svg])

  if (error) {
    return (
      <div className="mermaid-error not-prose" ref={containerRef as RefObject<HTMLDivElement>} data-prose-source={source}>
        <div className="mermaid-error-title">{t('markdown.renderError')}</div>
        <CodeBlock source={source} presentation={codeBlockPresentation('language-mermaid')}>
          <pre>
            <code>{source}</code>
          </pre>
        </CodeBlock>
      </div>
    )
  }

  return (
    <figure ref={containerRef as RefObject<HTMLElement>} className="mermaid-block not-prose" data-mermaid-overflow={overflowing ? '' : undefined} data-prose-source={source}>
      <div className="mermaid-inline-actions">
        {svg && overflowing && (
          <button
            type="button"
            className="markdown-block-action"
            onClick={() => setExpanded(true)}
            aria-label={t('markdown.openDiagram')}
            title={t('markdown.openDiagram')}
          >
            <ArrowsOutSimple size={16} aria-hidden="true" />
          </button>
        )}
        <ClipboardButton value={source} />
      </div>
      {svg ? (
        !expanded && (
          <div className="mermaid-inline-scroll" ref={inlineCanvas}>
            <DiagramSvg
              svg={svg}
              className="mermaid-inline-svg"
              style={inlineDiagramStyle(svg)}
            />
          </div>
        )
      ) : (
        <div className="mermaid-loading" role="status">
          Rendering diagram…
        </div>
      )}
      {expanded && <MermaidFullscreen svg={svg} source={source} onClose={() => setExpanded(false)} />}
    </figure>
  )
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  const { t } = useTranslation()
  const tableRef = useRef<HTMLTableElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | null>(null)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const saveTimer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    },
    [],
  )

  useEffect(() => {
    if (!expanded) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [expanded])

  const resetCopyLater = () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopied(false), 1600)
  }

  const resetSaveLater = () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => setSaveState('idle'), 1800)
  }

  const copy = async () => {
    const rows = tableRowsFromElement(tableRef.current)
    const text = tableClipboardText(rows)
    if (!text || !await writeClipboardText(text, tableClipboardHtml(rows))) return
    setCopied(true)
    resetCopyLater()
  }

  const download = async () => {
    if (saveState === 'saving') return
    const rows = tableRowsFromElement(tableRef.current)
    if (!rows.length) return
    setSaveState('saving')
    try {
      const saved = await window.linksense.saveTable(`\ufeff${tableCsvText(rows)}`, 'table.csv')
      setSaveState(saved ? 'saved' : 'idle')
      if (saved) resetSaveLater()
    } catch {
      setSaveState('error')
      resetSaveLater()
    }
  }

  const copyLabel = copied ? t('markdown.copied') : t('markdown.copyTable')
  const downloadLabel = saveState === 'saved'
    ? t('markdown.tableSaved')
    : saveState === 'error'
      ? t('markdown.tableSaveError')
      : t('markdown.downloadTable')
  const actions = (close = false) => (
    <div className="markdown-table-actions" role="toolbar" aria-label={t('markdown.tableActions')}>
      <button
        type="button"
        className="markdown-block-action"
        onClick={() => void copy()}
        aria-label={copyLabel}
        title={copyLabel}
      >
        {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
      </button>
      <button
        type="button"
        className={`markdown-block-action${saveState === 'error' ? ' is-error' : ''}`}
        onClick={() => void download()}
        disabled={saveState === 'saving'}
        aria-label={downloadLabel}
        title={downloadLabel}
      >
        {saveState === 'saved' ? <IconCheck size={16} /> : saveState === 'error' ? <IconWarning size={16} /> : <DownloadSimple size={16} />}
      </button>
      {close ? (
        <button
          type="button"
          className="markdown-block-action"
          onClick={() => setExpanded(false)}
          aria-label={t('markdown.closeTable')}
          title={t('markdown.closeTable')}
        >
          <IconClose size={16} />
        </button>
      ) : (
        <button
          type="button"
          className="markdown-block-action"
          onClick={() => setExpanded(true)}
          aria-label={t('markdown.expandTable')}
          title={t('markdown.expandTable')}
        >
          <ArrowsOutSimple size={16} />
        </button>
      )}
    </div>
  )

  return (
    <>
      <figure className="markdown-table-block not-prose">
        <div className="markdown-table-toolbar">{actions()}</div>
        <div className="md-table-scroll" tabIndex={0} role="region" aria-label={t('transcript.table')}>
          <table ref={tableRef}>{children}</table>
        </div>
      </figure>
      {expanded && createPortal(
        <div
          className="markdown-table-modal"
          role="dialog"
          aria-modal="true"
          aria-label={t('markdown.tablePreview')}
          onClick={(event) => {
            if (event.target === event.currentTarget) setExpanded(false)
          }}
        >
          <div className="markdown-table-modal-header">
            {actions(true)}
          </div>
          <div className="md markdown-table-modal-body">
            <div className="md-table-scroll" tabIndex={0}>
              <table>{children}</table>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

function HtmlPreviewBlock({ source, codeOnly }: { source: string; codeOnly: boolean }) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState(!codeOnly)
  const [figureRef, visible] = useOnceInView<HTMLElement>('400px')
  return (
    <figure className="markdown-html-block not-prose" ref={figureRef as RefObject<HTMLElement>} data-prose-source={source}>
      {codeOnly && (
        <div className="markdown-html-actions">
          <button type="button" className="markdown-block-action" onClick={() => setPreview(value => !value)}>
            {preview ? t('richOutput.showCode') : t('richOutput.previewHtml')}
          </button>
          <ClipboardButton value={source} />
        </div>
      )}
      {preview
        ? visible
          ? <iframe title={t('richOutput.htmlPreview')} sandbox={interactiveHtmlPreviewSandbox} srcDoc={source} />
          : <div className="markdown-html-placeholder" aria-hidden="true" />
        : <pre className="font-mono"><code>{source}</code></pre>}
    </figure>
  )
}

function MarkdownPre({ node, children }: { node?: unknown; children?: ReactNode }) {
  const block = codeBlockFromPre(node as HastNode | undefined)
  if (!block) return <pre>{children}</pre>
  if (block.presentation.language === 'json-render') return <RichOutput source={block.source} />
  if (block.presentation.language === 'html-preview') return <HtmlPreviewBlock source={block.source} codeOnly={false} />
  if (block.presentation.language === 'html' || block.presentation.language === 'htm') return <HtmlPreviewBlock source={block.source} codeOnly />
  if (block.presentation.diagram) return <MermaidDiagram source={block.source} />
  return (
    <CodeBlock source={block.source} presentation={block.presentation}>
      <pre>{children}</pre>
    </CodeBlock>
  )
}

export const markdownComponents: Components = {
  table: MarkdownTable,
  a: ({ node, ...props }) => {
    void node
    return <MarkdownFileLink {...props} />
  },
  code: ({ node, ...props }) => {
    void node
    return <MarkdownInlineCode {...props} />
  },
  pre: MarkdownPre,
}

export function AssistantRichOutputContext({
  files,
  onOpenFile,
  renderCitation,
  citations = [],
  children,
}: {
  files: readonly LinkSenseCloudFile[]
  onOpenFile?: (file: LinkSenseCloudFile) => void
  renderCitation?: (number: number) => ReactNode
  citations?: readonly PublicKnowledgeCitation[]
  children: ReactNode
}) {
  return (
    <KnowledgeCitationProvider renderCitation={renderCitation} citations={citations}>
      <RichOutputProvider files={files} onOpenFile={onOpenFile} renderCitation={renderCitation}>
        {children}
      </RichOutputProvider>
    </KnowledgeCitationProvider>
  )
}
