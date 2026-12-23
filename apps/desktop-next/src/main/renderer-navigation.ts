/** Renderer pages that may hold the preload bridge: packaged file URL or the dev server origin. */
export function isTrustedRendererUrl(url: string, devUrl?: string): boolean {
  const parsed = URL.parse(url)
  if (!parsed) return false
  if (parsed.protocol === 'file:') return true
  if (!devUrl) return false
  const dev = URL.parse(devUrl)
  return dev !== null && parsed.origin === dev.origin
}

/** Same-document navigation (hash changes) is fine; cross-document must not replace the app shell. */
export function shouldAllowMainFrameNavigation(currentUrl: string, targetUrl: string): boolean {
  const current = URL.parse(currentUrl)
  const target = URL.parse(targetUrl)
  if (!current || !target) return false
  return current.protocol === target.protocol &&
    current.host === target.host &&
    current.pathname === target.pathname &&
    current.search === target.search
}
