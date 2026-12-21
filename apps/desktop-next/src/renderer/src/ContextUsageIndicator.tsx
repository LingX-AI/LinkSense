import { Popover } from '@base-ui/react/popover'
import { ChevronRight, Hash } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContextDetails } from '../../shared/context-usage'
import type { AgentConfigOption } from '../../shared/protocol'
import { contextPanelRows, contextUsageCapacity, type ContextModel, type ContextPanelRow, type ContextUsage } from './contextUsage'
import { Menu } from './Menu'

interface CompactionControl {
  option: Extract<AgentConfigOption, { type: 'select' }>
  disabled: boolean
  onChange: (value: string) => void
}

function relativeCompactionTime(at: string, locale: string) {
  const elapsed = Math.max(0, (Date.now() - Date.parse(at)) / 1_000)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (elapsed >= 86_400) return format.format(-Math.floor(elapsed / 86_400), 'day')
  if (elapsed >= 3_600) return format.format(-Math.floor(elapsed / 3_600), 'hour')
  if (elapsed >= 60) return format.format(-Math.floor(elapsed / 60), 'minute')
  return format.format(0, 'second')
}

function ContextBar({ rows, total, progress }: { rows: readonly ContextPanelRow[]; total: number; progress: number }) {
  const occupied = rows.filter(row => row.kind === 'used')
  const rawProgress = occupied.reduce((sum, row) => sum + row.tokens / total * 100, 0)
  const scale = rawProgress > progress ? progress / rawProgress : 1
  let offset = 0
  const segments = occupied.map(row => {
    const x = offset
    const width = row.tokens / total * 100 * scale
    offset += width
    return { id: row.id, x, width }
  })
  return (
    <svg className="context-usage-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
      {segments.map(segment => <rect key={segment.id} data-category={segment.id}
        x={segment.x} width={segment.width} height={6} />)}
      {offset < progress && <rect data-category="other" x={offset} width={progress - offset} height={6} />}
    </svg>
  )
}

function ContextGroup({ group, tokens }: {
  group: ContextDetails['groups'][number]
  tokens: (value: number) => string
}) {
  const { t, i18n } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const count = new Intl.NumberFormat(i18n.language)
  const namedSources = group.id === 'memory_files' || group.id === 'skills' || group.id === 'custom_agents'
  return (
    <details className="context-usage-group" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={13} aria-hidden="true" />
        <span>{t('contextUsage.' + group.id)}</span>
        <span className="context-usage-count">{count.format(group.count)}</span>
      </summary>
      {expanded && <div className="context-usage-group-content">
        <ul>
          {group.items.map(item => {
            const source = item.source && namedSources
              ? t('contextUsage.source.' + item.source.toLowerCase(), { defaultValue: item.source })
              : item.source
            return (
              <li key={JSON.stringify([item.name, item.source])}>
                <span className="context-usage-item-name" title={item.name}>{item.name}</span>
                {source && <span className="context-usage-item-source" title={source}>{source}</span>}
                <span className="context-usage-item-tokens">{tokens(item.tokens)}</span>
              </li>
            )
          })}
        </ul>
        {group.count > group.items.length && <p className="context-usage-note">
          {t('contextUsage.listed', { shown: count.format(group.items.length), total: count.format(group.count) })}
        </p>}
      </div>}
    </details>
  )
}

function AutoCompactionSetting({ status, control, tokens }: {
  status: ContextDetails['autoCompact']
  control?: CompactionControl
  tokens: (value: number) => string
}) {
  const { t } = useTranslation()
  if (!status && !control) return null
  const label = (value: string) => value === 'auto' ? t('contextUsage.auto') : tokens(Number(value))
  const disabled = status?.enabled === false
  const selected = disabled ? t('contextUsage.off') : label(control?.option.current_value ?? 'auto')
  const entries = control?.option.options.map(option => ({
    id: option.value,
    label: label(option.value),
    checked: option.value === control.option.current_value,
    onSelect: option.value === control.option.current_value ? undefined : () => control.onChange(option.value),
  }))
  return (
    <div className="context-usage-compaction">
      <div className="context-usage-compaction-line">
        <span>{t('contextUsage.autoCompact')}</span>
        {control && entries?.length && !disabled ? <Menu className="context-compaction-menu"
          triggerClassName="pill context-compaction-trigger"
          trigger={<span>{selected}</span>} entries={entries} compact side="bottom" align="end"
          disabled={control.disabled} ariaLabel={t('contextUsage.autoCompactAria', { value: selected })} />
          : <span className="context-usage-count">{selected}</span>}
      </div>
      {!disabled && <p className="context-usage-note">
        {status?.thresholdTokens ? t('contextUsage.effectiveThreshold', { tokens: tokens(status.thresholdTokens) })
          : t('contextUsage.compactionDescription')}
      </p>}
    </div>
  )
}

