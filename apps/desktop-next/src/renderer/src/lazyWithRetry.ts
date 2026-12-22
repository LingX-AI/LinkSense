import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

/** Bounded retries before a chunk failure reaches the nearest error boundary. */
export const LAZY_RETRY_LIMIT = 3
export const LAZY_RETRY_DELAY_MS = 250

type Wait = (ms: number) => Promise<void>

const sleep: Wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Import a module chunk, retrying transient failures (dev server restarting,
 * slow disk, an update swapping chunks mid-session). Gives up after `retries`
 * and rethrows the last error so the surface's error boundary can recover.
 */
export async function importWithRetry<T>(
  loader: () => Promise<T>,
  options: { retries?: number; delayMs?: number; wait?: Wait } = {},
): Promise<T> {
  const retries = Math.max(0, options.retries ?? LAZY_RETRY_LIMIT)
  const delayMs = Math.max(0, options.delayMs ?? LAZY_RETRY_DELAY_MS)
  const wait = options.wait ?? sleep
  let lastError: unknown
  for (let attempt = 0; ; attempt++) {
    try {
      return await loader()
    } catch (error) {
      lastError = error
      if (attempt >= retries) throw lastError
      if (delayMs > 0) await wait(delayMs)
    }
  }
}

/** Pull a named component export out of a lazily imported module. */
export function resolveNamedComponent<T extends ComponentType<any>>(module: object, name: string): T {
  const component = (module as Record<string, unknown>)[name]
  if (typeof component !== 'function' && (typeof component !== 'object' || component === null)) {
    throw new Error(`Lazy module is missing component export "${name}"`)
  }
  return component as T
}

/**
 * React.lazy wrapper for code-split screens. Unlike bare lazy() it retries
 * chunk import failures instead of immediately tearing down the route.
 */
export function lazyNamed<T extends ComponentType<any>>(
  loader: () => Promise<object>,
  name: string,
  options?: { retries?: number; delayMs?: number; wait?: Wait },
): LazyExoticComponent<T> {
  return lazy(async () => {
    const module = await importWithRetry(loader, options)
    return { default: resolveNamedComponent<T>(module, name) }
  })
}