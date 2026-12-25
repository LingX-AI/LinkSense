/**
 * Claude Code-style transcript verbosity modes, persisted per device:
 * - `normal`: answers plus collapsed work summaries (LinkSense's default).
 * - `thinking`: opens work disclosures with saved reasoning visible; tool groups stay summarized.
 * - `verbose`: opens work disclosures, tool groups, and tool details for full auditing.
 */

export type TranscriptViewMode = 'normal' | 'thinking' | 'verbose'

export const TRANSCRIPT_VIEW_KEY = 'linksense.transcriptView'
export const TRANSCRIPT_VIEWS: readonly TranscriptViewMode[] = ['normal', 'thinking', 'verbose']

export function isTranscriptViewMode(value: unknown): value is TranscriptViewMode {
  return value === 'normal' || value === 'thinking' || value === 'verbose'
}

export function readTranscriptView(storage?: Pick<Storage, 'getItem'> | null): TranscriptViewMode {
  const store = storage ?? safeLocalStorage()
  if (!store) return 'normal'
  try {
    const raw = store.getItem(TRANSCRIPT_VIEW_KEY)
    return isTranscriptViewMode(raw) ? raw : 'normal'
  } catch {
    return 'normal'
  }
}

export function writeTranscriptView(mode: TranscriptViewMode, storage?: Pick<Storage, 'setItem'> | null): void {
  const store = storage ?? safeLocalStorage()
  if (!store || !isTranscriptViewMode(mode)) return
  try {
    store.setItem(TRANSCRIPT_VIEW_KEY, mode)
  } catch {
    // Storage full or unavailable: keep the in-memory preference working.
  }
}

export function nextTranscriptView(mode: TranscriptViewMode): TranscriptViewMode {
  const index = TRANSCRIPT_VIEWS.indexOf(mode)
  return TRANSCRIPT_VIEWS[(index + 1) % TRANSCRIPT_VIEWS.length]
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Matches Claude Code's Ctrl+O transcript cycling without stealing composer/editor chords. */
export function isTranscriptCycleShortcut(
  event: Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>,
): boolean {
  return event.key.toLowerCase() === 'o'
    && event.ctrlKey
    && !event.metaKey
    && !event.altKey
    && !event.shiftKey
    && !event.isComposing
    && event.keyCode !== 229
    && !event.defaultPrevented
}