export const ContextUsageIndicator = memo(function ContextUsageIndicator({
  usage, catalog, onOpenUsage, compaction, lastCompactedAt,
}: {
  usage: ContextUsage | null | undefined
  catalog?: readonly ContextModel[]
  onOpenUsage?: () => void
  compaction?: CompactionControl
  lastCompactedAt?: string | null
}) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const locale = i18n.language
  const numbers = useMemo(() => new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }), [locale])
  const rounded = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }), [locale])
  const fractional = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }), [locale])
  if (!usage) return null

  const { usedTokens, details, measurementMethod } = usage
  const { modelName, total } = contextUsageCapacity(usage, catalog)
  const tokens = (value: number) => numbers.format(value).replace(/K$/u, 'k')
  const progress = total === null ? 0 : Math.min(100, usedTokens / total * 100)
  const percent = total === null ? null : rounded.format(usedTokens / total)
  const amount = t('contextUsage.tokenCount', { used: tokens(usedTokens) })
  const summary = total === null ? amount :
    t('contextUsage.summary', { used: tokens(usedTokens), total: tokens(total), percent })
  const title = t(usage.request ? 'contextUsage.lastRequest' : 'contextUsage.title')
  const measurement = measurementMethod ? t('contextUsage.measurement.' + measurementMethod) : null
  const label = [usage.request ? [title, summary].join(' · ') : t('contextUsage.aria', { summary }), measurement]
    .filter(Boolean).join(' · ')
  const rows = open ? contextPanelRows(usage, total) : []
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="icon-btn context-usage-trigger" aria-label={label} data-tooltip={label}>
        {total === null ? <Hash size={14} aria-hidden="true" /> : <svg className="context-usage-ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="context-usage-track" cx="10" cy="10" r="7" fill="none" strokeWidth="3" />
          {progress > 0 && <circle className="context-usage-arc" cx="10" cy="10" r="7" fill="none"
            strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={progress + ' ' + (100 - progress)} />}
        </svg>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="menu-position" side="top" align="end" sideOffset={8} collisionPadding={10}>
          <Popover.Popup className="popover context-usage-popup" data-browser-occluder="">
            <Popover.Title className="context-usage-title">{title}</Popover.Title>
            <div className="context-usage-overview">
              <strong>{percent === null ? amount : t('contextUsage.percentUsed', { percent })}</strong>
              {total !== null && <span>{t('contextUsage.capacity', { used: tokens(usedTokens), total: tokens(total) })}</span>}
            </div>
            {(modelName || measurement) && <p className="context-usage-note">{[modelName, measurement].filter(Boolean).join(' · ')}</p>}
            {total !== null && <ContextBar rows={rows} total={total} progress={progress} />}
            <AutoCompactionSetting status={details?.autoCompact} control={compaction} tokens={tokens} />
            <dl className="context-usage-breakdown">
              {rows.map(row => (
                <div key={row.kind + ':' + row.id} className="context-usage-row" data-kind={row.kind}>
                  <dt>
                    <span className="context-usage-dot" data-category={row.id} aria-hidden="true" />
                    <span>{t('contextUsage.' + row.id)}</span>
                  </dt>
                  <dd>{tokens(row.tokens)}{total !== null && <span>{row.kind === 'deferred' || row.kind === 'included'
                    ? '—' : fractional.format(row.tokens / total)}</span>}</dd>
                </div>
              ))}
            </dl>
            {!!details?.groups.length && <div className="context-usage-groups">
              {details.groups.map(group => <ContextGroup key={group.id} group={group} tokens={tokens} />)}
            </div>}
            {(lastCompactedAt || details || onOpenUsage) && <footer className="context-usage-footer">
              {lastCompactedAt && <div className="context-usage-note">
                <time dateTime={lastCompactedAt}>
                  {t('contextUsage.lastCompacted', { when: relativeCompactionTime(lastCompactedAt, locale) })}
                </time>
              </div>}
              {details?.categories.length ? <span className="context-usage-note">{t('contextUsage.estimates')}</span> : null}
              {onOpenUsage && <Popover.Close className="btn" onClick={onOpenUsage}>{t('settings.categories.quota')}</Popover.Close>}
            </footer>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
})
