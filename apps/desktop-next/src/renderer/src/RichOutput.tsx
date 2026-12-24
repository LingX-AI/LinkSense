import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  parseRichOutput,
  richOutputChartData,
  richOutputText,
  type RichOutput,
  type RichOutputProps,
} from '@linksense/shared'
import { useTranslation } from 'react-i18next'
import type { ArtifactPreview } from '../../shared/protocol'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import { cloudFileReference } from './cloudFileTabs'
import { useOnceInView } from './useOnceInView'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'

export interface RichOutputContextValue {
  files: readonly LinkSenseCloudFile[]
  onOpenFile?: (file: LinkSenseCloudFile) => void
  renderCitation?: (number: number) => ReactNode
}

const RichOutputContext = createContext<RichOutputContextValue>({ files: [] })

const RICH_SECTION_CLASS = 'rich-output-section min-w-0 grid gap-[9px]'
const RICH_HEADING_CLASS = 'm-0 text-[14px] font-[650]'
const RICH_TEXT_CLASS = 'rich-output-text m-0 whitespace-pre-wrap [overflow-wrap:anywhere]'
const RICH_EMPTY_CLASS = 'rich-output-empty m-0 text-muted text-[12px]'
const RICH_HINT_CLASS = 'rich-output-hint m-0 text-muted text-[12px]'
const RICH_DISCLOSURE_CLASS = 'rich-output-disclosure border-t border-edge'
const RICH_BUTTON_CLASS = 'border border-edge bg-transparent rounded-[7px] py-1.5 px-[9px] text-muted cursor-pointer whitespace-nowrap'

export function RichOutputProvider({
  files,
  onOpenFile,
  renderCitation,
  children,
}: RichOutputContextValue & { children: ReactNode }) {
  const value = useMemo(() => ({ files, onOpenFile, renderCitation }), [files, onOpenFile, renderCitation])
  return <RichOutputContext.Provider value={value}>{children}</RichOutputContext.Provider>
}

function elementProps<K extends keyof typeof import('@linksense/shared').richOutputComponents>(
  element: { props: Record<string, unknown> },
): RichOutputProps<K> {
  return element.props as RichOutputProps<K>
}

function RichText({ children }: { children: ReactNode }) {
  return <p className={RICH_TEXT_CLASS}>{children}</p>
}

function EmptyState() {
  const { t } = useTranslation()
  return <p className={RICH_EMPTY_CLASS}>{t('richOutput.empty')}</p>
}

