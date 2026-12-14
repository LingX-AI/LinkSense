import { useLayoutEffect, useRef } from 'react'
import { saveDraft } from './taskDrafts'

// Keep keystrokes off the disk path. Flush on navigation, close or renderer reload.
export function useDraftStorage(
  key: string | null,
  text: string,
  files: readonly { name: string }[],
  projectId?: string | null,
) {
  const latest = useRef({ text, files, projectId })
  useLayoutEffect(() => {
    if (!key) return
    const commit = () => {
      const draft = latest.current
      saveDraft(localStorage, key, {
        text: draft.text, fileNames: draft.files.map(file => file.name),
        projectId: draft.projectId ?? undefined,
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
    latest.current = { text, files, projectId }
    const timer = window.setTimeout(() => {
      saveDraft(localStorage, key, {
        text, fileNames: files.map(file => file.name), projectId: projectId ?? undefined,
      })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [files, key, projectId, text])
}
