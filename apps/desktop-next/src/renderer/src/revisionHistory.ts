import { z } from 'zod'
import { maxWorkbookBytes } from '../../shared/spreadsheet.ts'
import type { PreviewSnapshot, WorkbenchTab } from './workbenchTabs'

type LocalTab = Exclude<WorkbenchTab, { kind: 'browser' }>
const maxLength = 1024 * 1024
const schema = z.union([
  z.strictObject({ text: z.string().max(maxLength), truncated: z.boolean() }),
  z.strictObject({ renderedHtml: z.string().max(maxLength) }),
  z.strictObject({ workbook: z.instanceof(Uint8Array).refine(bytes => bytes.byteLength <= maxWorkbookBytes) }),
])

export function reviewSnapshot(preview: LocalTab['preview']): PreviewSnapshot | null {
  if (preview.workbook) return { workbook: preview.workbook }
  if (preview.renderedHtml && preview.renderedHtml.length <= maxLength) return { renderedHtml: preview.renderedHtml }
  if (preview.content !== null) return { text: preview.content, truncated: preview.truncated }
  return null
}

// Only explicitly reviewed local files are kept. Never cache cloud downloads, paths as URLs,
// or request bodies. At most eight previews, one per task and file, bounded by the host.
function historyStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, finish: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('linksense-reviewed-files', 1)
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('reviews', { keyPath: ['task', 'path'] })
      store.createIndex('time', 'time')
      store.createIndex('task', 'task')
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('reviews', mode)
      let value: T
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(tx.error)
      try {
        action(tx.objectStore('reviews'), result => { value = result })
      } catch (error) {
        tx.abort()
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

export function retainReviewedFile(tab: LocalTab, snapshot: PreviewSnapshot): Promise<void> {
  return historyStore('readwrite', store => {
    store.put({ task: tab.taskId, path: tab.preview.path, time: Date.now(), snapshot: schema.parse(snapshot) })
    const keys = store.index('time').getAllKeys()
    keys.onsuccess = () => {
      for (const key of keys.result.slice(0, -8)) store.delete(key)
    }
  })
}

export function lastReview(taskId: string, path: string): Promise<PreviewSnapshot | undefined> {
  return historyStore('readonly', (store, finish) => {
    const record = store.get([taskId, path])
    record.onsuccess = () => finish(schema.safeParse(record.result?.snapshot).data)
  })
}

export function forgetReviews(ids: Set<string>): Promise<void> {
  return historyStore('readwrite', store => {
    for (const id of ids) {
      const keys = store.index('task').getAllKeys(id)
      keys.onsuccess = () => {
        for (const key of keys.result) store.delete(key)
      }
    }
  })
}
