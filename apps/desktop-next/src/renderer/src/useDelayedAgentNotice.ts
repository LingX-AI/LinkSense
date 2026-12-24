import { useEffect, useState } from 'react'

/** Delay transient lifecycle states so normal agent restarts never flash in the composer. */
export function useDelayedAgentNotice<T extends { kind: string; issue: { messageKey: string; actions: readonly string[] } }>(
  notice: T | null,
  suppressed: boolean,
  delayMs = 400,
): T | null {
  const key = notice
    ? `${notice.kind}:${notice.issue.messageKey}:${notice.issue.actions.join(',')}`
    : null
  const [visibleKey, setVisibleKey] = useState<string | null>(null)
  useEffect(() => {
    if (!key || suppressed) {
      setVisibleKey(null)
      return
    }
    const timer = window.setTimeout(() => setVisibleKey(key), delayMs)
    return () => window.clearTimeout(timer)
  }, [key, suppressed, delayMs])
  return key && !suppressed && visibleKey === key ? notice : null
}
