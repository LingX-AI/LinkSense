import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { priorityCapabilityIdsSchema } from '@linksense/shared'
import {
  BookOpen as IconBookOpen, Check as IconCheck, Sparkles,
  Search as IconSearch, Wrench as IconTools, X as IconClose,
} from 'lucide-react'
import {
  cloudKnowledge,
  cloudResourceSelected,
  cloudSkills,
  cloudTurnSelection,
  toggleCloudResource,
  type CloudResource,
  type CloudResourceKind,
} from './cloudResources'
import './cloudResources.css'
import { Input } from '@/components/ui/input'
import { Button, IconButton } from '@/components/ui/button'

const RESOURCE_SEARCH_CLASS = 'cloud-resource-search my-1.5 flex h-8 items-center gap-[7px] rounded-lg border border-[var(--desktop-group-edge)] bg-[color-mix(in_srgb,var(--bg-elevated)_72%,transparent)] px-2 text-muted transition-[border-color,background-color,box-shadow] duration-150 [&_svg]:flex-none hover:border-[color-mix(in_srgb,var(--text-tertiary)_45%,var(--desktop-group-edge))] focus-within:border-[color-mix(in_srgb,var(--brand)_62%,var(--desktop-group-edge))] focus-within:bg-elevated focus-within:shadow-[0_0_0_2px_color-mix(in_srgb,var(--brand)_14%,transparent)]'
const RESOURCE_SEARCH_INPUT_CLASS = 'w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[12px] leading-5 text-ink outline-none placeholder:text-subtle [&::-webkit-search-cancel-button]:opacity-55'

interface Props {
  skillsAvailable?: boolean
  selection: CloudResource[]
  disabled: boolean
  onChange: (selection: CloudResource[]) => void
}

export function CloudResourceChips({ selection, disabled, onChange, skillsAvailable = true }: Props) {
  const { t } = useTranslation()
  if (!selection.length) return null
  return (
    <div className="cloud-resource-chips">
      {selection.map(item => {
        const Icon = item.kind === 'knowledge' ? IconBookOpen : IconTools
        const name = item.name || t('knowledge.title')
        const unavailable = item.unavailable || (!skillsAvailable && item.kind === 'skill')
        const title = unavailable ? t('cloud.resources.unavailable', { name }) : name
        return (
          <IconButton bare
            key={item.kind + item.id}
            type="button"
            className={unavailable ? 'is-unavailable' : undefined}
            disabled={disabled}
            aria-label={t('cloud.composer.removeAria', { name: title })}
            onClick={() => onChange(toggleCloudResource(selection, item))}
          >
            <Icon size={13} />
            <span>{title}</span>
            <IconClose size={12} />
          </IconButton>
        )
      })}
    </div>
  )
}

interface ResourcePage {
  items: CloudResource[]
  nextCursor: string | null
  available: boolean
}

async function loadResources(kind: CloudResourceKind, search: string, cursor?: string): Promise<ResourcePage> {
  if (kind === 'skill') {
    const page = await window.linksense.linksenseCapabilities({ view: 'available', type: 'skill', search })
    return { items: cloudSkills(page.items), nextCursor: null, available: true }
  }
  if (!cursor && !await window.linksense.linksenseKnowledgeSearchAvailable()) {
    return { items: [], nextCursor: null, available: false }
  }
  const page = await window.linksense.linksenseKnowledge({ scope: 'all', lifecycleStatus: 'active', search, limit: 50, cursor })
  return { ...page, items: page.items.map(cloudKnowledge) }
}

export function ResourceOptions({ selection, onChange, disabled, skillsAvailable = true }: Props) {
  const { t } = useTranslation()
  const [kind, setKind] = useState<CloudResourceKind>(skillsAvailable ? 'skill' : 'knowledge')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState<ResourcePage | null>(null)
  const [cursor, setCursor] = useState<string>()
  const [retry, setRetry] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [selectionError, setSelectionError] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const search = query.trim()

  useEffect(() => {
    searchRef.current?.focus()
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    if (!cursor) setPage(null)
    const timer = window.setTimeout(() => {
      void loadResources(kind, search, cursor)
        .then(result => {
          if (!active) return
          setPage(previous => {
            if (!cursor || !previous) return result
            const byId = new Map([...previous.items, ...result.items].map(item => [item.id, item]))
            return { ...result, items: [...byId.values()] }
          })
        })
        .catch(() => {
          if (active) setFailed(true)
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, search && !cursor ? 180 : 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [kind, search, cursor, retry])

  const knowledge = kind === 'knowledge'
  const toggle = (item: CloudResource) => {
    const next = toggleCloudResource(selection, item)
    const valid = priorityCapabilityIdsSchema.safeParse(cloudTurnSelection(next).priorityCapabilityIds).success
    setSelectionError(!valid)
    if (valid) onChange(next)
  }
  const searchLabel = t(knowledge ? 'knowledge.searchPlaceholder' : 'cloud.resources.searchSkills')
  return (
    <>
      {skillsAvailable && <div className="cloud-resource-types" role="group" aria-label={t('cloud.resources.title')}>
        {(['skill', 'knowledge'] as const).map(value => (
          <Button bare
            type="button"
            key={value}
            aria-pressed={kind === value}
            onClick={() => {
              if (kind === value) return
              setKind(value)
              setQuery('')
              setCursor(undefined)
              searchRef.current?.focus()
            }}
          >
            {t(value === 'knowledge' ? 'knowledge.title' : 'capabilities.typeSkill')}
          </Button>
        ))}
      </div>}
      <label className={RESOURCE_SEARCH_CLASS}>
        <IconSearch size={15} aria-hidden="true" />
        <Input
          bare
          className={RESOURCE_SEARCH_INPUT_CLASS}
          ref={searchRef}
          type="search"
          maxLength={160}
          placeholder={searchLabel}
          aria-label={searchLabel}
          value={query}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
          }}
          onChange={event => {
            setCursor(undefined)
            setQuery(event.currentTarget.value)
          }}
        />
      </label>
      {selectionError && <p role="alert">{t('cloud.resources.invalidSelection')}</p>}
      <div className="cloud-resource-choices" aria-busy={loading}>
        {page?.items.map(item => {
          const checked = cloudResourceSelected(selection, item)
          return (
            <Button bare
              type="button"
              key={item.kind + item.id}
              aria-pressed={checked}
              disabled={disabled || (!checked && item.unavailable)}
              onClick={() => toggle(item)}
            >
              {knowledge ? <IconBookOpen size={15} /> : <Sparkles size={15} />}
              <span>{item.unavailable ? t('cloud.resources.unavailable', { name: item.name }) : item.name}</span>
              {checked && <IconCheck size={14} />}
            </Button>
          )
        })}
        {loading ? (
          <p role="status">{t(knowledge ? 'knowledge.loading' : 'capabilities.loading')}</p>
        ) : failed ? (
          <div role="alert">
            <p>{t('cloud.resources.failed')}</p>
            <Button bare type="button" onClick={() => setRetry(value => value + 1)}>{t('cloud.list.retry')}</Button>
          </div>
        ) : !page?.available ? (
          <p role="status">{t('knowledge.unavailableTitle')}</p>
        ) : page.nextCursor ? (
          <Button bare type="button" onClick={() => setCursor(page.nextCursor ?? undefined)}>{t('cloud.list.loadMore')}</Button>
        ) : !page.items.length ? (
          <p role="status">{t(search ? 'capabilities.noMatches' : knowledge ? 'knowledge.empty' : 'cloud.resources.emptySkills')}</p>
        ) : null}
      </div>
    </>
  )
}
