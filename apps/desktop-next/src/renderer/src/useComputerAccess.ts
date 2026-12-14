import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComputerPermissionTarget } from '../../shared/computer-permissions'
import type { ComputerStatus } from '../../shared/protocol'
import { normalizeLanguage } from './i18n/language'

function dismiss(id: string) {
  // A reload destroys the old IPC endpoint. Main also closes its panel in that case.
  return window.linksense.computerClosePermissionGuide(id).catch(() => undefined)
}

/** Scoped to the device page or a pending local Computer Use request. */
export function useComputerAccess(target: 'settings' | ComputerPermissionTarget | null) {
  const enabled = target !== null
  const { i18n } = useTranslation()
  const [status, setStatus] = useState<ComputerStatus | null>(null)
  const [checking, setChecking] = useState(enabled)
  const [guiding, setGuiding] = useState<ComputerPermissionTarget | null>(null)
  const [error, setError] = useState<'blocked' | 'guideBusy' | 'guideFailed' | null>(null)
  const [needed, setNeeded] = useState(false)
  const latestCheck = useRef<Promise<ComputerStatus | null> | null>(null)
  const active = useRef<{ id: string; permission: ComputerPermissionTarget } | null>(null)

  const refresh = useCallback(async () => {
    setChecking(true)
    const check = window.linksense.computerStatus().catch(() => null)
    latestCheck.current = check
    const next = await check
    if (latestCheck.current !== check) return
    latestCheck.current = null
    setStatus(next)
    setChecking(false)
    if (target && target !== 'settings' && next?.permissions[target] !== 'granted') setNeeded(true)
    const panel = active.current
    if (panel && next?.permissions[panel.permission] === 'granted') void dismiss(panel.id)
  }, [target])

  useEffect(() => {
    if (!enabled) return
    const check = () => { setError(null); void refresh() }
    check()
    window.addEventListener('focus', check)
    return () => {
      window.removeEventListener('focus', check)
      latestCheck.current = null
      if (active.current) void dismiss(active.current.id)
      active.current = null
    }
  }, [enabled, refresh])

  async function guide(permission: ComputerPermissionTarget) {
    if (!enabled || active.current || checking || !status?.available) return
    const id = crypto.randomUUID()
    active.current = { id, permission }
    setGuiding(permission)
    setError(null)
    const result = await window.linksense.computerOpenPermissionGuide({
      id, permission, locale: normalizeLanguage(i18n.language) ?? 'zh-CN',
    }).catch(() => 'failed' as const)
    if (active.current?.id !== id) return
    active.current = null
    setGuiding(null)
    if (result === 'blocked') setError('blocked')
    if (result === 'busy') setError('guideBusy')
    if (result === 'failed') setError('guideFailed')
    // Neither the drag nor closing the panel grants access. Check the runtime again.
    await refresh()
  }

  function stop() {
    if (active.current) void dismiss(active.current.id)
  }

  function recheck() {
    setError(null)
    void refresh()
  }

  const message = !status
    ? checking ? 'checking' : 'checkFailed'
    : status.platform !== 'darwin' ? 'nonMac' : !status.available ? 'unavailable' : null

  return { status, checking, guiding, error, message, needed, guide, stop, recheck }
}

export type ComputerAccess = ReturnType<typeof useComputerAccess>
