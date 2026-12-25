import { memo, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { maxWorkbookBytes, type PreviewData } from '../../shared/spreadsheet'
import { spreadsheetColumn } from './filePreviewPresentation'
import { IconChevronRight } from './icons'
import type { SpreadsheetInput, SpreadsheetSheet } from './spreadsheetData'
import './spreadsheetPreview.css'
import { IconButton } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

interface Props extends PreviewData {
  name: string
  extension: string
}

const pageSize = 100

function readInWorker(input: SpreadsheetInput, done: (value: SpreadsheetSheet[] | null) => void): () => void {
  let worker: Worker
  try {
    worker = new Worker(new URL('./spreadsheet.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    done(null)
    return () => {}
  }
  const timer = window.setTimeout(() => finish(null), 12_000)
  const stop = () => {
    window.clearTimeout(timer)
    worker.terminate()
  }
  const finish = (result: SpreadsheetSheet[] | null) => {
    stop()
    done(result)
  }
  worker.onmessage = (event: MessageEvent<SpreadsheetSheet[] | null>) => finish(event.data)
  worker.onerror = worker.onmessageerror = () => finish(null)
  try {
    worker.postMessage(input)
  } catch {
    finish(null)
  }
  return stop
}

export const SpreadsheetPreview = memo(function SpreadsheetPreview({ name, extension, content, workbook, truncated }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const [sheets, setSheets] = useState<SpreadsheetSheet[] | null>()
  const [active, setActive] = useState(0)
  const [start, setStart] = useState(0)
  const unavailable = extension === 'xlsx' ? !workbook : content === null

  useEffect(() => {
    if (extension === 'xlsx') {
      if (workbook) return readInWorker({ kind: 'xlsx', bytes: workbook }, setSheets)
    } else if (content !== null) {
      return readInWorker({ kind: extension === 'tsv' ? 'tsv' : 'csv', text: content, truncated }, setSheets)
    }
  }, [extension, content, workbook, truncated])

  if (unavailable || sheets === null) {
    return (
      <div className="workbench-content artifact-empty flex-1 min-h-0 overflow-auto w-full" role="alert">
        <strong>{t('filePreview.unavailableTitle')}</strong>
        <span>{extension === 'xlsx' && truncated
          ? t('spreadsheet.tooLarge', { size: maxWorkbookBytes / 1024 / 1024 })
          : t('spreadsheet.error')}</span>
      </div>
    )
  }
  if (!sheets) return <div className="workbench-content artifact-empty flex-1 min-h-0 overflow-auto w-full" role="status">{t('filePreview.preparing')}</div>

  const sheet = sheets[active]
  const columns = Array.from({ length: Math.max(0, ...sheet.rows.map(row => row.length)) }, (_, i) => spreadsheetColumn(i))
  const end = Math.min(start + pageSize, sheet.rows.length)
  const choose = (index: number) => {
    setActive(index)
    setStart(0)
  }
  return (
    <Tabs value={String(active)} onValueChange={value => choose(Number(value))}
      className="workbench-content spreadsheet-preview flex-1 min-h-0 overflow-hidden">
      <TabsContent
        key={sheet.name + '/' + start}
        value={String(active)}
        className="spreadsheet-scroll"
        tabIndex={0}
        id={id + '-grid'}
        role={sheet.name ? 'tabpanel' : 'region'}
        aria-label={sheet.name || name}
      >
        {columns.length === 0
          ? <p role="status">{t('spreadsheet.empty')}</p>
          : <table aria-label={sheet.name || name} data-sheet={sheet.name}>
              <thead>
                <tr>
                  <th aria-hidden="true" />
                  {columns.map(column => <th key={column} scope="col">{column}</th>)}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.slice(start, end).map((row, index) => {
                  const number = start + index + 1
                  return (
                    <tr key={number}>
                      <th scope="row">{number}</th>
                      {columns.map((column, cell) =>
                        <td key={column} data-cell={column + number}>{row[cell]}</td>)}
                    </tr>
                  )
                })}
              </tbody>
            </table>}
      </TabsContent>
      {(sheet.name || sheet.limited || sheet.rows.length > pageSize) && (
        <div className="spreadsheet-footer">
          {sheet.name && <span>{t('spreadsheet.values')}</span>}
          {sheet.limited && <span role="status">{t('spreadsheet.limited')}</span>}
          {sheet.rows.length > pageSize && (
            <div className="spreadsheet-pages">
              <IconButton type="button" aria-label={t('spreadsheet.previous')} disabled={!start}
                onClick={() => setStart(start - pageSize)}><IconChevronRight size={14} /></IconButton>
              <span aria-live="polite">{t('spreadsheet.range', { start: start + 1, end, total: sheet.rows.length })}</span>
              <IconButton type="button" aria-label={t('spreadsheet.next')} disabled={end >= sheet.rows.length}
                onClick={() => setStart(end)}><IconChevronRight size={14} /></IconButton>
            </div>
          )}
        </div>
      )}
      {sheet.name && (
        <TabsList className="spreadsheet-tabs relative" aria-label={t('spreadsheet.sheets')}>
          {sheets.map((item, index) => (
            <TabsTrigger key={item.name} value={String(index)}>{item.name}</TabsTrigger>
          ))}
        </TabsList>
      )}
    </Tabs>
  )
})
