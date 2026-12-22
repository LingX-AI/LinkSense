import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  browserAnnotationNoteLimit, desktopBrowserAnnotationLimit,
  type BrowserAnnotationDraft, type DesktopBrowserAnnotationCommand,
  type DesktopBrowserAnnotationPageEvent,
} from '../../shared/in-app-browser.ts'
import type { AttachmentDraft } from './attachmentDrafts'
import {
  browserAnnotationPageInfoStorageKey,
  browserAnnotationStorageKey,
  removeSentBrowserAnnotations,
  restoreBrowserAnnotationDrafts,
  serializeBrowserAnnotationDrafts,
} from './browserAnnotationPersistence.ts'

type PageListener = (event: DesktopBrowserAnnotationPageEvent) => void
type CommandListener = (command: DesktopBrowserAnnotationCommand) => void
type FocusListener = () => void
const pageListeners = new Set<PageListener>()
const commandListeners = new Set<CommandListener>()
const focusListeners = new Set<FocusListener>()
const pageInfoListeners = new Set<(enabled: boolean) => void>()
let pageInfoValue: boolean | null = null

export function readBrowserAnnotationPageInfo(): boolean {
  if (pageInfoValue !== null) return pageInfoValue
  try {
    pageInfoValue = typeof localStorage !== 'undefined' &&
      localStorage.getItem(browserAnnotationPageInfoStorageKey) === 'true'
  } catch {
    pageInfoValue = false
  }
  return pageInfoValue
}

export function setBrowserAnnotationPageInfo(enabled: boolean) {
  pageInfoValue = enabled
  try {
    if (typeof localStorage !== 'undefined') {
      if (enabled) localStorage.setItem(browserAnnotationPageInfoStorageKey, 'true')
      else localStorage.removeItem(browserAnnotationPageInfoStorageKey)
    }
  } catch {
    // The in-memory preference still applies for this session.
  }
  for (const listener of [...pageInfoListeners]) listener(enabled)
}

export function useBrowserAnnotationPageInfo(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState(readBrowserAnnotationPageInfo)
  useEffect(() => {
    pageInfoListeners.add(setEnabled)
    return () => { pageInfoListeners.delete(setEnabled) }
  }, [])
  return [enabled, setBrowserAnnotationPageInfo]
}

export function emitBrowserAnnotationEvent(event: DesktopBrowserAnnotationPageEvent) {
  for (const listener of [...pageListeners]) listener(event)
}

export function subscribeBrowserAnnotationEvents(listener: PageListener) {
  pageListeners.add(listener)
  return () => { pageListeners.delete(listener) }
}

export function emitBrowserAnnotationCommand(command: DesktopBrowserAnnotationCommand) {
  for (const listener of [...commandListeners]) listener(command)
}

export function subscribeBrowserAnnotationCommands(listener: CommandListener) {
  commandListeners.add(listener)
  return () => { commandListeners.delete(listener) }
}

export function focusBrowserAnnotationComposer() {
  for (const listener of [...focusListeners]) listener()
}

export function subscribeBrowserAnnotationFocus(listener: FocusListener) {
  focusListeners.add(listener)
  return () => { focusListeners.delete(listener) }
}

export function useBrowserAnnotationFocus(ref: RefObject<HTMLElement | null>) {
  useEffect(() => subscribeBrowserAnnotationFocus(() => ref.current?.focus({ preventScroll: true })), [ref])
}

