import { Popover } from '@base-ui/react/popover'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { priorityCapabilityIdsSchema } from '@linksense/shared'
import {
  BookOpen as IconBookOpen, Check as IconCheck, ChevronDown, Sparkles,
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
          <button
            key={item.kind + item.id}
            type="button"
            title={title}
            className={unavailable ? 'is-unavailable' : undefined}
            disabled={disabled}
            aria-label={t('cloud.composer.removeAria', { name: title })}
            onClick={() => onChange(toggleCloudResource(selection, item))}
          >
            <Icon size={13} />
            <span>{title}</span>
            <IconClose size={12} />
          </button>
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

function ResourceOptions({ selection, onChange, disabled, skillsAvailable = true }: Props) {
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
          <button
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
          </button>
        ))}
      </div>}
      <label className="cloud-resource-search">
        <IconSearch size={14} />
        <input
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
            <button
              type="button"
              key={item.kind + item.id}
              aria-pressed={checked}
              disabled={disabled || (!checked && item.unavailable)}
              onClick={() => toggle(item)}
            >
              {knowledge ? <IconBookOpen size={15} /> : <Sparkles size={15} />}
              <span>{item.unavailable ? t('cloud.resources.unavailable', { name: item.name }) : item.name}</span>
              {checked && <IconCheck size={14} />}
            </button>
          )
        })}
        {loading ? (
          <p role="status">{t(knowledge ? 'knowledge.loading' : 'capabilities.loading')}</p>
        ) : failed ? (
          <div role="alert">
            <p>{t('cloud.resources.failed')}</p>
            <button type="button" onClick={() => setRetry(value => value + 1)}>{t('cloud.list.retry')}</button>
          </div>
        ) : !page?.available ? (
          <p role="status">{t('knowledge.unavailableTitle')}</p>
        ) : page.nextCursor ? (
          <button type="button" onClick={() => setCursor(page.nextCursor ?? undefined)}>{t('cloud.list.loadMore')}</button>
        ) : !page.items.length ? (
          <p role="status">{t(search ? 'capabilities.noMatches' : knowledge ? 'knowledge.empty' : 'cloud.resources.emptySkills')}</p>
        ) : null}
      </div>
    </>
  )
}

export function CloudResourcePicker(props: Props) {
  const { t } = useTranslation()
  const title = t(props.skillsAvailable === false ? 'knowledge.title' : 'cloud.resources.title')
  const Icon = props.skillsAvailable === false ? IconBookOpen : IconTools
  return (
    <div className="cloud-resource-picker">
      <Popover.Root>
        <Popover.Trigger className="cloud-resource-trigger" disabled={props.disabled}>
          <Icon size={15} />
          <span>{title}</span>
          <ChevronDown size={14} className="pill-chevron" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="start" sideOffset={6} className="menu-position"
            collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }} collisionPadding={10}>
            <Popover.Popup className="popover cloud-resource-panel" data-browser-occluder="" aria-label={title}>
              <ResourceOptions {...props} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
