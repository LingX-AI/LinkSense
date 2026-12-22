import { useEffect, useState } from 'react'

export const APPROVAL_POINTER_ARM_MS = 300

/** Login and browser permission prompts ignore clicks during their entrance to prevent accidental approval. */
export function blocksApprovalPointerClick(armed: boolean, clickDetail: number): boolean {
  return !armed && clickDetail > 0
}

export function usePointerArmed(delay = APPROVAL_POINTER_ARM_MS): boolean {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), Math.max(0, delay))
    return () => window.clearTimeout(timer)
  }, [delay])
  return armed
}
