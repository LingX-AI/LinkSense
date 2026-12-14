import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DesktopHandoffState } from '../../shared/linksense'

export function HandoffStatus({ taskId }: { taskId: string }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<DesktopHandoffState | null>(null)
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const current = ++generation
      void window.linksense.desktopHandoffStatus(taskId).then(
        result => { if (current === generation) setStatus(result) },
        () => { if (current === generation) setStatus(null) },
      )
    }
    const unsubscribe = window.linksense.onDesktopHandoffStatus(refresh)
    refresh()
    return () => { ++generation; unsubscribe() }
  }, [taskId])

  if (!status?.task || !status.deviceName) return null
  const state = status.connected ? status.task : 'offline'
  return (
    <span title={t(status.connected ? 'settings.handoff.connected' : 'settings.handoff.disconnected', { name: status.deviceName })}>
      · {t(`settings.handoff.${state}`)}
    </span>
  )
}
