import {
  useCallback,
  useRef,
  useState,
  type DragEvent,
} from 'react'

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

/** Shared send-button contract. A local composer may interrupt while streaming. */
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
    event.preventDefault()
    if (!disabled) setDragging(true)
  }
  const dragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
  }
  const dragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false)
    }
  }
  const drop = (event: DragEvent<HTMLElement>) => {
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
  onSend: () => Promise<boolean>
  /** Runs after success or failure, e.g. restoring focus. */
  onSettled?: () => void
}

/** Shared single-flight send behavior for local and cloud composers. */
export function useComposerSubmission({
  enabled,
  onSend,
  onSettled,
}: SubmissionOptions) {
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)

  const submit = useCallback(async (): Promise<boolean> => {
    if (!enabled || inFlight.current) return false
    inFlight.current = true
    setSubmitting(true)
    try {
      return await onSend()
    } finally {
      inFlight.current = false
      setSubmitting(false)
      onSettled?.()
    }
  }, [enabled, onSend, onSettled])

  return { submitting, submit }
}
