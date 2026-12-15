import { Popover } from '@base-ui/react/popover'
import { ChevronRight } from 'lucide-react'
import { memo, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContextUsage } from './contextUsage'

export const ContextUsageIndicator = memo(function ContextUsageIndicator({ usage, catalogWindow, onOpenUsage }: {
  usage: ContextUsage | null | undefined
  catalogWindow?: number | null
  onOpenUsage?: () => void
}) {
  const { t, i18n } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const breakdownId = useId()
  const total = usage?.modelContextWindow ?? catalogWindow
  if (!usage || !total || total <= 0) return null

  const { usedTokens, breakdown } = usage
  const numbers = new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 })
  const percentages = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 })
  const tokens = (value: number) => numbers.format(value).replace(/K$/u, 'k')
  const progress = Math.min(100, usedTokens / total * 100)
  const summary = t('contextUsage.summary', {
    used: tokens(usedTokens), total: tokens(total), percent: percentages.format(usedTokens / total),
  })
  const label = t('contextUsage.aria', { summary })
  const rows = breakdown ? [
    { kind: 'input', tokens: Math.max(0, breakdown.inputTokens - breakdown.cachedInputTokens) },
    { kind: 'cached', tokens: breakdown.cachedInputTokens },
    { kind: 'output', tokens: breakdown.outputTokens },
    { kind: 'reasoning', tokens: breakdown.reasoningOutputTokens },
    { kind: 'free', tokens: Math.max(0, total - usedTokens) },
  ] : []

  let offset = 0
  return (
    <Popover.Root>
      <Popover.Trigger className="icon-btn context-usage-trigger" aria-label={label} data-tooltip={label}>
        <svg className="context-usage-ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="context-usage-track" cx="10" cy="10" r="7" fill="none" strokeWidth="3" />
          {progress > 0 && <circle className="context-usage-arc" cx="10" cy="10" r="7" fill="none"
            strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={`${progress} ${100 - progress}`} />}
        </svg>
        <span aria-hidden="true">{percentages.format(usedTokens / total)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="menu-position" side="top" align="end" sideOffset={8} collisionPadding={10}>
          <Popover.Popup className="popover context-usage-popup">
            <Popover.Title className="context-usage-sr">{t('contextUsage.title')}</Popover.Title>
            {breakdown ? (
              <button type="button" className="context-usage-heading" aria-expanded={expanded}
                aria-controls={expanded ? breakdownId : undefined}
                onClick={() => setExpanded(value => !value)}>
                <span>{t('contextUsage.title')}</span><strong>{summary}</strong>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            ) : <div className="context-usage-heading"><span>{t('contextUsage.title')}</span><strong>{summary}</strong></div>}
            <svg className="context-usage-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
              {breakdown ? rows.slice(0, 3).map(row => {
                const start = offset
                const width = Math.max(0, Math.min(100 - start, row.tokens / total * 100))
                offset += width
                return <rect key={row.kind} className={`context-usage-${row.kind}`} x={start} width={width} height={6} />
              }) : <rect className="context-usage-input" width={progress} height={6} />}
            </svg>
            {expanded && breakdown && <dl id={breakdownId} className="context-usage-breakdown">
              {rows.map(row => (
                <div key={row.kind}>
                  <dt><span className={`context-usage-dot context-usage-${row.kind}`} aria-hidden="true" />{t(`contextUsage.${row.kind}`)}</dt>
                  <dd>{tokens(row.tokens)}<span>{row.kind === 'reasoning' ? '—' : percentages.format(row.tokens / total)}</span></dd>
                </div>
              ))}
            </dl>}
            {onOpenUsage && <footer className="context-usage-footer">
              <Popover.Close className="btn" onClick={onOpenUsage}>{t('settings.categories.quota')}</Popover.Close>
            </footer>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
})
