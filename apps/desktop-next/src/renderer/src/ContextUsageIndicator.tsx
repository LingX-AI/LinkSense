import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { ChevronRight, Hash } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ContextDetails } from '../../shared/context-usage'
import type { AgentConfigOption } from '../../shared/protocol'
import { contextPanelRows, contextUsageCapacity, type ContextModel, type ContextPanelRow, type ContextUsage } from './contextUsage'
import { Menu } from './Menu'
import { Button, IconButton } from '@/components/ui/button'
import { AnimatePresence, motion } from 'motion/react'
import { motionTransition } from '@/lib/motion'
import { COMPACT_NUMBER_FORMAT, MetricNumber } from '@/components/ui/number-flow'

const PERCENT_SLOT = '\uE000'
const USED_SLOT = '\uE001'
const TOTAL_SLOT = '\uE002'

const CONTEXT_TRIGGER_CLASS = 'context-compaction-trigger inline-flex items-center gap-1.5 max-w-full h-[23px] py-0 pr-[3px] pl-[7px] rounded-[9px] text-[11.5px] font-[450] text-ink whitespace-nowrap hover:not-disabled:text-ink hover:not-disabled:bg-[color-mix(in_srgb,var(--text)_5%,transparent)] data-[popup-open]:bg-hover disabled:opacity-55 [&_svg]:flex-none'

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
    <svg className="context-usage-bar block w-full h-[5px] mt-1.5 mx-0 mb-[9px] rounded-full bg-[color-mix(in_srgb,var(--text-secondary)_14%,transparent)] [&_rect]:fill-[var(--context-color,var(--brand))]" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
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
      <summary className="flex items-center gap-[5px] min-h-[23px] text-muted cursor-pointer text-[11.5px] list-none [&::-webkit-details-marker]:hidden [&>svg]:flex-none [&>svg]:transition-transform [&>svg]:duration-150 [&>svg]:ease-out">
        <ChevronRight size={13} aria-hidden="true" />
        <span>{t('contextUsage.' + group.id)}</span>
        <span className="context-usage-count ms-auto text-subtle tabular-nums">{count.format(group.count)}</span>
      </summary>
      <AnimatePresence initial={false}>
      {expanded && <motion.div className="context-usage-group-content pt-0 pr-0 pb-1 pl-[17px] [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-px [&_ul]:m-0 [&_ul]:p-0 [&_ul]:list-none [&_li]:grid [&_li]:grid-cols-[minmax(0,1fr)_auto_auto] [&_li]:items-center [&_li]:gap-1.5 [&_li]:min-h-[19px] [&_li]:text-muted [&_li]:text-[11px]"
        initial={{ opacity: 0, y: -2 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -2 }} transition={motionTransition.fast}>
        <ul>
          {group.items.map(item => {
            const source = item.source && namedSources
              ? t('contextUsage.source.' + item.source.toLowerCase(), { defaultValue: item.source })
              : item.source
            return (
              <li key={JSON.stringify([item.name, item.source])}>
                <span className="context-usage-item-name overflow-hidden text-ellipsis whitespace-nowrap">{item.name}</span>
                {source && <span className="context-usage-item-source overflow-hidden text-ellipsis whitespace-nowrap max-w-[78px] text-subtle text-[10.5px]">{source}</span>}
                <span className="context-usage-item-tokens text-muted tabular-nums whitespace-nowrap">{tokens(item.tokens)}</span>
              </li>
            )
          })}
        </ul>
        {group.count > group.items.length && <p className="context-usage-note mt-0.5 mx-0 mb-0 text-subtle text-[10.5px] leading-[1.4] [overflow-wrap:anywhere]">
          {t('contextUsage.listed', { shown: count.format(group.items.length), total: count.format(group.count) })}
        </p>}
      </motion.div>}
      </AnimatePresence>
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
    <div className="context-usage-compaction pt-0 pb-[7px] px-0 border-b border-divider">
      <div className="context-usage-compaction-line flex items-center justify-between min-h-6 gap-2 text-muted text-[11.5px]">
        <span>{t('contextUsage.autoCompact')}</span>
        {control && entries?.length && !disabled ? <Menu className="context-compaction-menu min-w-0"
          triggerClassName={CONTEXT_TRIGGER_CLASS}
          trigger={<span>{selected}</span>} entries={entries} compact side="bottom" align="end"
          disabled={control.disabled} ariaLabel={t('contextUsage.autoCompactAria', { value: selected })} />
          : <span className="context-usage-count ms-auto text-subtle tabular-nums">{selected}</span>}
      </div>
      {!disabled && <p className="context-usage-note mt-0.5 mx-0 mb-0 text-subtle text-[10.5px] leading-[1.4] [overflow-wrap:anywhere]">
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
  const amountParts = t('contextUsage.tokenCount', { used: USED_SLOT }).split(USED_SLOT)
  const percentParts = percent === null ? null : t('contextUsage.percentUsed', { percent: PERCENT_SLOT }).split(PERCENT_SLOT)
  const capacityRest = total === null ? null : t('contextUsage.capacity', { used: USED_SLOT, total: TOTAL_SLOT }).split(USED_SLOT)
  const capacityParts = capacityRest ? {
    before: capacityRest[0],
    between: (capacityRest[1] ?? '').split(TOTAL_SLOT)[0],
    after: (capacityRest[1] ?? '').split(TOTAL_SLOT)[1] ?? '',
  } : null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<IconButton size="small" className="context-usage-trigger flex-none w-7 h-7" />} aria-label={label}>
        {total === null ? <Hash size={14} aria-hidden="true" /> : <svg className="context-usage-ring w-4 h-4 -rotate-90" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="context-usage-track [stroke:var(--text-secondary)] opacity-[0.32]" cx="10" cy="10" r="7" fill="none" strokeWidth="3" />
          {progress > 0 && <motion.circle className="context-usage-arc [stroke:var(--brand)]" cx="10" cy="10" r="7" fill="none"
            strokeWidth="3" strokeLinecap="round" pathLength={100}
            initial={false} animate={{ strokeDasharray: `${progress} ${100 - progress}` }} transition={motionTransition.base} />}
        </svg>}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} collisionPadding={10}
        className="context-usage-popup w-[min(352px,var(--available-width,95vw))] py-[9px] px-2.5 rounded-xl [overscroll-behavior:contain]">
            <PopoverTitle className="context-usage-title mt-0 mx-0 mb-[7px] text-ink text-[12.5px] font-semibold leading-[18px]">{title}</PopoverTitle>
            <div className="context-usage-overview flex items-baseline justify-between gap-2.5 tabular-nums [&_strong]:text-ink [&_strong]:text-[12px] [&_strong]:font-[550] [&>span]:text-muted [&>span]:text-[11.5px]">
              <strong>
                {percent === null || !percentParts ? <>
                  <span className="sr-only">{amount}</span>
                  <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre">
                    {amountParts[0] && <span>{amountParts[0]}</span>}
                    <MetricNumber value={usedTokens} format={COMPACT_NUMBER_FORMAT} />
                    <span>{amountParts[1] ?? ''}</span>
                  </span>
                </> : <>
                  <span className="sr-only">{t('contextUsage.percentUsed', { percent })}</span>
                  <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre">
                    {percentParts[0] && <span>{percentParts[0]}</span>}
                    <MetricNumber value={progress} format={{ maximumFractionDigits: 0 }} suffix="%" />
                    <span>{percentParts[1] ?? ''}</span>
                  </span>
                </>}
              </strong>
              {total !== null && capacityParts && <span>
                <span className="sr-only">{t('contextUsage.capacity', { used: tokens(usedTokens), total: tokens(total) })}</span>
                <span aria-hidden="true" className="inline-flex items-baseline whitespace-pre">
                  {capacityParts.before && <span>{capacityParts.before}</span>}
                  <MetricNumber value={usedTokens} format={COMPACT_NUMBER_FORMAT} />
                  <span>{capacityParts.between}</span>
                  <MetricNumber value={total} format={COMPACT_NUMBER_FORMAT} />
                  <span>{capacityParts.after}</span>
                </span>
              </span>}
            </div>
            {(modelName || measurement) && <p className="context-usage-note mt-0.5 mx-0 mb-0 text-subtle text-[10.5px] leading-[1.4] [overflow-wrap:anywhere]">{[modelName, measurement].filter(Boolean).join(' · ')}</p>}
            {total !== null && <ContextBar rows={rows} total={total} progress={progress} />}
            <AutoCompactionSetting status={details?.autoCompact} control={compaction} tokens={tokens} />
            <dl className="context-usage-breakdown flex flex-col gap-0 mt-1.5 mx-0 mb-0 text-muted text-[11.5px]">
              {rows.map(row => (
                <div key={row.kind + ':' + row.id} className="context-usage-row flex items-center justify-between gap-1.5 min-h-[21px] p-0 whitespace-nowrap tabular-nums [&_dt]:flex [&_dt]:items-center [&_dt]:gap-1.5 [&_dd]:m-0 [&_dd]:inline-flex [&_dd]:items-baseline [&_dd]:gap-1.5 [&_dd]:text-muted [&_dd]:tabular-nums [&_dd]:whitespace-nowrap [&_dd_span]:min-w-[34px] [&_dd_span]:text-subtle [&_dd_span]:text-end" data-kind={row.kind}>
                  <dt>
                    <span className="context-usage-dot flex-none w-1.5 h-1.5 rounded-[2px] bg-[var(--context-color,color-mix(in_srgb,var(--text-secondary)_33%,transparent))]" data-category={row.id} aria-hidden="true" />
                    <span>{t('contextUsage.' + row.id)}</span>
                  </dt>
                  <dd>{tokens(row.tokens)}{total !== null && <span>{row.kind === 'deferred' || row.kind === 'included'
                    ? '—' : fractional.format(row.tokens / total)}</span>}</dd>
                </div>
              ))}
            </dl>
            {!!details?.groups.length && <div className="context-usage-groups mt-[7px] pt-[3px] border-t border-divider">
              {details.groups.map(group => <ContextGroup key={group.id} group={group} tokens={tokens} />)}
            </div>}
            {(lastCompactedAt || details || onOpenUsage) && <footer className="context-usage-footer flex flex-col gap-[3px] mt-[7px] pt-[7px] border-t border-divider text-subtle text-[10.5px]">
              {lastCompactedAt && <div className="context-usage-note">
                <time dateTime={lastCompactedAt}>
                  {t('contextUsage.lastCompacted', { when: relativeCompactionTime(lastCompactedAt, locale) })}
                </time>
              </div>}
              {details?.categories.length ? <span className="context-usage-note">{t('contextUsage.estimates')}</span> : null}
              {onOpenUsage && <PopoverClose render={<Button className="self-start min-h-[22px] py-px px-1.5 text-[11px]" />} onClick={onOpenUsage}>{t('settings.categories.quota')}</PopoverClose>}
            </footer>}
      </PopoverContent>
    </Popover>
  )
})