function KeyValue({ props }: { props: RichOutputProps<'KeyValue'> }) {
  const { t, i18n } = useTranslation()
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 21 })
  return (
    <section className={RICH_SECTION_CLASS} aria-label={props.title}>
      <h3 className={RICH_HEADING_CLASS}>{props.title}</h3>
      {props.items.length === 0 ? <EmptyState /> : (
        <dl className="rich-output-key-values m-0 border-t border-divider [&>div]:grid [&>div]:grid-cols-[minmax(100px,1fr)_minmax(0,2fr)] [&>div]:gap-3 [&>div]:py-2 [&>div]:border-b [&>div]:border-divider max-[680px]:[&>div]:grid-cols-[minmax(80px,1fr)_minmax(0,1.6fr)] [&_dt]:text-muted [&_dt]:[overflow-wrap:anywhere] [&_dd]:m-0 [&_dd]:whitespace-pre-wrap [&_dd]:[overflow-wrap:anywhere]">
          {props.items.map(item => (
            <div key={item.id}>
              <dt>{item.label}</dt>
              <dd>{item.value === null ? t('richOutput.missing') : typeof item.value === 'number' ? format.format(item.value) : item.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

function Timeline({ props }: { props: RichOutputProps<'Timeline'> }) {
  return (
    <section className={RICH_SECTION_CLASS} aria-label={props.title}>
      <h3 className={RICH_HEADING_CLASS}>{props.title}</h3>
      {props.items.length === 0 ? <EmptyState /> : (
        <ol className="rich-output-timeline grid gap-[11px] m-0 pl-5 list-decimal [&_li]:grid [&_li]:gap-[3px] [&_small]:text-muted [&_small]:whitespace-pre-wrap [&_span]:text-muted [&_span]:whitespace-pre-wrap [&_strong]:[overflow-wrap:anywhere]">
          {props.items.map(item => (
            <li key={item.id}>
              {item.time && <small>{item.time}</small>}
              <strong>{item.title}</strong>
              {item.detail && <span>{item.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function Steps({ props }: { props: RichOutputProps<'Steps'> }) {
  return (
    <section className={RICH_SECTION_CLASS} aria-label={props.title}>
      <h3 className={RICH_HEADING_CLASS}>{props.title}</h3>
      {props.items.length === 0 ? <EmptyState /> : (
        <ol className="rich-output-steps grid gap-[11px] m-0 pl-5 list-decimal [&_li]:grid [&_li]:gap-[3px] [&_small]:text-muted [&_small]:whitespace-pre-wrap [&_span]:text-muted [&_span]:whitespace-pre-wrap [&_strong]:[overflow-wrap:anywhere]">
          {props.items.map(item => (
            <li key={item.id}>
              <strong>{item.title}</strong>
              {item.detail && <span>{item.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function Checklist({ props }: { props: RichOutputProps<'Checklist'> }) {
  const { t } = useTranslation()
  return (
    <section className={RICH_SECTION_CLASS} aria-label={props.title}>
      <h3 className={RICH_HEADING_CLASS}>{props.title}</h3>
      <p className={RICH_HINT_CLASS}>{t('richOutput.temporaryChecks')}</p>
      <ul className="rich-output-checklist grid gap-1.5 list-none p-0 m-0">
        {props.items.map(item => (
          <li key={item.id}>
            <label className="flex items-start gap-[9px] py-[9px] px-2.5 border border-edge rounded-[9px] cursor-pointer">
              <Checkbox />
              <span className="grid gap-[3px] min-w-0">
                <strong>{item.label}</strong>
                {item.detail && <small className="text-muted whitespace-pre-wrap">{item.detail}</small>}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Evidence({ props }: { props: RichOutputProps<'Evidence'> }) {
  const { t } = useTranslation()
  const { renderCitation } = useRichOutputContext()
  return (
    <details className={RICH_DISCLOSURE_CLASS}>
      <summary className="cursor-pointer py-2.5 font-semibold">{props.title}</summary>
      <div className="pb-3 pl-[22px] grid gap-2">
        <RichText>{props.detail}</RichText>
        {props.citations?.length ? (
          <ul className="rich-output-citations flex flex-wrap gap-[5px] list-none m-0 p-0" aria-label={t('richOutput.evidenceSources')}>
            {props.citations.map(number => (
              <li key={number}>
                {renderCitation?.(number) ?? <span className="rich-output-citation inline-flex items-center justify-center min-w-5 h-5 px-[5px] border border-[color-mix(in_srgb,var(--accent)_45%,var(--border))] rounded-full bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] text-accent text-[11px] leading-none">{number}</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  )
}

function Comparison({ props }: { props: RichOutputProps<'Comparison'> }) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState(props.options[0]?.id ?? '')
  const selected = props.options.find(option => option.id === selectedId) ?? props.options[0]
  if (!selected) return null
  return (
    <section className={RICH_SECTION_CLASS} aria-label={props.title}>
      <h3 className={RICH_HEADING_CLASS}>{props.title}</h3>
      <RadioGroup name={`rich-comparison-${props.title}`} value={selected.id} onValueChange={next => setSelectedId(String(next))} aria-label={props.title} className="rich-output-options flex-row flex-wrap gap-1.5">
        {props.options.map(option => (
          <label key={option.id} className={`inline-flex items-center gap-[7px] py-2 px-2.5 border border-edge rounded-[9px] cursor-pointer${option.id === selected.id ? ' is-selected' : ''}`}>
            <RadioGroupItem value={option.id} />
            <span>{option.title}</span>
          </label>
        ))}
      </RadioGroup>
      <div className="rich-output-comparison p-3 rounded-[10px] bg-hover">
        <RichText>{selected.description}</RichText>
        <div className="rich-output-comparison-columns grid grid-cols-2 gap-3.5 max-[680px]:grid-cols-1">
          {selected.benefits.length > 0 && <div><h4 className="m-0 mb-1 text-[12px]">{t('richOutput.benefits')}</h4><ul className="m-0 pl-[18px]">{selected.benefits.map(item => <li key={item}>{item}</li>)}</ul></div>}
          {selected.tradeoffs.length > 0 && <div><h4 className="m-0 mb-1 text-[12px]">{t('richOutput.tradeoffs')}</h4><ul className="m-0 pl-[18px]">{selected.tradeoffs.map(item => <li key={item}>{item}</li>)}</ul></div>}
        </div>
      </div>
    </section>
  )
}

function DataTable({ props, compact = false }: { props: RichOutputProps<'DataTable'>; compact?: boolean }) {
  const { t, i18n } = useTranslation()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ index: number; descending: boolean } | null>(null)
  const numberFormat = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 21 })
  const collator = new Intl.Collator(i18n.resolvedLanguage, { numeric: true, sensitivity: 'base' })
  const formatCell = (value: string | number | null, index: number) => {
    if (value === null) return t('richOutput.missing')
    if (typeof value === 'number') return numberFormat.format(value)
    if (props.columns[index]?.type === 'date') {
      const date = new Date(`${value}T00:00:00Z`)
      return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
    }
    return value
  }
  const filtered = props.filterable && query.trim()
    ? props.rows.filter(row => row.values.some((value, index) => value !== null && `${value} ${formatCell(value, index)}`.toLocaleLowerCase(i18n.resolvedLanguage).includes(query.trim().toLocaleLowerCase(i18n.resolvedLanguage))))
    : props.rows
  const ordered = sort ? [...filtered].sort((left, right) => {
    const a = left.values[sort.index]
    const b = right.values[sort.index]
    if (a === null) return b === null ? 0 : 1
    if (b === null) return -1
    const compared = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b))
    return sort.descending ? -compared : compared
  }) : filtered
  return (
    <div className={`rich-output-table-wrap min-w-0 grid gap-[7px]${compact ? ' is-compact' : ''}`}>
      {props.filterable && !compact && <Input className="rich-output-filter w-[min(100%,280px)] border border-edge rounded-[7px] py-[7px] px-[9px] bg-[var(--surface)] text-ink" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('richOutput.filter', { title: props.title })} aria-label={t('richOutput.filter', { title: props.title })} />}
      {props.filterable && !compact && <p className={RICH_HINT_CLASS} role="status">{t('richOutput.rowCount', { shown: filtered.length, total: props.rows.length })}</p>}
      <div className="rich-output-table-scroll max-w-full overflow-auto border border-edge rounded-[9px]" role="region" aria-label={props.title} tabIndex={0}>
        <table className="rich-output-table w-full min-w-[420px] border-collapse text-[12px] [&_th,&_td]:py-2 [&_th,&_td]:px-2.5 [&_th,&_td]:border-b [&_th,&_td]:border-divider [&_th,&_td]:text-left [&_th,&_td]:align-top [&_th,&_td]:[overflow-wrap:anywhere] [&_th]:bg-hover [&_th]:font-semibold [&_th_button]:border-0 [&_th_button]:p-0 [&_th_button]:bg-transparent [&_th_button]:text-inherit [&_th_button]:font-inherit [&_th_button]:cursor-pointer [&_tr:last-child_td]:border-b-0">
          <thead><tr>{props.columns.map((column, index) => <th key={column.id} scope="col"><Button bare type="button" onClick={() => setSort(current => ({ index, descending: current?.index === index ? !current.descending : false }))}>{column.label}{column.unit ? ` (${column.unit})` : ''}</Button></th>)}</tr></thead>
          <tbody>{ordered.map(row => <tr key={row.id}>{props.columns.map((column, index) => <td key={column.id}>{formatCell(row.values[index] ?? null, index)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {props.rows.length === 0 || (filtered.length === 0 && <p className={RICH_EMPTY_CLASS}>{t('richOutput.noMatches')}</p>)}
    </div>
  )
}

function Chart({ props }: { props: RichOutputProps<'Chart'> }) {
  const { t, i18n } = useTranslation()
  const [showTable, setShowTable] = useState(false)
  const { series, points, stacked } = richOutputChartData(props)
  const values = points.flatMap(point => point.values.filter((value): value is number => value !== null))
  const max = Math.max(1, ...values, 0)
  const min = Math.min(0, ...values)
  const width = 640
  const height = 230
  const left = 42
  const right = 12
  const top = 16
  const bottom = 42
  const innerWidth = width - left - right
  const innerHeight = height - top - bottom
  const scaleY = (value: number) => top + ((max - value) / Math.max(1, max - min)) * innerHeight
  const zeroY = scaleY(0)
  const pointX = (index: number) => left + (points.length <= 1 ? innerWidth / 2 : (index / (points.length - 1)) * innerWidth)
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 5 })
  const colors = ['#6e56cf', '#0e7490', '#d97706', '#16a34a', '#dc2626', '#2563eb']
  return (
    <section className={RICH_SECTION_CLASS} aria-label={props.title}>
      <div className="rich-output-chart-header flex items-center justify-between gap-2.5 [&>div]:flex [&>div]:gap-[5px] [&_h3_small]:text-muted [&_h3_small]:font-normal"><h3 className={RICH_HEADING_CLASS}>{props.title} <small>({props.unit})</small></h3><div><Button bare type="button" className={`${RICH_BUTTON_CLASS}${!showTable ? ' is-selected' : ''}`} onClick={() => setShowTable(false)}>{t('richOutput.chart')}</Button><Button bare type="button" className={`${RICH_BUTTON_CLASS}${showTable ? ' is-selected' : ''}`} onClick={() => setShowTable(true)}>{t('richOutput.table')}</Button></div></div>
      {showTable ? <DataTable props={{ title: props.title, columns: [{ id: 'category', label: t('richOutput.category') }, ...series.map(item => ({ id: item.id, label: item.label, type: 'number' as const, unit: props.unit }))], rows: points.map(point => ({ id: point.id, values: [point.label, ...point.values] })) }} compact /> : (
        <div className="rich-output-chart-scroll max-w-full overflow-x-auto">
          <svg className="rich-output-chart block w-full min-w-[520px] h-[230px]" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${props.title} (${props.unit})`}>
            <line x1={left} x2={width - right} y1={zeroY} y2={zeroY} className="rich-output-chart-axis [stroke:var(--border)] [stroke-width:1]" />
            {props.kind === 'bar' ? points.map((point, pointIndex) => {
              const groupWidth = Math.max(8, innerWidth / Math.max(1, points.length) * 0.64)
              const barWidth = Math.max(4, groupWidth / (stacked ? 1 : series.length) - 2)
              let stack = 0
              return <g key={point.id}>{point.values.map((value, seriesIndex) => {
                if (value === null) return null
                const start = stacked ? stack : 0
                const end = start + value
                if (stacked) stack = end
                const y = Math.min(scaleY(start), scaleY(end))
                const h = Math.max(1, Math.abs(scaleY(start) - scaleY(end)))
                const x = pointX(pointIndex) - groupWidth / 2 + (stacked ? 0 : seriesIndex * (barWidth + 2))
                return <rect key={series[seriesIndex]?.id ?? seriesIndex} x={x} y={y} width={barWidth} height={h} rx={3} fill={colors[seriesIndex % colors.length]}><title>{`${point.label} · ${series[seriesIndex]?.label ?? props.unit}: ${format.format(value)} ${props.unit}`}</title></rect>
              })}</g>
            }) : series.map((item, seriesIndex) => {
              let path = ''
              points.forEach((point, pointIndex) => {
                const value = point.values[seriesIndex]
                if (value === null) { path = path ? `${path} ` : path; return }
                path += `${path && !path.endsWith(' ') ? 'L' : 'M'} ${pointX(pointIndex)} ${scaleY(value)} `
              })
              return <path key={item.id} d={path.trim()} fill="none" stroke={colors[seriesIndex % colors.length]} strokeWidth="2.5" />
            })}
            {points.map((point, index) => <text key={point.id} x={pointX(index)} y={height - 12} className="rich-output-chart-label [fill:var(--text-secondary)] text-[10px]" textAnchor="middle">{point.label}</text>)}
          </svg>
        </div>
      )}
      {values.length === 0 && <EmptyState />}
    </section>
  )
}

export function RichOutputResourcePreview({ file, description }: { file: LinkSenseCloudFile; description: string }) {
  const { onOpenFile } = useRichOutputContext()
  const [preview, setPreview] = useState<ArtifactPreview | null>(null)
  const [failed, setFailed] = useState(false)
  const [buttonRef, visible] = useOnceInView<HTMLButtonElement>('400px')
  const image = file.mime_type?.startsWith('image/') ?? /\.(?:png|jpe?g|gif|webp|svg)$/iu.test(file.filename)
  useEffect(() => {
    if (!image || !visible) return
    const reference = cloudFileReference(file)
    if (!reference) return
    let active = true
    void window.linksense.linksenseCloudInspectFile(reference).then(result => {
      if (active) setPreview(result)
    }).catch(() => {
      if (active) setFailed(true)
    })
    return () => { active = false }
  }, [file.conversation_id, file.filename, file.id, file.mime_type, image, visible])
  return (
    <Button bare ref={buttonRef} type="button" className="rich-output-resource min-w-0 flex items-center gap-[9px] w-full p-2 border border-edge rounded-[9px] bg-[var(--surface)] text-ink text-left cursor-pointer disabled:cursor-default disabled:opacity-70 [&_img]:block [&_img]:w-[74px] [&_img]:h-[74px] [&_img]:object-contain [&_img]:rounded-md [&_img]:bg-hover" onClick={() => onOpenFile?.(file)} disabled={!onOpenFile}>
      {image && preview?.previewUrl && !failed ? <img src={preview.previewUrl} alt={description || file.filename} loading="lazy" decoding="async" /> : <span className="rich-output-resource-icon grid place-items-center w-[74px] h-[74px] rounded-md bg-hover text-muted text-[24px]">{image ? '▧' : '↗'}</span>}
      <span className="min-w-0 grid gap-[3px]"><strong className="truncate">{description || file.filename}</strong><small className="text-muted truncate">{file.filename}</small></span>
    </Button>
  )
}

function MediaGallery({ props }: { props: RichOutputProps<'MediaGallery'> }) {
  const { files } = useRichOutputContext()
  const byId = new Map(files.map(file => [file.id.toLowerCase(), file]))
  return <section className={RICH_SECTION_CLASS} aria-label={props.title}><h3 className={RICH_HEADING_CLASS}>{props.title}</h3><div className="rich-output-gallery grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-[9px]">{props.items.map(item => { const file = byId.get(item.fileId.toLowerCase()); return file ? <RichOutputResourcePreview key={item.fileId} file={file} description={item.alt} /> : <div className="rich-output-resource is-unavailable" key={item.fileId}><span>{item.alt}</span></div> })}</div></section>
}

function ResourceList({ props }: { props: RichOutputProps<'ResourceList'> }) {
  const { files } = useRichOutputContext()
  const byId = new Map(files.map(file => [file.id.toLowerCase(), file]))
  return <section className={RICH_SECTION_CLASS} aria-label={props.title}><h3 className={RICH_HEADING_CLASS}>{props.title}</h3><div className="rich-output-resource-list grid gap-[7px]">{props.items.map(item => { const file = byId.get(item.fileId.toLowerCase()); return file ? <RichOutputResourcePreview key={item.fileId} file={file} description={item.label} /> : <div className="rich-output-resource is-unavailable" key={item.fileId}><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}</div> })}</div></section>
}

function RenderElement({ output, id }: { output: RichOutput; id: string }) {
  const element = output.spec.elements[id]
  if (!element) return null
  const children = (element.children ?? []).map(child => <RenderElement key={child} output={output} id={child} />)
  switch (element.type) {
    case 'Panel': { const props = elementProps<'Panel'>(element); return <section className="rich-output-panel min-w-0 border border-edge rounded-[14px] bg-elevated overflow-hidden" aria-label={props.title}><header className="px-4 pt-3.5 pb-2.5 border-b border-divider"><h2 className="m-0 text-[14px] font-[650]">{props.title}</h2>{props.description && <p className="mt-[5px] mb-0 text-muted whitespace-pre-wrap">{props.description}</p>}</header><div className="grid gap-4 p-4">{children}</div></section> }
    case 'Grid': { const props = elementProps<'Grid'>(element); return <div className={`rich-output-grid grid gap-3 min-w-0 columns-${props.columns}`}>{children}</div> }
    case 'Tabs': { const props = elementProps<'Tabs'>(element); return <RichTabs props={props}>{children}</RichTabs> }
    case 'Details': { const props = elementProps<'Details'>(element); return <details className={RICH_DISCLOSURE_CLASS}><summary className="cursor-pointer py-2.5 font-semibold">{props.title}</summary><div className="pb-3 pl-[22px] grid gap-2">{children}</div></details> }
    case 'Text': { const props = elementProps<'Text'>(element); return <RichText>{props.text}</RichText> }
    case 'KeyValue': return <KeyValue props={elementProps<'KeyValue'>(element)} />
    case 'Timeline': return <Timeline props={elementProps<'Timeline'>(element)} />
    case 'Steps': return <Steps props={elementProps<'Steps'>(element)} />
    case 'Checklist': return <Checklist props={elementProps<'Checklist'>(element)} />
    case 'MediaGallery': return <MediaGallery props={elementProps<'MediaGallery'>(element)} />
    case 'ResourceList': return <ResourceList props={elementProps<'ResourceList'>(element)} />
    case 'Callout': { const props = elementProps<'Callout'>(element); return <aside className={`rich-output-callout grid gap-[5px] p-3 border border-edge rounded-[10px] bg-hover [&_p]:m-0 [&_p]:whitespace-pre-wrap [&_p]:[overflow-wrap:anywhere] tone-${props.tone}`} role="note"><strong>{props.title}</strong><p>{props.text}</p></aside> }
    case 'Evidence': return <Evidence props={elementProps<'Evidence'>(element)} />
    case 'Comparison': return <Comparison props={elementProps<'Comparison'>(element)} />
    case 'Metric': { const props = elementProps<'Metric'>(element); return <section className="rich-output-metric grid gap-1 p-3 rounded-[10px] bg-hover [&_small]:text-muted [&_small]:text-[12px] [&_em]:text-muted [&_em]:text-[12px] [&_em]:not-italic [&_strong]:text-[22px] [&_strong]:font-[650] [&_strong]:tabular-nums [&_strong]:[overflow-wrap:anywhere] [&_strong_span]:text-muted [&_strong_span]:text-[13px] [&_strong_span]:font-normal [&_p]:m-0 [&_p]:text-muted [&_p]:text-[12px]"><small>{props.label}</small>{props.period && <em>{props.period}</em>}<strong>{props.value}{props.unit && <span> {props.unit}</span>}</strong>{props.comparison && <small>{props.comparison.label} {props.comparison.change > 0 ? '+' : ''}{props.comparison.change}{props.comparison.unit ? ` ${props.comparison.unit}` : ''}</small>}{props.detail && <p>{props.detail}</p>}</section> }
    case 'DataTable': { const props = elementProps<'DataTable'>(element); return <section className={RICH_SECTION_CLASS} aria-label={props.title}><h3 className={RICH_HEADING_CLASS}>{props.title}</h3><DataTable props={props} /></section> }
    case 'Chart': return <Chart props={elementProps<'Chart'>(element)} />
  }
}

function RichTabs({ props, children }: { props: RichOutputProps<'Tabs'>; children: ReactNode[] }) {
  const [active, setActive] = useState(props.tabs[0]?.id ?? '')
  const index = props.tabs.findIndex(tab => tab.id === active)
  return <section className={RICH_SECTION_CLASS} aria-label={props.title}><h3 className={RICH_HEADING_CLASS}>{props.title}</h3><Tabs value={active} onValueChange={next => setActive(String(next))} className="gap-2"><TabsList className="rich-output-tabs relative flex w-full gap-1 overflow-x-auto [&>[data-slot=tabs-indicator]]:hidden">{props.tabs.map(tab => <TabsTrigger key={tab.id} value={tab.id} className={RICH_BUTTON_CLASS}>{tab.label}</TabsTrigger>)}</TabsList><TabsContent value={active} className="mt-0">{children[index] ?? null}</TabsContent></Tabs></section>
}

function useRichOutputContext() {
  return useContext(RichOutputContext)
}

export function RichOutput({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const { t } = useTranslation()
  const output = useMemo(() => streaming ? null : parseRichOutput(source), [source, streaming])
  if (streaming) return <p className="rich-output-status m-3 p-3 border border-edge rounded-[10px] bg-hover text-muted not-prose" role="status">{t('richOutput.loading')}</p>
  if (!output) return <div className="rich-output-invalid m-3 p-3 border border-edge rounded-[10px] bg-hover text-muted not-prose" role="status"><p className="m-0 mb-2">{t('richOutput.invalid')}</p><pre className="m-0 max-h-[280px] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-[11px]">{source}</pre></div>
  return <div className="rich-output w-[min(100%,900px)] min-w-0 my-3 text-ink not-prose" data-slot="rich-output"><p className="rich-output-summary m-0 mb-3 text-muted whitespace-pre-wrap">{output.summary}</p><RenderElement output={output} id={output.spec.root} /><details className="rich-output-text-fallback mt-[9px] text-muted text-[12px]"><summary>{t('richOutput.textView')}</summary><pre className="m-0 max-h-[280px] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-[11px]">{richOutputText(output)}</pre></details></div>
}
