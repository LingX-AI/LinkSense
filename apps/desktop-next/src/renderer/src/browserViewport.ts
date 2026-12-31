import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { DesktopBrowserCommand } from '../../shared/in-app-browser'
import type { ViewBounds } from '../../shared/view-bounds'
import { shouldOccludeBrowser, type BrowserOcclusionOverlay } from './browserOcclusion.ts'
import { measureViewBounds } from './measureViewBounds.ts'

interface BrowserViewport {
  bounds: ViewBounds
  occluded: boolean
}

export function browserViewportCommands(
  previous: BrowserViewport | null,
  { bounds, occluded }: BrowserViewport,
): DesktopBrowserCommand[] {
  const commands: DesktopBrowserCommand[] = []
  const last = previous?.bounds
  // Hide before moving under a dialog. Reposition before revealing the page.
  if (occluded && !previous?.occluded) commands.push({ type: 'occlude', occluded })
  if (!last || last.x !== bounds.x || last.y !== bounds.y ||
      last.width !== bounds.width || last.height !== bounds.height) {
    commands.push({ type: 'bounds', bounds })
  }
  if (!occluded && previous?.occluded !== false) commands.push({ type: 'occlude', occluded })
  return commands
}

function visibleOverlays(): BrowserOcclusionOverlay[] {
  const overlays: BrowserOcclusionOverlay[] = []
  for (const element of document.querySelectorAll<HTMLElement>(
    '[data-slot="dialog-content"], [aria-modal="true"], [data-browser-occluder]',
  )) {
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') continue
    const bounds = element.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) continue
    overlays.push({ modal: element.matches('[data-slot="dialog-content"], [aria-modal="true"]'), bounds })
  }
  return overlays
}

export function useBrowserViewport(scopeId: string | null, activation: number, onError: () => void) {
  const viewport = useRef<HTMLDivElement>(null)
  const refresh = useRef<(() => void) | null>(null)
  const reportError = useEffectEvent(onError)

  useLayoutEffect(() => {
    if (!viewport.current || !scopeId) return
    const observer = observeBrowserViewport(viewport.current, scopeId, reportError)
    refresh.current = observer.refresh
    return () => {
      refresh.current = null
      observer.disconnect()
    }
  }, [scopeId])

  // A hide and show can be published together, without remounting the panel.
  useLayoutEffect(() => refresh.current?.(), [scopeId, activation])
  return viewport
}

function observeBrowserViewport(surface: HTMLElement, scopeId: string, onError: () => void) {
  let previous: BrowserViewport | null = null
  let frame: number | null = null
  let disposed = false

  const sync = () => {
    if (disposed) return
    const bounds = measureViewBounds(surface)
    const next = { bounds, occluded: shouldOccludeBrowser(bounds, visibleOverlays()) }
    const commands = browserViewportCommands(previous, next)
    if (!commands.length) return
    previous = next
    for (const command of commands) {
      void window.linksense.inAppBrowser({ scopeId, command }).catch(() => {
        if (disposed || previous !== next) return
        previous = null
        onError()
      })
    }
  }
  const schedule = () => {
    if (frame !== null) return
    frame = requestAnimationFrame(() => {
      frame = null
      sync()
    })
  }

  // A fixed-width pane can move with its workspace without resizing its own surface.
  const resize = new ResizeObserver(sync)
  resize.observe(surface)
  const workspace = surface.closest('.workspace-shell')
  if (workspace) resize.observe(workspace)
  const mutations = new MutationObserver(schedule)
  mutations.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'open', 'aria-modal', 'data-browser-occluder', 'data-open', 'data-closed', 'data-popup-open',
      'aria-hidden', 'hidden', 'style',
    ],
  })
  window.addEventListener('resize', schedule)
  document.addEventListener('scroll', schedule, true)
  const refresh = () => {
    previous = null
    sync()
  }
  const disconnect = () => {
    disposed = true
    resize.disconnect()
    mutations.disconnect()
    window.removeEventListener('resize', schedule)
    document.removeEventListener('scroll', schedule, true)
    if (frame !== null) cancelAnimationFrame(frame)
    void window.linksense.inAppBrowser({
      scopeId, command: { type: 'bounds', bounds: { x: 0, y: 0, width: 0, height: 0 } },
    }).catch(() => undefined)
  }
  return { refresh, disconnect }
}