export function browserAnnotationPrompt(
  annotations: readonly BrowserAnnotationDraft[],
  body: string,
  options: { includePageInfo?: boolean } = {},
) {
  const included = annotations.filter(annotation => annotation.included !== false)
  const blocks = included.map(annotation => {
    const lines = [
      `[Browser annotation ${annotation.number}: ${annotation.label}]`,
      `Page: ${annotation.url}`,
    ]
    if (options.includePageInfo) {
      if (annotation.pageTitle) lines.push(`Page title: ${annotation.pageTitle}`)
      lines.push(`Viewport: ${annotation.viewport.width} × ${annotation.viewport.height}`)
    }
    if (annotation.note.trim()) lines.push(`Note: ${annotation.note.trim()}`)
    if (annotation.kind === 'element') {
      if (annotation.element) lines.push(`Element: ${annotation.element}`)
      if (annotation.selector) lines.push(`Selector: ${annotation.selector}`)
      if (annotation.context?.styles && Object.keys(annotation.context.styles).length > 0) {
        lines.push(`Computed styles: ${Object.entries(annotation.context.styles)
          .map(([name, value]) => `${name}: ${value}`).join('; ')}`)
      }
      if (annotation.context?.ancestors?.length) {
        lines.push(`Ancestors: ${annotation.context.ancestors.join(' ← ')}`)
      }
      if (annotation.context?.siblings?.length) {
        lines.push(`Siblings: ${annotation.context.siblings.join(' | ')}`)
      }
    }
    if (annotation.kind === 'drawing' && annotation.shape) lines.push(`Drawing: ${annotation.shape}`)
    if (annotation.kind === 'text' && annotation.text) lines.push(`Text: ${annotation.text}`)
    lines.push(`Bounds: ${Math.round(annotation.rect.x)}, ${Math.round(annotation.rect.y)} · ${Math.round(annotation.rect.width)} × ${Math.round(annotation.rect.height)}`)
    return lines.join('\n')
  })
  return [...blocks, body.trim()].filter(Boolean).join('\n\n')
}

export function browserAnnotationAttachments(annotations: readonly BrowserAnnotationDraft[]): AttachmentDraft[] {
  return annotations.flatMap(annotation => {
    if (annotation.included === false || !annotation.screenshot) return []
    const extension = annotation.screenshot.mimeType === 'image/jpeg' ? 'jpg' : 'png'
    return [{
      id: `browser-annotation-${annotation.id}`,
      type: 'image' as const,
      name: `browser-annotation-${annotation.number}.${extension}`,
      mime_type: annotation.screenshot.mimeType,
      data: annotation.screenshot.data,
    }]
  })
}

