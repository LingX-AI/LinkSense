import { DownloadSimpleIcon as DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { IconCheck, IconClose, IconWarning } from './icons'
import { draggedScrollPosition } from './diagramPresentation'
import { Button, IconButton } from '@/components/ui/button'

interface Props {
  mimeType: string
  data: string
  index: number
}

interface ImageSize {
  width: number
  height: number
}

const extensionForMimeType = (mimeType: string) =>
  ({
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/vnd.microsoft.icon': 'ico',
    'image/x-icon': 'ico',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/svg+xml': 'svg',
    'image/tiff': 'tiff',
    'image/webp': 'webp',
  })[mimeType] ?? 'img'

function ImageFullscreen({
  src,
  mimeType,
  data,
  index,
  naturalSize,
  onClose,
}: Props & { src: string; naturalSize: ImageSize | null; onClose: () => void }) {
  const { t } = useTranslation()
  const [zoom, setZoom] = useState(1)
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }))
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
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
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
      const extension = extensionForMimeType(mimeType)
      const saved = await window.linksense.saveImage({
        mimeType,
        data,
        suggestedName: `attached-image-${index + 1}.${extension}`,
      })
      setSaveState(saved ? 'saved' : 'idle')
      if (saved) resetSaveStateLater()
    } catch {
      setSaveState('error')
      resetSaveStateLater()
    }
  }

  const downloadLabel =
    saveState === 'saved'
      ? t('image.saved')
      : saveState === 'error'
        ? t('image.saveError')
        : t('image.download')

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

  const fallbackSize = { width: Math.min(viewport.width * 0.72, 1220), height: viewport.height * 0.64 }
  const sourceSize = naturalSize ?? fallbackSize
  const fit = Math.min(
    1,
    Math.max(1, viewport.width - 96) / sourceSize.width,
    Math.max(1, viewport.height - 180) / sourceSize.height,
  )
  const displaySize = {
    width: Math.max(1, Math.round(sourceSize.width * fit * zoom)),
    height: Math.max(1, Math.round(sourceSize.height * fit * zoom)),
  }

  return createPortal(
    <div className="mermaid-modal image-preview-modal" role="dialog" aria-modal="true" aria-label={t('image.preview')}>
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
          aria-label={t('image.close')}
          autoFocus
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
        aria-label={t('image.canvas')}
      >
        <div className="mermaid-modal-stage">
          <div className={IMAGE_PREVIEW_FRAME_CLASS} style={displaySize}>
            <img src={src} alt={t('image.attached', { number: index + 1 })} draggable={false} />
          </div>
        </div>
      </div>
      <div className="mermaid-zoom" aria-label={t('image.zoomControls')}>
        <Button bare
          type="button"
          onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
          disabled={zoom <= 0.5}
          aria-label={t('image.zoomOut')}
        >
          −
        </Button>
        <span>{Math.round(zoom * 100)}%</span>
        <Button bare
          type="button"
          onClick={() => setZoom((value) => Math.min(3, value + 0.25))}
          disabled={zoom >= 3}
          aria-label={t('image.zoomIn')}
        >
          +
        </Button>
      </div>
    </div>,
    document.body,
  )
}


const IMAGE_PREVIEW_FRAME_CLASS = 'image-preview-frame overflow-hidden flex-none border border-white/8 rounded-[14px] bg-[#202020] shadow-[0_18px_64px_rgba(0,0,0,0.38)] [&_img]:block [&_img]:w-full [&_img]:h-full [&_img]:object-contain [&_img]:pointer-events-none [&_img]:select-none'

export function AttachmentImage({ mimeType, data, index }: Props) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [naturalSize, setNaturalSize] = useState<ImageSize | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const src = useMemo(() => `data:${mimeType};base64,${data}`, [mimeType, data])
  const alt = t('image.attached', { number: index + 1 })

  const close = () => {
    setExpanded(false)
    window.requestAnimationFrame(() => trigger.current?.focus())
  }

  return (
    <>
      <IconButton bare
        ref={trigger}
        type="button"
        className="attach-image-preview-button block max-w-[min(100%,320px)] max-h-[320px] overflow-hidden rounded-[var(--r-sm)] cursor-zoom-in [-webkit-app-region:no-drag] hover:shadow-[0_0_0_1px_var(--border-strong)] focus-visible:outline-2 focus-visible:outline-muted focus-visible:outline-offset-2"
        onClick={() => setExpanded(true)}
        aria-label={t('image.openAria', { name: alt })}
      >
        <img
          className="block max-w-full max-h-[320px] object-contain"
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          onLoad={(event) =>
            setNaturalSize({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
        />
      </IconButton>
      {expanded && (
        <ImageFullscreen
          mimeType={mimeType}
          data={data}
          index={index}
          src={src}
          naturalSize={naturalSize}
          onClose={close}
        />
      )}
    </>
  )
}
