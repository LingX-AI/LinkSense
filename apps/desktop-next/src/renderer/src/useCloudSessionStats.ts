import { useEffect, useRef, useState } from 'react'
import type { ConversationSessionStats } from '@linksense/shared'

export function useCloudSessionStats(id: string | null, account: string | null, enabled: boolean, running: boolean) {
  const scope = id && account ? `${account}:${id}` : null
  const observed = useRef<string | null>(null)
  const [result, setResult] = useState<{ scope: string; stats: ConversationSessionStats | null } | null>(null)
  useEffect(() => {
    if (!enabled || !scope || !id || !account || (running && observed.current === scope)) return
    let active = true
    void window.linksense.linksenseCloudSessionStats(id, account).then(stats => {
      if (!active) return
      observed.current = scope
      setResult({ scope, stats })
    }, () => {
      // Optional metadata must never block the conversation.
    })
    return () => { active = false }
  }, [enabled, scope, id, account, running])
  return result?.scope === scope ? result.stats : null
}
