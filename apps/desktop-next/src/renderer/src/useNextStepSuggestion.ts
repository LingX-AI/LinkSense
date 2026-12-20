import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentId } from '../../shared/protocol'
import type { NextStepSuggestionInput } from '../../shared/next-step-suggestion'

type SuggestionTarget = Omit<NextStepSuggestionInput, 'requestId'>

export function useNextStepSuggestion(enabled: boolean) {
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const requestId = useRef<string | null>(null)
  const sequence = useRef(0)
  const lastTarget = useRef<string | null>(null)

  const clear = useCallback(() => {
    sequence.current += 1
    const current = requestId.current
    requestId.current = null
    lastTarget.current = null
    setSuggestion(null)
    if (current) void window.linksense.cancelNextStepSuggestion(current).catch(() => undefined)
  }, [])

  const request = useCallback((target: SuggestionTarget & { agent?: AgentId }) => {
    if (!enabled) return
    const targetKey = `${target.location}:${target.targetId}:${target.turnId}`
    if (lastTarget.current === targetKey) return
    clear()
    lastTarget.current = targetKey
    const id = crypto.randomUUID()
    const currentSequence = ++sequence.current
    requestId.current = id
    void window.linksense.nextStepSuggestion({ ...target, requestId: id }).then(result => {
      if (sequence.current !== currentSequence || requestId.current !== id) return
      requestId.current = null
      setSuggestion(result.suggestion)
    }).catch(() => {
      if (sequence.current === currentSequence && requestId.current === id) {
        requestId.current = null
        setSuggestion(null)
      }
    })
  }, [clear, enabled])

  useEffect(() => {
    if (!enabled) clear()
    return () => clear()
  }, [clear, enabled])

  return { suggestion, request, clear }
}
