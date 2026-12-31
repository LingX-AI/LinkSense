import {
  useCallback,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from 'react'
import type { RunningMessageAction } from '../../shared/linksense'

export function focusComposerFromToolbar(event: MouseEvent<HTMLElement>, input: HTMLElement | null) {
  if (event.button !== 0 || event.ctrlKey || event.defaultPrevented || !input || input.matches(':disabled, [aria-disabled="true"]')) return
  const target = event.target
  if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest('button')) return
  if (input.contains(target)) return

  event.preventDefault()
  input.focus({ preventScroll: true })
}

export type MessageDelivery = 'send' | RunningMessageAction
export const runningMessageActions = ['queue', 'steer'] as const satisfies readonly RunningMessageAction[]
export const runningMessageActionKey = 'linksense.running-message-action'

export function runningMessageDelivery(
  running: boolean,
  preference: RunningMessageAction,
  canSteer: boolean,
  override?: RunningMessageAction,
): MessageDelivery | null {
  if (!running) return override ? null : 'send'
  if (override === 'steer') return canSteer ? 'steer' : null
  return (override ?? preference) === 'steer' && canSteer ? 'steer' : 'queue'
}

type ComposerKey = Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'defaultPrevented'
  | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

function acceptsComposerShortcut(event: ComposerKey) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.shiftKey && !event.altKey && !event.metaKey
}

// Match LinkSense Web's plain Enter shortcut, including the final IME candidate key.
export function composerShortcut(event: ComposerKey) {
  if (!acceptsComposerShortcut(event) || event.ctrlKey) return null
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') return event.key
  if (event.repeat) return null
  return event.key === 'Enter' || event.key === 'Escape' || event.key === 'Tab' ||
    event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? event.key : null
}

export function composerGuideShortcut(event: ComposerKey): boolean {
  return acceptsComposerShortcut(event) && event.ctrlKey && !event.repeat && event.key === 'Enter'
}

/** Several independent paste/drop batches can settle in a different order. */
export function usePendingAttachments() {
  const [count, setCount] = useState(0)
  const track = async <T,>(action: () => T | Promise<T>): Promise<T> => {
    setCount(previous => previous + 1)
    try {
      return await action()
    } finally {
      setCount(previous => previous - 1)
    }
  }
  return { pending: count > 0, track }
}

interface DropOptions {
  disabled: boolean
  onFiles: (files: File[]) => void
}

export interface ComposerSendState {
  /** The backend cannot accept a turn at all. Local streaming is not unavailable. */
  unavailable: boolean
  /** Cloud tasks reject a second turn while one is running. */
  busy: boolean
  submitting: boolean
  uploading: boolean
  hasContent: boolean
}

/** Shared send-button contract. A supported native steer is a continuation of the active turn. */
export function composerCanSend({
  unavailable,
  busy,
  submitting,
  uploading,
  hasContent,
}: ComposerSendState): boolean {
  return !unavailable && !busy && !submitting && !uploading && hasContent
}

/** Shared drag-and-drop attachment behavior for local and cloud composers. */
export function useComposerDrop({ disabled, onFiles }: DropOptions) {
  const [dragging, setDragging] = useState(false)

  const dragEnter = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    if (!disabled) setDragging(true)
  }
  const dragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
  }
  const dragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false)
    }
  }
  const drop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setDragging(false)
    if (disabled) return
    const files = [...event.dataTransfer.files]
    if (files.length > 0) onFiles(files)
  }

  return {
    dragging,
    dragHandlers: {
      onDragEnter: dragEnter,
      onDragOver: dragOver,
      onDragLeave: dragLeave,
      onDrop: drop,
    },
  }
}

interface SubmissionOptions {
  /** Content and mode are ready; submitting itself is handled by this hook. */
  enabled: boolean
  onSend: (override?: RunningMessageAction) => Promise<boolean>
}

/** Shared single-flight send behavior for local and cloud composers. */
export function useComposerSubmission({
  enabled,
  onSend,
}: SubmissionOptions) {
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)

  const submit = useCallback(async (override?: RunningMessageAction): Promise<boolean> => {
    if (!enabled || inFlight.current) return false
    inFlight.current = true
    setSubmitting(true)
    try {
      return await onSend(override)
    } finally {
      inFlight.current = false
      setSubmitting(false)
    }
  }, [enabled, onSend])

  return { submitting, submit }
}
