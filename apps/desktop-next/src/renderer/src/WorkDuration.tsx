import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { INTEGER_NUMBER_FORMAT, MetricNumber } from '@/components/ui/number-flow'
import { formatWorkDuration } from './messagePresentation'

const MINUTES_SLOT = '\uE000'
const SECONDS_SLOT = '\uE001'

function splitTemplate(template: string, slots: readonly string[]): string[] {
  const result = [template]
  for (const slot of slots) {
    const index = result.length - 1
    const [before, ...rest] = result[index].split(slot)
    result.splice(index, 1, before, ...rest)
  }
  return result
}

/** Live elapsed duration with rolling digits, keeping localized units intact. */
export function WorkDuration({ durationMs, className }: { durationMs: number; className?: string }) {
  const { t } = useTranslation()
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000))
  const label = formatWorkDuration(durationMs, t)
  if (totalSeconds < 1) return <span className={className}>{t('chat.duration.lessThanSecond')}</span>
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  let parts: ReactNode
  if (minutes === 0) {
    const [, after = ''] = splitTemplate(t('chat.duration.seconds', { seconds: SECONDS_SLOT }), [SECONDS_SLOT])
    parts = (
      <>
        <MetricNumber value={seconds} format={INTEGER_NUMBER_FORMAT} />
        <span>{after}</span>
      </>
    )
  } else if (seconds === 0) {
    const [, after = ''] = splitTemplate(t('chat.duration.minutes', { minutes: MINUTES_SLOT }), [MINUTES_SLOT])
    parts = (
      <>
        <MetricNumber value={minutes} format={INTEGER_NUMBER_FORMAT} />
        <span>{after}</span>
      </>
    )
  } else {
    const [, between = '', after = ''] = splitTemplate(
      t('chat.duration.minutesSeconds', { minutes: MINUTES_SLOT, seconds: SECONDS_SLOT }),
      [MINUTES_SLOT, SECONDS_SLOT],
    )
    parts = (
      <>
        <MetricNumber value={minutes} format={INTEGER_NUMBER_FORMAT} />
        <span>{between}</span>
        <MetricNumber value={seconds} format={INTEGER_NUMBER_FORMAT} />
        <span>{after}</span>
      </>
    )
  }
  return (
    <span className={className}>
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre">{parts}</span>
    </span>
  )
}