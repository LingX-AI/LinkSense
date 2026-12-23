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

export interface RichOutputContextValue {
  files: readonly LinkSenseCloudFile[]
  onOpenFile?: (file: LinkSenseCloudFile) => void
  renderCitation?: (number: number) => ReactNode
}

const RichOutputContext = createContext<RichOutputContextValue>({ files: [] })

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
  return <p className="rich-output-text">{children}</p>
}

function EmptyState() {
  const { t } = useTranslation()
  return <p className="rich-output-empty">{t('richOutput.empty')}</p>
}

function KeyValue({ props }: { props: RichOutputProps<'KeyValue'> }) {
  const { t, i18n } = useTranslation()
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumSignificantDigits: 21 })
  return (
    <section className="rich-output-section" aria-label={props.title}>
      <h3>{props.title}</h3>
      {props.items.length === 0 ? <EmptyState /> : (
        <dl className="rich-output-key-values">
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
    <section className="rich-output-section" aria-label={props.title}>
      <h3>{props.title}</h3>
      {props.items.length === 0 ? <EmptyState /> : (
        <ol className="rich-output-timeline">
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
    <section className="rich-output-section" aria-label={props.title}>
      <h3>{props.title}</h3>
      {props.items.length === 0 ? <EmptyState /> : (
        <ol className="rich-output-steps">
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
    <section className="rich-output-section" aria-label={props.title}>
      <h3>{props.title}</h3>
      <p className="rich-output-hint">{t('richOutput.temporaryChecks')}</p>
      <ul className="rich-output-checklist">
        {props.items.map(item => (
          <li key={item.id}>
            <label>
              <input type="checkbox" />
              <span>
                <strong>{item.label}</strong>
                {item.detail && <small>{item.detail}</small>}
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
    <details className="rich-output-disclosure">
      <summary>{props.title}</summary>
      <div>
        <RichText>{props.detail}</RichText>
        {props.citations?.length ? (
          <ul className="rich-output-citations" aria-label={t('richOutput.evidenceSources')}>
            {props.citations.map(number => (
              <li key={number}>
                {renderCitation?.(number) ?? <span className="rich-output-citation">{number}</span>}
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
    <section className="rich-output-section" aria-label={props.title}>
      <h3>{props.title}</h3>
      <div className="rich-output-options" role="radiogroup" aria-label={props.title}>
        {props.options.map(option => (
          <label key={option.id} className={option.id === selected.id ? 'is-selected' : undefined}>
            <input
              type="radio"
              name={`rich-comparison-${props.title}`}
              value={option.id}
              checked={option.id === selected.id}
              onChange={() => setSelectedId(option.id)}
            />
            <span>{option.title}</span>
          </label>
        ))}
      </div>
      <div className="rich-output-comparison">
        <RichText>{selected.description}</RichText>
        <div className="rich-output-comparison-columns">
          {selected.benefits.length > 0 && <div><h4>{t('richOutput.benefits')}</h4><ul>{selected.benefits.map(item => <li key={item}>{item}</li>)}</ul></div>}
          {selected.tradeoffs.length > 0 && <div><h4>{t('richOutput.tradeoffs')}</h4><ul>{selected.tradeoffs.map(item => <li key={item}>{item}</li>)}</ul></div>}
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
    <div className={`rich-output-table-wrap${compact ? ' is-compact' : ''}`}>
      {props.filterable && !compact && <input className="rich-output-filter" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('richOutput.filter', { title: props.title })} aria-label={t('richOutput.filter', { title: props.title })} />}
      {props.filterable && !compact && <p className="rich-output-hint" role="status">{t('richOutput.rowCount', { shown: filtered.length, total: props.rows.length })}</p>}
      <div className="rich-output-table-scroll" role="region" aria-label={props.title} tabIndex={0}>
        <table className="rich-output-table">
          <thead><tr>{props.columns.map((column, index) => <th key={column.id} scope="col"><button type="button" onClick={() => setSort(current => ({ index, descending: current?.index === index ? !current.descending : false }))}>{column.label}{column.unit ? ` (${column.unit})` : ''}</button></th>)}</tr></thead>
          <tbody>{ordered.map(row => <tr key={row.id}>{props.columns.map((column, index) => <td key={column.id}>{formatCell(row.values[index] ?? null, index)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {props.rows.length === 0 || (filtered.length === 0 && <p className="rich-output-empty">{t('richOutput.noMatches')}</p>)}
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
    <section className="rich-output-section" aria-label={props.title}>
      <div className="rich-output-chart-header"><h3>{props.title} <small>({props.unit})</small></h3><div><button type="button" className={!showTable ? 'is-selected' : undefined} onClick={() => setShowTable(false)}>{t('richOutput.chart')}</button><button type="button" className={showTable ? 'is-selected' : undefined} onClick={() => setShowTable(true)}>{t('richOutput.table')}</button></div></div>
      {showTable ? <DataTable props={{ title: props.title, columns: [{ id: 'category', label: t('richOutput.category') }, ...series.map(item => ({ id: item.id, label: item.label, type: 'number' as const, unit: props.unit }))], rows: points.map(point => ({ id: point.id, values: [point.label, ...point.values] })) }} compact /> : (
        <div className="rich-output-chart-scroll">
          <svg className="rich-output-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${props.title} (${props.unit})`}>
            <line x1={left} x2={width - right} y1={zeroY} y2={zeroY} className="rich-output-chart-axis" />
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
            {points.map((point, index) => <text key={point.id} x={pointX(index)} y={height - 12} className="rich-output-chart-label" textAnchor="middle">{point.label}</text>)}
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
    <button ref={buttonRef} type="button" className="rich-output-resource" onClick={() => onOpenFile?.(file)} disabled={!onOpenFile} title={file.filename}>
      {image && preview?.previewUrl && !failed ? <img src={preview.previewUrl} alt={description || file.filename} loading="lazy" decoding="async" /> : <span className="rich-output-resource-icon">{image ? '▧' : '↗'}</span>}
      <span><strong>{description || file.filename}</strong><small>{file.filename}</small></span>
    </button>
  )
}

function MediaGallery({ props }: { props: RichOutputProps<'MediaGallery'> }) {
  const { files } = useRichOutputContext()
  const byId = new Map(files.map(file => [file.id.toLowerCase(), file]))
  return <section className="rich-output-section" aria-label={props.title}><h3>{props.title}</h3><div className="rich-output-gallery">{props.items.map(item => { const file = byId.get(item.fileId.toLowerCase()); return file ? <RichOutputResourcePreview key={item.fileId} file={file} description={item.alt} /> : <div className="rich-output-resource is-unavailable" key={item.fileId}><span>{item.alt}</span></div> })}</div></section>
}

function ResourceList({ props }: { props: RichOutputProps<'ResourceList'> }) {
  const { files } = useRichOutputContext()
  const byId = new Map(files.map(file => [file.id.toLowerCase(), file]))
  return <section className="rich-output-section" aria-label={props.title}><h3>{props.title}</h3><div className="rich-output-resource-list">{props.items.map(item => { const file = byId.get(item.fileId.toLowerCase()); return file ? <RichOutputResourcePreview key={item.fileId} file={file} description={item.label} /> : <div className="rich-output-resource is-unavailable" key={item.fileId}><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}</div> })}</div></section>
}

function RenderElement({ output, id }: { output: RichOutput; id: string }) {
  const element = output.spec.elements[id]
  if (!element) return null
  const children = (element.children ?? []).map(child => <RenderElement key={child} output={output} id={child} />)
  switch (element.type) {
    case 'Panel': { const props = elementProps<'Panel'>(element); return <section className="rich-output-panel" aria-label={props.title}><header><h2>{props.title}</h2>{props.description && <p>{props.description}</p>}</header><div>{children}</div></section> }
    case 'Grid': { const props = elementProps<'Grid'>(element); return <div className={`rich-output-grid columns-${props.columns}`}>{children}</div> }
    case 'Tabs': { const props = elementProps<'Tabs'>(element); return <RichTabs props={props}>{children}</RichTabs> }
    case 'Details': { const props = elementProps<'Details'>(element); return <details className="rich-output-disclosure"><summary>{props.title}</summary><div>{children}</div></details> }
    case 'Text': { const props = elementProps<'Text'>(element); return <RichText>{props.text}</RichText> }
    case 'KeyValue': return <KeyValue props={elementProps<'KeyValue'>(element)} />
    case 'Timeline': return <Timeline props={elementProps<'Timeline'>(element)} />
    case 'Steps': return <Steps props={elementProps<'Steps'>(element)} />
    case 'Checklist': return <Checklist props={elementProps<'Checklist'>(element)} />
    case 'MediaGallery': return <MediaGallery props={elementProps<'MediaGallery'>(element)} />
    case 'ResourceList': return <ResourceList props={elementProps<'ResourceList'>(element)} />
    case 'Callout': { const props = elementProps<'Callout'>(element); return <aside className={`rich-output-callout tone-${props.tone}`} role="note"><strong>{props.title}</strong><p>{props.text}</p></aside> }
    case 'Evidence': return <Evidence props={elementProps<'Evidence'>(element)} />
    case 'Comparison': return <Comparison props={elementProps<'Comparison'>(element)} />
    case 'Metric': { const props = elementProps<'Metric'>(element); return <section className="rich-output-metric"><small>{props.label}</small>{props.period && <em>{props.period}</em>}<strong>{props.value}{props.unit && <span> {props.unit}</span>}</strong>{props.comparison && <small>{props.comparison.label} {props.comparison.change > 0 ? '+' : ''}{props.comparison.change}{props.comparison.unit ? ` ${props.comparison.unit}` : ''}</small>}{props.detail && <p>{props.detail}</p>}</section> }
    case 'DataTable': { const props = elementProps<'DataTable'>(element); return <section className="rich-output-section" aria-label={props.title}><h3>{props.title}</h3><DataTable props={props} /></section> }
    case 'Chart': return <Chart props={elementProps<'Chart'>(element)} />
  }
}

function RichTabs({ props, children }: { props: RichOutputProps<'Tabs'>; children: ReactNode[] }) {
  const [active, setActive] = useState(props.tabs[0]?.id ?? '')
  const index = props.tabs.findIndex(tab => tab.id === active)
  return <section className="rich-output-section" aria-label={props.title}><h3>{props.title}</h3><div className="rich-output-tabs" role="tablist">{props.tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={tab.id === active} onClick={() => setActive(tab.id)}>{tab.label}</button>)}</div><div role="tabpanel">{children[index] ?? null}</div></section>
}

function useRichOutputContext() {
  return useContext(RichOutputContext)
}

export function RichOutput({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const { t } = useTranslation()
  const output = useMemo(() => streaming ? null : parseRichOutput(source), [source, streaming])
  if (streaming) return <p className="rich-output-status not-prose" role="status">{t('richOutput.loading')}</p>
  if (!output) return <div className="rich-output-invalid not-prose" role="status"><p>{t('richOutput.invalid')}</p><pre>{source}</pre></div>
  return <div className="rich-output not-prose" data-slot="rich-output"><p className="rich-output-summary">{output.summary}</p><RenderElement output={output} id={output.spec.root} /><details className="rich-output-text-fallback"><summary>{t('richOutput.textView')}</summary><pre>{richOutputText(output)}</pre></details></div>
}
