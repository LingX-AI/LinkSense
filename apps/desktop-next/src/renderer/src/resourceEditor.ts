import type { LinkSenseWebEditor } from '../../shared/linksense'

export interface ResourceEditorSession {
  target: LinkSenseWebEditor
  accountScope: string
  onReady(): void
}

/** A retry inside InlineEditor is still the same launch. Only a successful
 * load lets launchApplication discard its pending conversation ID. */
export function createResourceEditor() {
  let current: ResourceEditorSession | null = null
  let cancel: (() => void) | null = null

  return {
    get current() { return current },
    open(target: LinkSenseWebEditor, accountScope: string | null): Promise<void> {
      if (current || !accountScope || (typeof target !== 'string' && target.accountScope !== accountScope)) {
        return Promise.reject(new DOMException('', 'AbortError'))
      }
      return new Promise<void>((resolve, reject) => {
        const session: ResourceEditorSession = {
          target, accountScope,
          onReady() {
            if (current !== session) return
            cancel = null
            resolve()
          },
        }
        current = session
        cancel = () => reject(new DOMException('', 'AbortError'))
      })
    },
    /** Return whether the visible editor actually loaded and may have made changes. */
    close(session: ResourceEditorSession): boolean {
      if (session !== current) return false
      const loaded = cancel === null
      current = null
      cancel?.()
      cancel = null
      return loaded
    },
  }
}
