import { useEffect, useRef, useState } from 'react'
import { ChevronDownIcon, Link2Icon, RefreshCwIcon, UnlinkIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { CapabilitySource, CodexHostCapabilities, CodexMcpServerSummary, CodexSkillSummary } from '../../shared/protocol'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import {
  capabilityHealthSummary,
  capabilityStateTone,
  isCapabilityIssue,
  mcpStatusTone,
} from './capabilityPresentation'

type Entry = CodexSkillSummary | CodexMcpServerSummary
type Change = { id: string; action: 'import' | 'unlink' } | { id: string; action: 'toggle'; enabled: boolean }

const agentNames = {
  codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', gemini: 'Gemini CLI',
  trae: 'TRAE', pi: 'Pi', opencode: 'OpenCode',
}
const prefix = 'settings.codexCapabilities.'

function CapabilityList({ items, title, busy, change }: {
  items: Entry[]
  title: string
  busy: string | null
  change: (action: Change) => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('')
  const [review, setReview] = useState<CodexMcpServerSummary | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const label = (id: CapabilitySource) => id === 'global' || id === 'local' || id === 'builtin' || id === 'project'
    ? t(prefix + id) : agentNames[id]
  const sourceNames = (item: Entry) => item.sources.map(label).join(' · ')
  const sources = [...new Set(items.flatMap(item => item.sources))]
  const needle = search.trim().toLowerCase()
  const filter = source === 'linked' || sources.some(value => value === source) ? source : ''
  const visible = expanded ? items.filter(item => {
    if (filter === 'linked' ? !['linked', 'changed', 'missing'].includes(item.state)
      : filter && !item.sources.some(value => value === filter)) return false
    return !needle || [item.name, sourceNames(item), 'description' in item ? item.description : item.detail]
      .some(value => value.toLowerCase().includes(needle))
  }) : []
  useEffect(() => { if (review) dialog.current?.showModal() }, [review])
  useEffect(() => { list.current?.scrollTo(0, 0) }, [search, filter])

  return (
    <details className="capability-details" onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary>{title}<ChevronDownIcon size={16} aria-hidden="true" /></summary>
      {expanded && (
        <>
          {items.length > 0 && <div className="capability-filters">
            <input type="search" className="settings-text-input" aria-label={t(prefix + 'search')}
              value={search} placeholder={t(prefix + 'search')} onChange={e => setSearch(e.target.value)} />
            <SettingsSelect aria-label={t(prefix + 'allSources')} value={filter} onChange={e => setSource(e.target.value)}>
              <option value="">{t(prefix + 'allSources')}</option>
              <option value="linked">{t(prefix + 'linked')}</option>
              {sources.map(id => <option key={id} value={id}>{label(id)}</option>)}
            </SettingsSelect>
          </div>}
          <div className="capability-card" ref={list}>
            {!items.length && <div className="capability-empty" role="status">{t(prefix + 'none')}</div>}
            {!!items.length && !visible.length && <div className="capability-empty" role="status">{t(prefix + 'empty')}</div>}
            {visible.map(item => {
              const isSkill = 'description' in item
              const detail = isSkill ? item.description : [
                item.detail,
                item.toolCount !== null && t(prefix + 'tools', { count: item.toolCount }),
              ].filter(Boolean).join(' · ')
              const linked = ['linked', 'changed', 'missing'].includes(item.state)
              return (
                <div className="settings-row" key={item.id} data-state={item.state}>
                  <div className="settings-copy">
                    <div className="capability-name">
                      <strong>{isSkill && '$'}{item.name}</strong>
                      <span className="capability-scope" title={sourceNames(item)}>
                        <span className="capability-scope-label">{t(prefix + 'scope')}</span>{sourceNames(item)}
                      </span>
                      {item.state === 'linked' && <span className="capability-state state-ok">{t(prefix + 'linked')}</span>}
                      {!isSkill && item.status && (
                        <span className={`capability-health state-${mcpStatusTone(item.status)}`}>
                          {t(prefix + item.status, { defaultValue: item.status })}
                        </span>
                      )}
                    </div>
                    {detail && <span className="capability-description" title={detail}>{detail}</span>}
                    {isCapabilityIssue(item.state) && (
                      <span className={`capability-state state-${capabilityStateTone(item.state)}`}>{t(prefix + item.state)}</span>
                    )}
                  </div>
                  {(item.state === 'available' || item.state === 'changed') && (
                    <button type="button" className="settings-action" disabled={!!busy} aria-busy={busy === item.id}
                      aria-label={t(prefix + (item.state === 'changed' ? 'reimportName' : 'importName'), { name: item.name })}
                      onClick={() => isSkill ? change({ action: 'import', id: item.id }) : setReview(item)}>
                      {busy === item.id ? <span className="settings-action-spinner" /> : <Link2Icon size={14} aria-hidden="true" />}
                      {t(prefix + (item.state === 'changed' ? 'reimport' : 'import'))}
                    </button>
                  )}
                  {linked && (
                    <button type="button" className="icon-btn capability-unlink" disabled={!!busy}
                      aria-label={t(prefix + 'unlink', { name: item.name })}
                      onClick={() => change({ action: 'unlink', id: item.id })}>
                      <UnlinkIcon size={15} aria-hidden="true" />
                    </button>
                  )}
                  {typeof item.enabled === 'boolean' && (
                    <button type="button" role="switch" className="settings-switch" aria-label={item.name}
                      aria-checked={item.enabled} disabled={!!busy}
                      onClick={() => change({ action: 'toggle', id: item.id, enabled: !item.enabled })}>
                      <span className="settings-switch-knob" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
      {review && (
        <dialog ref={dialog} className="confirm-dialog capability-review" aria-labelledby="mcp-review-title"
          aria-describedby="mcp-review-description" onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation() }}
          onClose={() => setReview(null)}>
          <h2 id="mcp-review-title">{t(prefix + 'trustTitle', { name: review.name })}</h2>
          <p>{sourceNames(review)} · {review.detail}</p>
          <p id="mcp-review-description">{t(prefix + 'trustDescription')}</p>
          <div className="confirm-actions">
            <button type="button" className="settings-action" onClick={() => dialog.current?.close()}>{t('common.cancel')}</button>
            <button type="button" className="settings-action settings-primary" onClick={() => {
              dialog.current?.close()
              change({ action: 'import', id: review.id })
            }}>{t(prefix + 'import')}</button>
          </div>
        </dialog>
      )}
    </details>
  )
}

export function LocalCapabilitySettings({ projectPath }: { projectPath: string | null }) {
  const { t } = useTranslation()
  const [data, setData] = useState<CodexHostCapabilities | null>(null)
  const [busy, setBusy] = useState<string | null>('load')
  const [error, setError] = useState(false)
  const [request, setRequest] = useState(0)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      void window.linksense.codexCapabilities(projectPath).then(
        result => { if (active) setData(result) },
        () => { if (active) setError(true) },
      ).finally(() => { if (active) setBusy(null) })
    }, 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [projectPath, request])

  async function update(action?: Change) {
    if (busy) return
    setBusy(action?.id ?? 'load')
    setError(false)
    try {
      if (action?.action === 'toggle') await window.linksense.setLocalCapabilityEnabled(action.id, action.enabled)
      else if (action) await window.linksense.setLocalCapabilityLinked(action.id, action.action === 'import')
    } catch {
      setError(true)
    } finally {
      setRequest(n => n + 1)
    }
  }

  const health = data ? capabilityHealthSummary(data) : null
  return (
    <SettingsSection id="settings-codex-host-heading" title={t(prefix + 'heading')}
      description={t(prefix + 'description')}>
      <div className="settings-card local-capabilities">
        <div className="settings-capability-summary">
          {data && health && (
            <div className="capability-summary" aria-label={t(prefix + 'summaryAria')}>
              {data.codexAvailable && <span>{t(prefix + 'skills', { count: data.skills.length })}</span>}
              <span>{t(prefix + 'mcpServers', { count: data.mcpServers.length })}</span>
              {data.codexAvailable && <span>{t(prefix + 'apps', { count: data.appCount })}</span>}
              {health.mcpConnected > 0 && (
                <span className="capability-health-summary state-ok">{t(prefix + 'mcpConnected', { count: health.mcpConnected })}</span>
              )}
              {health.mcpAttention > 0 && (
                <span className="capability-health-summary state-danger" role="status">{t(prefix + 'mcpAttention', { count: health.mcpAttention })}</span>
              )}
              {health.issues > 0 && (
                <span className="capability-health-summary state-warning" role="status">{t(prefix + 'issues', { count: health.issues })}</span>
              )}
            </div>
          )}
          <button type="button" className="icon-btn settings-refresh" disabled={!!busy}
            aria-label={t(prefix + 'refresh')} aria-busy={busy === 'load'} onClick={() => void update()}>
            {busy === 'load' ? <span className="settings-action-spinner" /> : <RefreshCwIcon size={14} aria-hidden="true" />}
          </button>
        </div>
        {(error || data?.incomplete) && (
          <div className="settings-inline-error" role="alert">{t(prefix + (error ? 'updateError' : 'loadErrors'))}</div>
        )}
        {data && (
          <>
            {data.codexAvailable ? (
              <CapabilityList title={t(prefix + 'skillsHeading', { count: data.skills.length })}
                items={data.skills} busy={busy} change={action => void update(action)} />
            ) : <div className="capability-empty" role="status">{t(prefix + 'codexRequired')}</div>}
            <CapabilityList title={t(prefix + 'mcpHeading', { count: data.mcpServers.length })}
              items={data.mcpServers} busy={busy} change={action => void update(action)} />
          </>
        )}
      </div>
    </SettingsSection>
  )
}
