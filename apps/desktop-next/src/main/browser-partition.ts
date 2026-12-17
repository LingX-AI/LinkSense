import { createHash } from 'node:crypto'

export function inAppBrowserPartition(scopeId: string): string {
  const digest = createHash('sha256').update(scopeId).digest('hex').slice(0, 32)
  return `persist:linksense-in-app-browser-${digest}`
}
