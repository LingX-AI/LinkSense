import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock3, Folder, GitBranch, RefreshCw, X } from 'lucide-react'
import type {
  AgentSessionHistoryEntry,
  AgentSessionHistorySource,
  AgentSessionImportInput,
} from '../../shared/agent-session-history'
import './sessionHistory.css'
import { Button, IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

type SourceFilter = 'all' | AgentSessionHistorySource

function compactPath(value: string | null): string {
  if (!value) return ''
  return value
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')
}

function sourceLabel(agent: AgentSessionHistorySource): string {
  return agent === 'codex' ? 'Codex' : 'Claude'
}

export function SessionHistoryDialog({
  onClose,
  onImport,
}: {
  onClose: () => void
  onImport: (input: AgentSessionImportInput) => Promise<void>
}) {
  const { t, i18n } = useTranslation()
  const [entries, setEntries] = useState<AgentSessionHistoryEntry[]>([])
  const [scannedFiles, setScannedFiles] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<SourceFilter>('all')
  const [importing, setImporting] = useState<string | null>(null)
  const [importFailed, setImportFailed] = useState(false)
  const requestSequence = useRef(0)

  const scan = async () => {
    const sequence = ++requestSequence.current
    setLoading(true)
    setFailed(false)
    try {
      const result = await window.linksense.agentSessionHistory()
      if (sequence !== requestSequence.current) return
      setEntries(result.entries)
      setScannedFiles(result.scannedFiles)
    } catch {
      if (sequence === requestSequence.current) setFailed(true)
    } finally {
      if (sequence === requestSequence.current) setLoading(false)
    }
  }

  useEffect(() => {
    void scan()
  }, [])

  const normalized = query.trim().toLocaleLowerCase()
  const filtered = useMemo(() => entries.filter(entry => {
    if (source !== 'all' && entry.agent !== source) return false
    if (!normalized) return true
    const haystack = [
      entry.title, entry.preview, entry.cwd ?? '', entry.branch ?? '', entry.sessionId, entry.model ?? '',
    ].join('\n').toLocaleLowerCase()
    return haystack.includes(normalized)
  }), [entries, normalized, source])

  const filteredCounts = useMemo(() => ({
    all: entries.length,
    codex: entries.filter(entry => entry.agent === 'codex').length,
    claude: entries.filter(entry => entry.agent === 'claude').length,
  }), [entries])

  const startImport = async (entry: AgentSessionHistoryEntry) => {
    if (importing) return
    setImporting(entry.key)
    setImportFailed(false)
    try {
      await onImport({ filePath: entry.filePath, agent: entry.agent })
    } catch {
      setImportFailed(true)
      setImporting(null)
    }
  }

  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }), [i18n.language])

  const label = t('sessionHistory.title')
  return (
    <Dialog open onOpenChange={next => { if (!next && !importing) onClose() }}>
      <DialogContent
        bare
        showCloseButton={false}
        aria-label={label}
        overlayClassName="bg-[rgb(12_26_55_/_22%)]"
        className="session-history-dialog z-50 fixed inset-0"
      >
      <header className="session-history-head">
        <div>
          <h2>{label}</h2>
          <p>{t('sessionHistory.subtitle')}</p>
        </div>
        <div className="session-history-head-actions">
          <IconButton size="small"
            type="button"
            aria-label={t('sessionHistory.refresh')}
            disabled={loading || importing !== null}
            onClick={() => void scan()}
          >
            <RefreshCw size={15} aria-hidden="true" className={loading ? 'spin' : undefined} />
          </IconButton>
          <IconButton size="small"
            type="button"
            aria-label={t('chat.dismiss')}
            disabled={importing !== null}
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </IconButton>
        </div>
      </header>

      <div className="session-history-controls">
        <Input
          bare
          type="search"
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          placeholder={t('sessionHistory.searchPlaceholder')}
          aria-label={t('sessionHistory.searchPlaceholder')}
          maxLength={240}
          autoFocus
        />
        <div className="session-history-filters" role="group" aria-label={t('sessionHistory.sourceFilter')}>
          {(['all', 'codex', 'claude'] as const).map(option => (
            <Button bare
              key={option}
              type="button"
              className={`session-history-filter${source === option ? ' is-active' : ''}`}
              aria-pressed={source === option}
              onClick={() => setSource(option)}
            >
              {option === 'all' ? t('sessionHistory.all') : sourceLabel(option)}
              <span>{filteredCounts[option]}</span>
            </Button>
          ))}
        </div>
      </div>

      <div className="session-history-list" role="list">
        {loading && entries.length === 0 ? (
          <p className="session-history-state" role="status">{t('sessionHistory.loading')}</p>
        ) : failed ? (
          <p className="session-history-state is-error" role="alert">
            {t('sessionHistory.loadFailed')}
            <Button type="button" onClick={() => void scan()}>{t('sessionHistory.retry')}</Button>
          </p>
        ) : entries.length === 0 ? (
          <p className="session-history-state">{t('sessionHistory.empty')}</p>
        ) : filtered.length === 0 ? (
          <p className="session-history-state">{t('sessionHistory.noMatch')}</p>
        ) : filtered.map(entry => (
          <article className="session-history-item" key={entry.key} role="listitem">
            <div className="session-history-item-main">
              <div className="session-history-item-title">
                <span className={`session-history-source is-${entry.agent}`}>{sourceLabel(entry.agent)}</span>
                <strong>{entry.title}</strong>
                <time dateTime={entry.updatedAt}>{dateFormatter.format(new Date(entry.updatedAt))}</time>
              </div>
              {entry.preview && <p className="session-history-preview">{entry.preview}</p>}
              <div className="session-history-meta">
                {entry.cwd && (
                  <span><Folder size={12} aria-hidden="true" />{compactPath(entry.cwd)}</span>
                )}
                {entry.branch && <span><GitBranch size={12} aria-hidden="true" />{entry.branch}</span>}
                {entry.model && <span>{entry.model}</span>}
                <span>{t('sessionHistory.messageCount', { count: entry.messageCount })}</span>
                <span><Clock3 size={12} aria-hidden="true" />{entry.resumeCommand}</span>
              </div>
            </div>
            <Button
              type="button"
              className="session-history-import"
              disabled={importing !== null}
              onClick={() => void startImport(entry)}
            >
              {importing === entry.key ? t('sessionHistory.importing') : t('sessionHistory.import')}
            </Button>
          </article>
        ))}
      </div>

      <footer className="session-history-foot">
        <span>{t('sessionHistory.footer', { count: scannedFiles })}</span>
        {importFailed && <span className="session-history-error" role="alert">{t('sessionHistory.importFailed')}</span>}
      </footer>
      </DialogContent>
    </Dialog>
  )
}