function decodeBase64(data: string) {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function browserAnnotationFiles(annotations: readonly BrowserAnnotationDraft[]): File[] {
  return annotations.flatMap(annotation => {
    if (annotation.included === false || !annotation.screenshot) return []
    const extension = annotation.screenshot.mimeType === 'image/jpeg' ? 'jpg' : 'png'
    return [new File([decodeBase64(annotation.screenshot.data)], `browser-annotation-${annotation.number}.${extension}`, {
      type: annotation.screenshot.mimeType,
    })]
  })
}

export function browserAnnotationHasImages(annotations: readonly BrowserAnnotationDraft[]) {
  return annotations.some(annotation => annotation.included !== false && annotation.screenshot)
}

export function useBrowserAnnotationDrafts(active: boolean, key: string | null) {
  const [byKey, setByKey] = useState<Record<string, BrowserAnnotationDraft[]>>({})
  const byKeyRef = useRef(byKey)
  byKeyRef.current = byKey
  const loadedScopes = useRef(new Set<string>())
  const current = useMemo(() => key ? byKey[key] ?? [] : [], [byKey, key])
  const replace = useCallback((
    value: BrowserAnnotationDraft[] | ((previous: BrowserAnnotationDraft[]) => BrowserAnnotationDraft[]), targetScope = key,
  ) => {
    if (!targetScope) return
    setByKey(previous => {
      const currentValue = previous[targetScope] ?? []
      const next = typeof value === 'function' ? value(currentValue) : value
      return next === currentValue ? previous : { ...previous, [targetScope]: next }
    })
  }, [key])

  // Restore unsent annotations after a reload and persist every edit locally.
  useEffect(() => {
    if (!key || loadedScopes.current.has(key)) return
    loadedScopes.current.add(key)
    try {
      const restored = restoreBrowserAnnotationDrafts(localStorage.getItem(browserAnnotationStorageKey(key)))
      if (!restored.length) return
      setByKey(previous => previous[key]?.length ? previous : { ...previous, [key]: restored })
      emitBrowserAnnotationCommand({ type: 'restore', annotations: restored })
    } catch {
      // Storage unavailable: keep the session-only behavior.
    }
  }, [key])

  useEffect(() => {
    for (const [scope, drafts] of Object.entries(byKey)) {
      try {
        const storageKey = browserAnnotationStorageKey(scope)
        if (drafts.length) localStorage.setItem(storageKey, serializeBrowserAnnotationDrafts(drafts))
        else localStorage.removeItem(storageKey)
      } catch {
        // Quota or private-mode failures must never break annotation editing.
      }
    }
  }, [byKey])

  useEffect(() => {
    if (!active || !key) return
    return subscribeBrowserAnnotationEvents(event => {
      if (event.type === 'created') {
        replace(previous => previous.some(annotation => annotation.id === event.annotation.id)
          ? previous.map(annotation => annotation.id === event.annotation.id
            ? { ...annotation, ...event.annotation, included: annotation.included }
            : annotation)
          : previous.length >= desktopBrowserAnnotationLimit
            ? previous
            : [...previous, { ...event.annotation, included: true }])
        return
      }
      if (event.type === 'updated') {
        replace(previous => previous.map(annotation => annotation.id === event.annotation.id
          ? {
              ...annotation, ...event.annotation,
              screenshot: event.annotation.screenshot ?? annotation.screenshot,
              included: annotation.included,
            }
          : annotation))
        return
      }
      if (event.type === 'removed') {
        replace(previous => previous.filter(annotation => annotation.id !== event.id))
        return
      }
      if (event.type === 'cleared') replace([])
    })
  }, [active, key, replace])

  const updateNote = useCallback((id: string, note: string) => {
    const value = note.slice(0, browserAnnotationNoteLimit)
    replace(previous => previous.map(annotation => annotation.id === id ? { ...annotation, note: value } : annotation))
    emitBrowserAnnotationCommand({ type: 'update-note', id, note: value })
  }, [replace])

  const setIncluded = useCallback((id: string, included: boolean) => {
    replace(previous => previous.map(annotation => annotation.id === id ? { ...annotation, included } : annotation))
  }, [replace])

  const remove = useCallback((id: string) => {
    replace(previous => previous.filter(annotation => annotation.id !== id))
    emitBrowserAnnotationCommand({ type: 'remove', id })
  }, [replace])

  const clear = useCallback(() => {
    replace([])
    emitBrowserAnnotationCommand({ type: 'clear' })
  }, [replace])

  const removeSent = useCallback((sent: readonly BrowserAnnotationDraft[], targetScope = key) => {
    if (!targetScope) return
    const currentValue = byKeyRef.current[targetScope] ?? []
    const next = removeSentBrowserAnnotations(currentValue, sent)
    if (next.length === currentValue.length) return
    const remaining = new Set(next.map(annotation => annotation.id))
    const removedIds = currentValue.filter(annotation => !remaining.has(annotation.id))
      .map(annotation => annotation.id)
    replace(next, targetScope)
    for (const id of removedIds) emitBrowserAnnotationCommand({ type: 'remove', id })
  }, [key, replace])

  return { annotations: current, replace, updateNote, setIncluded, remove, clear, removeSent }
}

export function mergeBrowserAnnotationDrafts(
  previous: readonly BrowserAnnotationDraft[], incoming: readonly BrowserAnnotationDraft[],
) {
  const byId = new Map(previous.map(annotation => [annotation.id, annotation]))
  for (const annotation of incoming) byId.set(annotation.id, annotation)
  return [...byId.values()].slice(-desktopBrowserAnnotationLimit)
}
