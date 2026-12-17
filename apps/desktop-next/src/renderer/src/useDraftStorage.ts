import { useLayoutEffect, useRef } from 'react'
import { saveDraft, type MentionSpan } from './taskDrafts'
import type { AgentId } from '../../shared/protocol'
import type { DraftQuote } from './promptQuotes'

// Keep keystrokes off the disk path. Flush on navigation, close or renderer reload.
export function useDraftStorage(
  key: string | null,
  text: string,
  files: readonly { name: string }[],
  projectId?: string | null,
  agent?: AgentId,
  quotes?: DraftQuote[],
  mentions?: MentionSpan[],
) {
  const latest = useRef({ text, files, projectId, agent, quotes, mentions })
  useLayoutEffect(() => {
    if (!key) return
    const commit = () => {
      const draft = latest.current
      saveDraft(localStorage, key, {
        text: draft.text, fileNames: draft.files.map(file => file.name),
        projectId: draft.projectId ?? undefined, agent: draft.agent, quotes: draft.quotes, mentions: draft.mentions,
      })
    }
    window.addEventListener('pagehide', commit)
    return () => {
      window.removeEventListener('pagehide', commit)
      commit()
    }
  }, [key])
  useLayoutEffect(() => {
    if (!key) return
    latest.current = { text, files, projectId, agent, quotes, mentions }
    const timer = window.setTimeout(() => {
      saveDraft(localStorage, key, {
        text, fileNames: files.map(file => file.name), projectId: projectId ?? undefined, agent, quotes, mentions,
      })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [files, key, projectId, text, agent, quotes, mentions])
}
