import type { TFunction } from 'i18next'
import { useRef, useState } from 'react'

export type StopDevServer = (id: string) => Promise<void>

export function useDevServerStop(id: string | undefined, onStop: StopDevServer | undefined) {
  const [stopping, setStopping] = useState(false)
  const busy = useRef(false)
  const stop = async () => {
    if (!id || !onStop || busy.current) return
    busy.current = true
    setStopping(true)
    try {
      await onStop(id)
    } finally {
      busy.current = false
      setStopping(false)
    }
  }
  return { stopping, stop }
}

export function devServerText(t: TFunction, key: string, fallback: string): string {
  const canonical = `chat.devServer.${key}`
  const value = t(canonical, { defaultValue: '' })
  if (value !== canonical && value.trim()) return value
  const legacy = `chat.composer.devServer.${key}`
  const legacyValue = t(legacy, { defaultValue: fallback })
  return legacyValue === legacy || !legacyValue.trim() ? fallback : legacyValue
}
