import { addAbortListener } from 'node:events'

/** Stop waiting while the operation finishes its own cleanup. */
export async function waitWithSignal<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: Disposable | undefined
  const aborted = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason))
  })
  try {
    return await Promise.race([operation, aborted])
  } finally {
    listener?.[Symbol.dispose]()
  }
}
