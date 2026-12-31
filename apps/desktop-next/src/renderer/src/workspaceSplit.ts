import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'

export const WORKBENCH_WIDTH_KEY = 'linksense.workbench.width'
export const WORKBENCH_MIN_WIDTH = 260
export const WORKBENCH_CHAT_MIN_WIDTH = 320
export const WORKBENCH_SPLITTER_WIDTH = 6

export function workbenchWidthLimits(containerWidth: number, reservedWidth = 0) {
  const available = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0
  const reserved = Number.isFinite(reservedWidth) ? Math.max(0, reservedWidth) : 0
  const max = Math.max(0, Math.floor(available - reserved - WORKBENCH_SPLITTER_WIDTH - WORKBENCH_CHAT_MIN_WIDTH))
  return { min: Math.min(WORKBENCH_MIN_WIDTH, max), max }
}

export function clampWorkbenchWidth(value: number, containerWidth: number, reservedWidth = 0) {
  const { min, max } = workbenchWidthLimits(containerWidth, reservedWidth)
  return Math.min(max, Math.max(min, Math.round(value)))
}

function readStoredWidth(): number | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(WORKBENCH_WIDTH_KEY)
    if (raw === null) return null
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null
  } catch {
    return null
  }
}

let storedWidth = readStoredWidth()
const listeners = new Set<() => void>()

function subscribeWidth(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getStoredWidth() {
  return storedWidth
}

function setStoredWidth(next: number | null) {
  if (next === storedWidth) return
  storedWidth = next
  try {
    if (typeof localStorage !== 'undefined') {
      if (next === null) localStorage.removeItem(WORKBENCH_WIDTH_KEY)
      else localStorage.setItem(WORKBENCH_WIDTH_KEY, String(next))
    }
  } catch {
    // Resizing remains functional when local persistence is unavailable.
  }
  for (const listener of [...listeners]) listener()
}

type PointerHandler = (event: ReactPointerEvent<HTMLDivElement>) => void

export interface WorkspaceSplitHandleProps {
  role: 'separator'
  'aria-label': string
  'aria-orientation': 'vertical'
  'aria-valuemin': number
  'aria-valuemax': number
  'aria-valuenow': number
  tabIndex: number
  onPointerDown: PointerHandler
  onPointerMove: PointerHandler
  onPointerUp: PointerHandler
  onPointerCancel: PointerHandler
  onLostPointerCapture: PointerHandler
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  onDoubleClick: () => void
}

export function useWorkspaceSplit({
  shellRef,
  open,
  panelKey,
  label,
}: {
  shellRef: RefObject<HTMLDivElement | null>
  open: boolean
  panelKey: string | null
  label: string
}) {
  const persistedWidth = useSyncExternalStore(subscribeWidth, getStoredWidth, getStoredWidth)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [metrics, setMetrics] = useState({
    width: 0,
    min: WORKBENCH_MIN_WIDTH,
    max: WORKBENCH_MIN_WIDTH,
  })
  const drag = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    min: number
    max: number
  } | null>(null)
  const latestDragWidth = useRef<number | null>(null)
  const width = dragWidth ?? persistedWidth

  const measure = useCallback(() => {
    const shell = shellRef.current
    if (!shell) return
    const pane = shell.querySelector<HTMLElement>(':scope > .preview-pane')
    if (!pane) return
    const review = shell.querySelector<HTMLElement>(':scope > .docked-review')
    const limits = workbenchWidthLimits(
      shell.getBoundingClientRect().width,
      review?.getBoundingClientRect().width ?? 0,
    )
    const actual = Math.round(pane.getBoundingClientRect().width)
    setMetrics(previous =>
      previous.width === actual && previous.min === limits.min && previous.max === limits.max
        ? previous
        : { width: actual, ...limits },
    )
  }, [shellRef])

  useLayoutEffect(() => {
    if (!open) return
    const shell = shellRef.current
    const pane = shell?.querySelector<HTMLElement>(':scope > .preview-pane')
    if (!shell || !pane) return
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(shell)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [measure, open, panelKey, shellRef])

  const currentBounds = () => {
    const shell = shellRef.current
    if (!shell) return null
    const pane = shell.querySelector<HTMLElement>(':scope > .preview-pane')
    if (!pane) return null
    const review = shell.querySelector<HTMLElement>(':scope > .docked-review')
    return {
      width: pane.getBoundingClientRect().width,
      ...workbenchWidthLimits(
        shell.getBoundingClientRect().width,
        review?.getBoundingClientRect().width ?? 0,
      ),
    }
  }

  const finishDrag = useCallback((commit: boolean) => {
    if (!drag.current) return
    const next = latestDragWidth.current
    drag.current = null
    latestDragWidth.current = null
    setDragWidth(null)
    document.body.classList.remove('workbench-resize-active')
    if (commit && next !== null) setStoredWidth(next)
  }, [])

  useEffect(() => {
    if (open) return
    finishDrag(false)
    document.body.classList.remove('workbench-resize-active')
  }, [finishDrag, open])

  useEffect(() => () => {
    drag.current = null
    latestDragWidth.current = null
    document.body.classList.remove('workbench-resize-active')
  }, [])

  const onPointerDown: PointerHandler = event => {
    if (event.button !== 0) return
    const bounds = currentBounds()
    if (!bounds) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: bounds.width,
      min: bounds.min,
      max: bounds.max,
    }
    const start = Math.round(bounds.width)
    latestDragWidth.current = start
    setDragWidth(start)
    document.body.classList.add('workbench-resize-active')
  }

  const onPointerMove: PointerHandler = event => {
    const state = drag.current
    if (!state || state.pointerId !== event.pointerId) return
    const next = Math.round(Math.min(
      state.max,
      Math.max(state.min, state.startWidth + state.startX - event.clientX),
    ))
    latestDragWidth.current = next
    setDragWidth(next)
  }

  const onPointerUp: PointerHandler = event => {
    finishDrag(true)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const onLostPointerCapture: PointerHandler = () => finishDrag(false)

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' &&
        event.key !== 'Home' && event.key !== 'End') return
    const bounds = currentBounds()
    if (!bounds) return
    event.preventDefault()
    let next = bounds.width
    if (event.key === 'ArrowLeft') next += event.shiftKey ? 48 : 16
    else if (event.key === 'ArrowRight') next -= event.shiftKey ? 48 : 16
    else if (event.key === 'Home') next = bounds.min
    else next = bounds.max
    setStoredWidth(Math.round(Math.min(bounds.max, Math.max(bounds.min, next))))
  }

  const handleProps: WorkspaceSplitHandleProps | null = open ? {
    role: 'separator',
    'aria-label': label,
    'aria-orientation': 'vertical',
    'aria-valuemin': metrics.min,
    'aria-valuemax': metrics.max,
    'aria-valuenow': metrics.width || Math.round(width ?? 0),
    tabIndex: 0,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: () => finishDrag(false),
    onLostPointerCapture,
    onKeyDown,
    onDoubleClick: () => setStoredWidth(null),
  } : null

  const style = width !== null
    ? ({ '--workbench-width': `${width}px` } as CSSProperties)
    : undefined

  return {
    customWidth: open && width !== null,
    style,
    handleProps,
  }
}
