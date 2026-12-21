import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import {
  browserAnnotationNoteLimit, desktopBrowserAnnotationLimit,
  type BrowserAnnotationDraft, type DesktopBrowserAnnotationCommand,
  type DesktopBrowserAnnotationPageEvent,
} from '../../shared/in-app-browser.ts'
import type { AttachmentDraft } from './attachmentDrafts'

type PageListener = (event: DesktopBrowserAnnotationPageEvent) => void
type CommandListener = (command: DesktopBrowserAnnotationCommand) => void
type FocusListener = () => void
const pageListeners = new Set<PageListener>()
const commandListeners = new Set<CommandListener>()
const focusListeners = new Set<FocusListener>()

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
  annotations: readonly BrowserAnnotationDraft[], body: string,
) {
  const included = annotations.filter(annotation => annotation.included !== false)
  const blocks = included.map(annotation => {
    const lines = [
      `[Browser annotation ${annotation.number}: ${annotation.label}]`,
      `Page: ${annotation.url}`,
    ]
    if (annotation.note.trim()) lines.push(`Note: ${annotation.note.trim()}`)
    if (annotation.kind === 'element') {
      if (annotation.element) lines.push(`Element: ${annotation.element}`)
      if (annotation.selector) lines.push(`Selector: ${annotation.selector}`)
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

  return { annotations: current, replace, updateNote, setIncluded, remove, clear }
}

export function mergeBrowserAnnotationDrafts(
  previous: readonly BrowserAnnotationDraft[], incoming: readonly BrowserAnnotationDraft[],
) {
  const byId = new Map(previous.map(annotation => [annotation.id, annotation]))
  for (const annotation of incoming) byId.set(annotation.id, annotation)
  return [...byId.values()].slice(-desktopBrowserAnnotationLimit)
}
