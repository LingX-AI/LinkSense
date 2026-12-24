import NumberFlow, { type NumberFlowProps } from '@number-flow/react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

export const COMPACT_NUMBER_FORMAT = { notation: 'compact', maximumFractionDigits: 1 } as const
export const INTEGER_NUMBER_FORMAT = { maximumFractionDigits: 0 } as const

const TRANSFORM_TIMING = { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
const OPACITY_TIMING = { duration: 220, easing: 'ease-out' }

/** Convert a token total (often stored as bigint) into a safe NumberFlow value. */
export function flowNumber(value: number | bigint): number {
  if (typeof value === 'bigint') {
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER
    if (value < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER
    return Number(value)
  }
  return Number.isFinite(value) ? value : 0
}

/**
 * Shared wrapper around NumberFlow so every animated metric inherits the app
 * locale, motion preference and a restrained, interruption-friendly timing.
 */
export function MetricNumber({ className, locales, transformTiming, opacityTiming, ...props }: NumberFlowProps) {
  const { i18n } = useTranslation()
  return (
    <NumberFlow
      {...props}
      className={cn('ls-number-flow', className)}
      locales={locales ?? i18n.resolvedLanguage ?? i18n.language}
      transformTiming={transformTiming ?? TRANSFORM_TIMING}
      opacityTiming={opacityTiming ?? OPACITY_TIMING}
      respectMotionPreference
    />
  )
}