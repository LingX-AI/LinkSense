import { useEffect, useRef, useState } from 'react'
import type { ConversationSessionStats } from '@linksense/shared'

export function useCloudSessionStats(
  id: string | null, account: string | null, enabled: boolean, running: boolean, lastSettledTurnId?: string,
) {
  const scope = id && account ? `${account}:${id}` : null
  const observed = useRef<{ scope: string; lastSettledTurnId?: string } | null>(null)
  const [result, setResult] = useState<{ scope: string; stats: ConversationSessionStats | null } | null>(null)
  useEffect(() => {
    if (!enabled || !scope || !id || !account || (running && observed.current?.scope === scope &&
        observed.current.lastSettledTurnId === lastSettledTurnId)) return
    let active = true
    void window.linksense.linksenseCloudSessionStats(id, account).then(stats => {
      if (!active) return
      observed.current = { scope, lastSettledTurnId }
      setResult({ scope, stats })
    }, () => {
      // Optional metadata must never block the conversation.
    })
    return () => { active = false }
  }, [enabled, scope, id, account, running, lastSettledTurnId])
  return result?.scope === scope ? result.stats : null
}
