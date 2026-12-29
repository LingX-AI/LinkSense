import { ArrowsOutSimpleIcon as ArrowsOutSimple } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple'
import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy'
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
  useSyncExternalStore,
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
import { HighlightedCode, HighlightedCodeNodes } from './HighlightedCode'
import { CodeBlock as UiCodeBlock, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from '@/components/ui/code-block'
import { RichOutput, RichOutputProvider } from './RichOutput'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { PublicKnowledgeCitation } from '@linksense/shared'
import type { CitationForMarkdown } from './knowledgeCitationMarkdown'
import { Button, IconButton } from '@/components/ui/button'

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

export function InlineFileButton({ onOpen, children }: {
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <Button bare type="button" onClick={onOpen}
      className="md-inline-file max-w-full text-start [overflow-wrap:anywhere] [background:var(--ls-prose-code-bg,var(--bg-code))]">
      {children}
    </Button>
  )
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

const BLOCK_ACTION_CLASS = 'markdown-block-action grid w-[26px] h-[26px] flex-none rounded-md text-muted place-items-center hover:not-disabled:bg-hover hover:not-disabled:text-ink disabled:opacity-[0.42]'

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
    return (
      <InlineFileButton onOpen={() => context.onOpen(candidate)}>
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
    <Button bare
      type="button"
      className={`${BLOCK_ACTION_CLASS} ${className}`.trim()}
      onClick={() => void copy()}
      aria-label={copied ? t('markdown.copied') : t('markdown.copyCode')}
    >
      {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
    </Button>
  )
}

function MarkdownCodeBlock({
  source,
  presentation,
}: {
  source: string
  presentation: CodeBlockPresentation
}) {
  const { t } = useTranslation()
  const [ref, seen] = useOnceInView<HTMLDivElement>('300px')
  return (
    <UiCodeBlock
      ref={ref}
      className="markdown-code-block relative mt-2.5 mb-3 rounded-[14px] border border-edge bg-[color-mix(in_srgb,var(--bg-elevated)_54%,var(--bg-code))] ring-0 not-prose"
    >
      <CodeBlockHeader className="markdown-code-header min-h-[38px] justify-between gap-2 pt-[5px] pr-2 pb-[3px] pl-[13px]">
        <CodeBlockTitle className="markdown-code-language inline-flex min-w-0 items-center text-ink text-[13px] font-semibold [&_svg]:flex-none">
          <Code size={16} weight="bold" aria-hidden="true" />
          {presentation.label}
        </CodeBlockTitle>
        <CodeBlockCopyButton
          value={source}
          copyLabel={t('markdown.copyCode')}
          copiedLabel={t('markdown.copied')}
          className="markdown-block-action"
        />
      </CodeBlockHeader>
      <CodeBlockContent className="markdown-code-scroll scroll-fade-x scrollbar-thin px-3.5 py-3 text-[13px] leading-[1.55]">
        <HighlightedCodeNodes source={source} language={presentation.language} seen={seen} />
      </CodeBlockContent>
    </UiCodeBlock>
  )
}

const darkSubscribers = new Set<() => void>()
let darkObserver: MutationObserver | null = null
let darkMedia: MediaQueryList | null = null
const notifyDarkSubscribers = () => {
  for (const listener of darkSubscribers) listener()
}

function subscribeDarkAppearance(listener: () => void): () => void {
  darkSubscribers.add(listener)
  if (darkSubscribers.size === 1) {
    if (typeof MutationObserver !== 'undefined') {
      darkObserver = new MutationObserver(notifyDarkSubscribers)
      darkObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    }
    darkMedia = window.matchMedia('(prefers-color-scheme: dark)')
    darkMedia.addEventListener('change', notifyDarkSubscribers)
  }
  return () => {
    darkSubscribers.delete(listener)
    if (darkSubscribers.size === 0) {
      darkObserver?.disconnect()
      darkObserver = null
      darkMedia?.removeEventListener('change', notifyDarkSubscribers)
      darkMedia = null
    }
  }
}

function readDarkAppearance(): boolean {
  const explicit = document.documentElement.dataset.theme
  if (explicit === 'dark') return true
  if (explicit === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** Follows the app's resolved data-theme attribute with one shared observer, not per-message media listeners. */
export function useDarkAppearance(): boolean {
  return useSyncExternalStore(subscribeDarkAppearance, readDarkAppearance, () => false)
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
      className={`mermaid-svg flex w-full min-w-0 items-center justify-center ${className}`.trim()}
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
        <Button bare
          type="button"
          className={`mermaid-modal-action${saveState === 'error' ? ' is-error' : ''}`}
          onClick={() => void download()}
          disabled={saveState === 'saving'}
          aria-label={downloadLabel}
        >
          {saveState === 'saved' ? (
            <IconCheck size={18} />
          ) : saveState === 'error' ? (
            <IconWarning size={18} />
          ) : (
            <DownloadSimple size={18} aria-hidden="true" />
          )}
        </Button>
        <IconButton bare
          type="button"
          className="mermaid-modal-action"
          onClick={onClose}
          aria-label={t('markdown.closeDiagram')}
        >
          <IconClose size={18} />
        </IconButton>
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
        <Button bare
          type="button"
          onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
          disabled={zoom <= 0.5}
          aria-label={t('markdown.zoomOut')}
        >
          −
        </Button>
        <span>{Math.round(zoom * 100)}%</span>
        <Button bare
          type="button"
          onClick={() => setZoom((value) => Math.min(2, value + 0.25))}
          disabled={zoom >= 2}
          aria-label={t('markdown.zoomIn')}
        >
          +
        </Button>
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
      <div className="mermaid-error mt-3.5 mb-4 not-prose" ref={containerRef as RefObject<HTMLDivElement>} data-prose-source={source}>
        <div className="mermaid-error-title mb-2 text-danger text-[13px]">{t('markdown.renderError')}</div>
        <MarkdownCodeBlock source={source} presentation={codeBlockPresentation('language-mermaid')} />
      </div>
    )
  }

  return (
    <figure ref={containerRef as RefObject<HTMLElement>} className="mermaid-block not-prose" data-mermaid-overflow={overflowing ? '' : undefined} data-prose-source={source}>
      <div className="mermaid-inline-actions absolute z-[1] top-2.5 right-2.5 flex flex-col gap-1">
        {svg && overflowing && (
          <IconButton bare
            type="button"
            className={BLOCK_ACTION_CLASS}
            onClick={() => setExpanded(true)}
            aria-label={t('markdown.openDiagram')}
          >
            <ArrowsOutSimple size={16} aria-hidden="true" />
          </IconButton>
        )}
        <ClipboardButton value={source} />
      </div>
      {svg ? (
        !expanded && (
          <div className="mermaid-inline-scroll flex w-full min-h-[178px] items-center justify-center pt-6 pr-[38px] pb-[18px] pl-6 max-[700px]:pt-[34px] max-[700px]:pr-[38px] max-[700px]:pb-[18px] max-[700px]:pl-5 overflow-x-auto overflow-y-hidden [overscroll-behavior-x:contain]" ref={inlineCanvas}>
            <DiagramSvg
              svg={svg}
              className="mermaid-inline-svg flex-[0_1_auto] min-w-0 max-w-full"
              style={inlineDiagramStyle(svg)}
            />
          </div>
        )
      ) : (
        <div className="mermaid-loading grid min-h-[112px] text-subtle text-[13px] place-items-center" role="status">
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
    <div className="markdown-table-actions flex items-center gap-0.5 p-0.5 border border-edge rounded-lg bg-[color-mix(in_srgb,var(--bg-elevated)_78%,transparent)]" role="toolbar" aria-label={t('markdown.tableActions')}>
      <Button bare
        type="button"
        className={BLOCK_ACTION_CLASS}
        onClick={() => void copy()}
        aria-label={copyLabel}
      >
        {copied ? <IconCheck size={16} /> : <Copy size={16} />}
      </Button>
      <Button bare
        type="button"
        className={`${BLOCK_ACTION_CLASS}${saveState === 'error' ? ' is-error' : ''}`}
        onClick={() => void download()}
        disabled={saveState === 'saving'}
        aria-label={downloadLabel}
      >
        {saveState === 'saved' ? <IconCheck size={16} /> : saveState === 'error' ? <IconWarning size={16} /> : <DownloadSimple size={16} />}
      </Button>
      {close ? (
        <IconButton bare
          type="button"
          className={BLOCK_ACTION_CLASS}
          onClick={() => setExpanded(false)}
          aria-label={t('markdown.closeTable')}
        >
          <IconClose size={16} />
        </IconButton>
      ) : (
        <IconButton bare
          type="button"
          className={BLOCK_ACTION_CLASS}
          onClick={() => setExpanded(true)}
          aria-label={t('markdown.expandTable')}
        >
          <ArrowsOutSimple size={16} />
        </IconButton>
      )}
    </div>
  )

  return (
    <>
      <figure className="markdown-table-block relative mx-0 mt-3.5 mb-3.5 not-prose">
        <div className="markdown-table-toolbar flex justify-end mb-1">{actions()}</div>
        <div className="md-table-scroll max-w-full overflow-x-auto [overscroll-behavior-inline:contain] border border-edge rounded-xl my-3.5" tabIndex={0} role="region" aria-label={t('transcript.table')}>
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
          <div className="markdown-table-modal-header self-end">
            {actions(true)}
          </div>
          <div className="md markdown-table-modal-body">
            <div className="md-table-scroll max-w-full overflow-x-auto [overscroll-behavior-inline:contain] border border-edge rounded-xl my-3.5" tabIndex={0}>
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
          <Button bare type="button" className={BLOCK_ACTION_CLASS} onClick={() => setPreview(value => !value)}>
            {preview ? t('richOutput.showCode') : t('richOutput.previewHtml')}
          </Button>
          <ClipboardButton value={source} />
        </div>
      )}
      {preview
        ? visible
          ? <iframe aria-label={t('richOutput.htmlPreview')} sandbox={interactiveHtmlPreviewSandbox} srcDoc={source} />
          : <div className="markdown-html-placeholder" aria-hidden="true" />
        : <pre className="font-mono"><HighlightedCode source={source} language="html" /></pre>}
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
  return <MarkdownCodeBlock source={block.source} presentation={block.presentation} />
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
