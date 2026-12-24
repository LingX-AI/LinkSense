import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Link2Icon, RefreshCwIcon, UnlinkIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { CapabilitySource, CodexHostCapabilities, CodexMcpServerSummary, CodexSkillSummary } from '../../shared/protocol'
import { SettingsSection, SettingsSelect } from './SettingsSection'
import {
  capabilityHealthSummary,
  capabilityStateTone,
  isCapabilityIssue,
  mcpStatusTone,
} from './capabilityPresentation'
import { IconButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'

type Entry = CodexSkillSummary | CodexMcpServerSummary
type Change = { id: string; action: 'import' | 'unlink' } | { id: string; action: 'toggle'; enabled: boolean }

const agentNames = {
  codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', gemini: 'Gemini CLI',
  trae: 'TRAE', pi: 'Pi', opencode: 'OpenCode',
}
const prefix = 'settings.codexCapabilities.'

function CapabilityList({ items, busy, change }: {
  items: Entry[]
  busy: string | null
  change: (action: Change) => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('')
  const [review, setReview] = useState<CodexMcpServerSummary | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const label = (id: CapabilitySource) => id === 'global' || id === 'local' || id === 'builtin' || id === 'project'
    ? t(prefix + id) : agentNames[id]
  const sourceNames = (item: Entry) => item.sources.map(label).join(' · ')
  const sources = [...new Set(items.flatMap(item => item.sources))]
  const needle = search.trim().toLowerCase()
  const filter = source === 'linked' || sources.some(value => value === source) ? source : ''
  const visible = items.filter(item => {
    if (filter === 'linked' ? !['linked', 'changed', 'missing'].includes(item.state)
      : filter && !item.sources.some(value => value === filter)) return false
    return !needle || [item.name, sourceNames(item), 'description' in item ? item.description : item.detail]
      .some(value => value.toLowerCase().includes(needle))
  })
  useEffect(() => { list.current?.scrollTo(0, 0) }, [search, filter])

  return (
    <div className="px-[var(--section-space)] pb-[var(--section-space)]">
      {items.length > 0 && <div className="capability-filters pt-3">
        <input type="search" className="settings-text-input" aria-label={t(prefix + 'search')}
          value={search} placeholder={t(prefix + 'search')} onChange={e => setSearch(e.target.value)} />
        <SettingsSelect aria-label={t(prefix + 'allSources')} value={filter} onChange={e => setSource(e.target.value)}>
          <option value="">{t(prefix + 'allSources')}</option>
          <option value="linked">{t(prefix + 'linked')}</option>
          {sources.map(id => <option key={id} value={id}>{label(id)}</option>)}
        </SettingsSelect>
      </div>}
      <div className="capability-card rounded-[10px] overflow-hidden" ref={list}>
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
                  <span className="capability-scope">
                    <span className="capability-scope-label">{t(prefix + 'scope')}</span>{sourceNames(item)}
                  </span>
                  {item.state === 'linked' && <span className="capability-state state-ok">{t(prefix + 'linked')}</span>}
                  {item.auto && item.state === 'available' && <span className="capability-state state-ok">{t(prefix + 'auto')}</span>}
                  {!isSkill && item.status && (
                    <span className={`capability-health state-${mcpStatusTone(item.status)}`}>
                      {t(prefix + item.status, { defaultValue: item.status })}
                    </span>
                  )}
                </div>
                {detail && <span className="capability-description">{detail}</span>}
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
                <IconButton type="button" className="capability-unlink" disabled={!!busy}
                  aria-label={t(prefix + 'unlink', { name: item.name })}
                  onClick={() => change({ action: 'unlink', id: item.id })}>
                  <UnlinkIcon size={15} aria-hidden="true" />
                </IconButton>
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
      <Dialog open={!!review} onOpenChange={next => { if (!next) setReview(null) }}>
        <DialogContent
          bare
          showCloseButton={false}
          aria-labelledby="mcp-review-title"
          aria-describedby="mcp-review-description"
          overlayClassName="bg-[rgb(12_26_55_/_28%)]"
          className="confirm-dialog capability-review z-50 fixed inset-0"
        >
          {review && <>
            <h2 id="mcp-review-title">{t(prefix + 'trustTitle', { name: review.name })}</h2>
            <p>{sourceNames(review)} · {review.detail}</p>
            <p id="mcp-review-description">{t(prefix + 'trustDescription')}</p>
            <div className="confirm-actions">
              <button type="button" className="settings-action" onClick={() => setReview(null)}>{t('common.cancel')}</button>
              <button type="button" className="settings-action settings-primary" onClick={() => {
                setReview(null)
                change({ action: 'import', id: review.id })
              }}>{t(prefix + 'import')}</button>
            </div>
          </>}
        </DialogContent>
      </Dialog>
    </div>
  )
}

type CapabilityTab = 'skills' | 'mcp' | 'apps'

function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')]
  const current = tabs.indexOf(document.activeElement as HTMLButtonElement)
  if (!tabs.length || current < 0) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  tabs[next]?.focus()
  tabs[next]?.click()
}

export function LocalCapabilitySettings({ projectPath }: { projectPath: string | null }) {
  const { t } = useTranslation()
  const [data, setData] = useState<CodexHostCapabilities | null>(null)
  const [busy, setBusy] = useState<string | null>('load')
  const [error, setError] = useState(false)
  const [request, setRequest] = useState(0)
  const [tab, setTab] = useState<CapabilityTab>('skills')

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
  const activeTab: CapabilityTab = tab === 'skills' && !data?.codexAvailable ? 'mcp' : tab
  const tabs: { id: CapabilityTab; label: string; count: number }[] = data ? [
    ...(data.codexAvailable ? [{ id: 'skills' as const, label: t(prefix + 'skillsTab'), count: data.skills.length }] : []),
    { id: 'mcp' as const, label: t(prefix + 'mcpTab'), count: data.mcpServers.length },
    ...(data.codexAvailable ? [{ id: 'apps' as const, label: t(prefix + 'appsTab'), count: data.appCount }] : []),
  ] : []
  const healthBadges = health && (health.mcpConnected > 0 || health.mcpAttention > 0 || health.issues > 0) ? (
    <div className="capability-health-badges flex flex-wrap items-center gap-2.5 text-[11px] leading-4">
      {health.mcpConnected > 0 && (
        <span className="text-success">{t(prefix + 'mcpConnected', { count: health.mcpConnected })}</span>
      )}
      {health.mcpAttention > 0 && (
        <span className="text-danger" role="status">{t(prefix + 'mcpAttention', { count: health.mcpAttention })}</span>
      )}
      {health.issues > 0 && (
        <span className="text-warn" role="status">{t(prefix + 'issues', { count: health.issues })}</span>
      )}
    </div>
  ) : null
  return (
    <SettingsSection id="settings-codex-host-heading" title={t(prefix + 'heading')}
      description={t(prefix + 'description')}>
      <div className="settings-card local-capabilities">
        <div className="settings-capability-summary flex flex-wrap items-center justify-between gap-2 px-[var(--section-space)] pt-2 border-b border-[var(--desktop-divider)]">
          <div className="capability-tabs flex items-center gap-1" role="tablist" aria-label={t(prefix + 'summaryAria')} onKeyDown={navigateTabs}>
            {tabs.map(item => {
              const active = activeTab === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  id={`settings-capability-tab-${item.id}`}
                  aria-selected={active}
                  aria-controls="settings-capability-tabpanel"
                  tabIndex={active ? 0 : -1}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 -mb-px border-b-2 text-[13px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'border-[var(--ls-primary)] text-ink'
                      : 'border-transparent text-muted hover:text-ink'
                  }`}
                >
                  <span>{item.label}</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[11px] leading-4 tabular-nums ${active ? 'bg-[color-mix(in_srgb,var(--ls-primary)_12%,transparent)] text-[var(--ls-primary)]' : 'bg-hover text-muted'}`}>
                    {item.count}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="flex items-center gap-2.5 pb-1">
            {healthBadges}
            <IconButton type="button" className="settings-refresh" disabled={!!busy}
              aria-label={t(prefix + 'refresh')} aria-busy={busy === 'load'} onClick={() => void update()}>
              {busy === 'load' ? <span className="settings-action-spinner" /> : <RefreshCwIcon size={14} aria-hidden="true" />}
            </IconButton>
          </div>
        </div>
        {(error || data?.incomplete) && (
          <div className="settings-inline-error mx-[var(--section-space)] mt-3" role="alert">{t(prefix + (error ? 'updateError' : 'loadErrors'))}</div>
        )}
        {data && (
          <div role="tabpanel" id="settings-capability-tabpanel" aria-labelledby={`settings-capability-tab-${activeTab}`}>
            {activeTab === 'skills' ? (
              data.codexAvailable
                ? <CapabilityList items={data.skills} busy={busy} change={action => void update(action)} />
                : <div className="capability-empty py-4" role="status">{t(prefix + 'codexRequired')}</div>
            ) : activeTab === 'mcp' ? (
              <CapabilityList items={data.mcpServers} busy={busy} change={action => void update(action)} />
            ) : (
              <p className="m-0 px-[var(--section-space)] py-4 text-[12.5px] text-muted">{t(prefix + 'appsHint', { count: data.appCount })}</p>
            )}
          </div>
        )}
      </div>
    </SettingsSection>
  )
}
